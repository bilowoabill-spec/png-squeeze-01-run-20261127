// png-squeeze-01-run-20261127 — a compact PNG re-compressor.
//
// Reads every instance under /input/<id>/image.png (1280x720 RGBA screenshots),
// re-encodes it losslessly at a much smaller size, and writes
// /output/<id>/image.png. Deterministic: the same input always produces the
// same output bytes, and no clock or environment value is ever read.
//
// Strategy, measured on the kit practice set:
//   * decode the input PNG to raw RGBA (own decoder, Node zlib for inflate)
//   * if the image uses at most 256 distinct colours, use a palette
//     (colour type 3, palette ordered by frequency, tRNS for alpha);
//     if it is greyscale, use colour type 0 (opaque) or 4 (with alpha);
//     otherwise RGB (2) or RGBA (6). Fully transparent pixels keep their
//     colour exactly — nothing is ever normalised away.
//   * for each candidate form, try the row filters None/Sub/Up/Average/Paeth
//     as fixed choices, plus a minimum-|signed-byte| heuristic, a
//     pairwise-comparison choice, and a per-row brute-force choice; the
//     cheapest at zlib level 6 wins.
//   * re-encode the winning filtered stream at several zlib settings and
//     keep the smallest complete PNG.
//
// Node 22, TypeScript erasable syntax only, Node built-ins only, no network.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';

// ---------- CRC32 (PNG chunk checksums) ----------
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// Write a 32-bit big-endian value and a 4-char ASCII tag into a plain Uint8Array.
function w32(buf: Uint8Array, off: number, v: number): void {
  buf[off] = (v >>> 24) & 0xff; buf[off + 1] = (v >>> 16) & 0xff;
  buf[off + 2] = (v >>> 8) & 0xff; buf[off + 3] = v & 0xff;
}
function wTag(buf: Uint8Array, off: number, s: string): void {
  for (let i = 0; i < 4; i++) buf[off + i] = s.charCodeAt(i);
}

// ---------- PNG decode ----------
function unfilter(raw: Uint8Array, w: number, h: number, bpp: number): Uint8Array {
  const rowBytes = w * bpp;
  const out = new Uint8Array(rowBytes * h);
  const prev = new Uint8Array(rowBytes);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (rowBytes + 1)];
    const row = raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    const dst = out.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? dst[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      dst[x] = v;
    }
    prev.set(dst);
  }
  return out;
}

function r32(buf: Uint8Array, off: number): number {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}
type Decoded = { w: number; h: number; rgba: Uint8Array };
function decodePng(buf: Uint8Array): Decoded {
  let w = 0, h = 0, bitDepth = 8, colorType = 6;
  const idat: Uint8Array[] = [];
  let p = 8;
  while (p < buf.length) {
    const len = r32(buf, p);
    const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = r32(data, 0); h = r32(data, 4);
      bitDepth = data[8]; colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    p += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('only 8-bit input supported');
  const total = idat.reduce((s, d) => s + d.length, 0);
  const joined = new Uint8Array(total);
  let o = 0;
  for (const d of idat) { joined.set(d, o); o += d.length; }
  const raw = inflateSync(joined);
  const bpp = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const samples = unfilter(raw, w, h, bpp);
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (colorType === 6) {
      rgba[i * 4] = samples[i * 4]; rgba[i * 4 + 1] = samples[i * 4 + 1];
      rgba[i * 4 + 2] = samples[i * 4 + 2]; rgba[i * 4 + 3] = samples[i * 4 + 3];
    } else if (colorType === 2) {
      rgba[i * 4] = samples[i * 3]; rgba[i * 4 + 1] = samples[i * 3 + 1];
      rgba[i * 4 + 2] = samples[i * 3 + 2]; rgba[i * 4 + 3] = 255;
    } else if (colorType === 0) {
      rgba[i * 4] = samples[i]; rgba[i * 4 + 1] = samples[i];
      rgba[i * 4 + 2] = samples[i]; rgba[i * 4 + 3] = 255;
    } else if (colorType === 4) {
      rgba[i * 4] = samples[i * 2]; rgba[i * 4 + 1] = samples[i * 2];
      rgba[i * 4 + 2] = samples[i * 2]; rgba[i * 4 + 3] = samples[i * 2 + 1];
    } else {
      throw new Error('palette input not supported');
    }
  }
  return { w, h, rgba };
}

// ---------- image analysis ----------
type Analysis = {
  opaque: boolean; grey: boolean; palette: Uint32Array | null;
  transparentKey: number | null;
};
function analyse(rgba: Uint8Array): Analysis {
  let opaque = true, grey = true;
  const seen = new Map<number, number>();
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
    if (a !== 255) opaque = false;
    if (r !== g || g !== b) grey = false;
    if (seen.size <= 256) {
      const k = ((r * 256 + g) * 256 + b) * 256 + a;
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
  }
  let palette: Uint32Array | null = null;
  if (seen.size <= 256) {
    const keys = [...seen.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
    palette = new Uint32Array(keys);
  }
  // The alpha used by every fully transparent pixel; if all transparent
  // pixels share one colour, palette entries below it can be opaque.
  let transparentKey: number | null = null;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) {
      const k = ((rgba[i] * 256 + rgba[i + 1]) * 256 + rgba[i + 2]) * 256 + 0;
      if (transparentKey === null) transparentKey = k;
      else if (transparentKey !== k) { transparentKey = -1; break; }
    }
  }
  if (transparentKey === -1) transparentKey = null;
  return { opaque, grey, palette, transparentKey };
}

// ---------- candidate encodings ----------
type Form = { colorType: number; bpp: number; palette: Uint32Array | null; samples: Uint8Array };
function buildForms(rgba: Uint8Array, w: number, h: number, a: Analysis): Form[] {
  const n = w * h;
  const forms: Form[] = [];
  if (a.palette) {
    const idx = new Map<number, number>();
    a.palette.forEach((k, i) => idx.set(k, i));
    const s = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      s[i] = idx.get(((rgba[i * 4] * 256 + rgba[i * 4 + 1]) * 256 + rgba[i * 4 + 2]) * 256 + rgba[i * 4 + 3])!;
    }
    forms.push({ colorType: 3, bpp: 1, palette: a.palette, samples: s });
  }
  if (a.grey) {
    if (a.opaque) {
      const s = new Uint8Array(n);
      for (let i = 0; i < n; i++) s[i] = rgba[i * 4];
      forms.push({ colorType: 0, bpp: 1, palette: null, samples: s });
    } else {
      const s = new Uint8Array(n * 2);
      for (let i = 0; i < n; i++) { s[i * 2] = rgba[i * 4]; s[i * 2 + 1] = rgba[i * 4 + 3]; }
      forms.push({ colorType: 4, bpp: 2, palette: null, samples: s });
    }
  }
  if (a.opaque) {
    const s = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) { s[i * 3] = rgba[i * 4]; s[i * 3 + 1] = rgba[i * 4 + 1]; s[i * 3 + 2] = rgba[i * 4 + 2]; }
    forms.push({ colorType: 2, bpp: 3, palette: null, samples: s });
  } else {
    forms.push({ colorType: 6, bpp: 4, palette: null, samples: rgba });
  }
  return forms;
}

// ---------- row filters ----------
function filterRow(out: Uint8Array, row: Uint8Array, prev: Uint8Array, bpp: number, f: number): void {
  out[0] = f;
  for (let x = 0; x < row.length; x++) {
    const a = x >= bpp ? row[x - bpp] : 0;
    const b = prev[x];
    const c = x >= bpp ? prev[x - bpp] : 0;
    let v = row[x];
    if (f === 1) v -= a;
    else if (f === 2) v -= b;
    else if (f === 3) v -= (a + b) >> 1;
    else if (f === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      v -= pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    out[x + 1] = v & 0xff;
  }
}
function signedCost(row: Uint8Array, prev: Uint8Array, bpp: number, f: number): number {
  let s = 0;
  for (let x = 0; x < row.length; x++) {
    const a = x >= bpp ? row[x - bpp] : 0;
    const b = prev[x];
    const c = x >= bpp ? prev[x - bpp] : 0;
    let v = row[x];
    if (f === 1) v -= a;
    else if (f === 2) v -= b;
    else if (f === 3) v -= (a + b) >> 1;
    else if (f === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      v -= pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    const sv = (v & 0xff) >= 128 ? (v & 0xff) - 256 : v & 0xff;
    s += Math.abs(sv);
  }
  return s;
}
function countCost(row: Uint8Array): number {
  let s = 0;
  for (let x = 0; x < row.length; x++) {
    const sv = row[x] >= 128 ? row[x] - 256 : row[x];
    s += Math.abs(sv);
  }
  return s;
}

// Filter a whole image. choice: 0-4 fixed, 5 = min |signed| per row,
// 6 = pairwise comparison per row, 7 = per-row brute force (compress the
// row with each filter at level 4 and keep the smallest).
function filterImage(samples: Uint8Array, w: number, h: number, bpp: number, choice: number): Uint8Array {
  const rb = w * bpp;
  const out = new Uint8Array((rb + 1) * h);
  const prev = new Uint8Array(rb);
  const buf = new Uint8Array(rb + 1);
  for (let y = 0; y < h; y++) {
    const row = samples.subarray(y * rb, (y + 1) * rb);
    let f = choice;
    if (choice === 5) {
      let best = Infinity;
      for (let t = 0; t <= 4; t++) {
        const c = signedCost(row, prev, bpp, t);
        if (c < best) { best = c; f = t; }
      }
    } else if (choice === 6) {
      let best = Infinity;
      for (let t = 0; t <= 4; t++) {
        filterRow(buf, row, prev, bpp, t);
        const c = countCost(buf.subarray(1));
        if (c < best) { best = c; f = t; }
      }
    } else if (choice === 7) {
      let best = Infinity;
      // The last 32 KiB of filtered output so far, as the trial dictionary.
      const at = y * (rb + 1);
      const before = out.subarray(Math.max(0, at - 32768), at);
      for (let t = 0; t <= 4; t++) {
        filterRow(buf, row, prev, bpp, t);
        const c = deflateSync(buf, before.length === 0
          ? { level: 4, memLevel: 9 }
          : { level: 4, memLevel: 9, dictionary: before }).length;
        if (c < best) { best = c; f = t; }
      }
    }
    filterRow(out.subarray(y * (rb + 1), (y + 1) * (rb + 1)), row, prev, bpp, f);
    prev.set(row);
  }
  return out;
}

// ---------- PNG write ----------
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  w32(out, 0, data.length);
  wTag(out, 4, type);
  out.set(data, 8);
  const crcIn = new Uint8Array(4 + data.length);
  wTag(crcIn, 0, type);
  crcIn.set(data, 4);
  w32(out, 8 + data.length, crc32(crcIn));
  return out;
}
function writePng(w: number, h: number, form: Form, z: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  w32(ihdr, 0, w); w32(ihdr, 4, h);
  ihdr[8] = 8; ihdr[9] = form.colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts: Uint8Array[] = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (form.colorType === 3 && form.palette) {
    const plte = new Uint8Array(form.palette.length * 3);
    form.palette.forEach((k, i) => {
      plte[i * 3] = (k >>> 24) & 0xff;
      plte[i * 3 + 1] = (k >>> 16) & 0xff;
      plte[i * 3 + 2] = (k >>> 8) & 0xff;
    });
    parts.push(chunk('PLTE', plte));
    const trns = new Uint8Array(form.palette.length);
    form.palette.forEach((k, i) => { trns[i] = k & 0xff; });
    parts.push(chunk('tRNS', trns));
  }
  parts.push(chunk('IDAT', z));
  parts.push(chunk('IEND', new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- per-instance compression ----------
function compress(w: number, h: number, rgba: Uint8Array): Uint8Array {
  const a = analyse(rgba);
  const forms = buildForms(rgba, w, h, a);
  // Screen: every form x every filter choice at zlib level 6, ranked by
  // deflated size (plus the PNG chunk overhead for that form).
  const ranked: { form: Form; filtered: Uint8Array; size: number }[] = [];
  for (const form of forms) {
    const overhead = 8 + 25 + 12 + (form.colorType === 3 ? 12 + form.palette!.length * 3 + 12 + form.palette!.length : 0) + 12 + 12;
    for (let choice = 0; choice <= 7; choice++) {
      const filtered = filterImage(form.samples, w, h, form.bpp, choice);
      const z = deflateSync(filtered, { level: 6, memLevel: 8 });
      ranked.push({ form, filtered, size: z.length + overhead });
    }
  }
  ranked.sort((x, y) => x.size - y.size);
  // Final: re-encode the best few screened combos at several zlib settings,
  // keep the smallest complete PNG (the level-6 winner is not always the
  // level-9 winner).
  let bestPng: Uint8Array | null = null;
  for (const cand of ranked.slice(0, 3)) {
    for (const opts of [
      { level: 9, memLevel: 9 },
      { level: 9, memLevel: 8 },
      { level: 9, memLevel: 8, strategy: 1 },
      { level: 6, memLevel: 9 },
    ]) {
      const png = writePng(w, h, cand.form, deflateSync(cand.filtered, opts));
      if (!bestPng || png.length < bestPng.length) bestPng = png;
    }
  }
  return bestPng!;
}

// ---------- driver ----------
function main(): void {
  const inputDir = '/input';
  const outputDir = '/output';
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const src = `${inputDir}/${id}/image.png`;
    const png = readFileSync(src);
    const { w, h, rgba } = decodePng(png);
    const out = compress(w, h, rgba);
    const dir = `${outputDir}/${id}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/image.png`, out);
  }
}
main();

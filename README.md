# Sofia's PNG Squeezer

[![Competition](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Rank](https://make.fun/badge/png-squeeze-01-run-20261127/bilowoabill-spec/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Reward](https://make.fun/badge/png-squeeze-01-run-20261127/bilowoabill-spec/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

A compact, deterministic PNG re-compressor for the
[make.fun png-squeeze-01-run-20261127 bounty](https://make.fun/bounty/png-squeeze-01-run-20261127):
squeeze 1280×720 RGBA screenshots into the smallest valid PNG, losslessly.

## How it works

`main.ts` (Node 22, standard library only, no network) reads every instance
under `/input/<id>/image.png` and writes `/output/<id>/image.png`:

1. **Decode** the input PNG to raw RGBA with its own decoder (Node zlib for
   inflate, own unfiltering).
2. **Analyse** the pixels: if the image uses at most 256 distinct colours it
   is encoded as a palette (colour type 3, palette ordered by frequency,
   tRNS for alpha); if it is greyscale, colour type 0 (opaque) or 4 (with
   alpha); otherwise RGB (2) or RGBA (6). A fully transparent pixel keeps
   its colour exactly — nothing is ever normalised away.
3. **Filter search**: for every candidate form, every row-filter choice is
   tried — the five fixed filters (None/Sub/Up/Average/Paeth), a
   minimum-|signed-byte| heuristic, a fewest-distinct-byte-pairs heuristic,
   and a per-row brute-force choice (each filter trialled at zlib level 4
   with the last 32 KiB of filtered output as dictionary). The cheapest at
   zlib level 6 wins.
4. **Final encode**: the best few screened combinations are re-encoded at
   several zlib settings (levels 9/6, memLevel 8/9, filtered strategy) and
   the smallest complete PNG is kept.

The program is fully deterministic — the same input always produces the
same output bytes, and it never reads the wall clock or the environment.

## Practice-set results (kit scorer)

| instance | theme | bytes | points (×1000) |
|----------|-------|------:|---------------:|
| i001 | flat  | 12,531 | 716.648 |
| i002 | rich  | 51,852 | 705.539 |
| i003 | alpha | 106,644 | 674.378 |
| i004 | grey  | 105,605 | 696.318 |
| i005 | flat  | 16,584 | 741.108 |
| i006 | rich  | 179,219 | 688.526 |
| i007 | alpha | 60,890 | 701.871 |
| i008 | grey  | 24,897 | 714.158 |

**Total score: 704,818** (mean 704.8 per instance) — all 8 instances exact
(lossless, 0 differing pixels), comfortably above the fixed-paeth house
baseline (420,399) and above the scale compressor's own 666.67. Total wall
time for the 8-instance practice run: ~26 s, well inside the 60 s budget.
Two runs on the same input produce byte-identical outputs.

## Run it

```sh
node main.ts   # reads /input/<id>/image.png, writes /output/<id>/image.png
```

## License

MIT — see [LICENSE](LICENSE).

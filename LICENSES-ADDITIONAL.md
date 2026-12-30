# Additional licenses (Tisch-Reel / table reel)

| What | Where | License | Notes |
|---|---|---|---|
| Characters A and B, table scene, mouth shapes | `src/render/table/characters.ts`, `src/render/table/page.ts` | Own work (part of this repo) | Hand-built SVG, no third-party art, not modelled on any existing character |
| Rhubarb Lip Sync 1.14.0 | external binary, `RHUBARB_BIN` (not bundled) | MIT, (c) Daniel S. Wolf, github.com/DanielSWolf/rhubarb-lip-sync | Optional; only its mouth-cue JSON output is used |
| Kokoro-82M via kokoro-onnx | external, `KOKORO_*` (not bundled) | Apache-2.0 | Voices `af_heart`, `am_michael` (defaults) ship with the model |
| tesseract.js 7.0.0 + tesseract.js-core | npm dependency (`src/render/cardOcr.ts`) | Apache-2.0 | OCR of the card text box to place the highlighter (all reel styles) |
| @tesseract.js-data/eng 1.0.0 (eng.traineddata, 4.0.0_best_int) | npm dependency | MIT (package); trained data Apache-2.0 (tesseract-ocr/tessdata) | Loaded from node_modules, no download at runtime |
| pngjs 7.0.0 / jpeg-js 0.4.4 | npm dependencies | MIT / BSD-3-Clause | Decode/encode card images for OCR |
| Card images and text | fetched from Scryfall at render time | Wizards of the Coast Fan Content Policy | Same as the other reels |

No animation library is used: all motion is computed per frame in plain JS (deterministic, seekable).

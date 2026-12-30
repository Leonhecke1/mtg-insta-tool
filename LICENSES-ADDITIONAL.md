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

# Additional licenses (3D table reel, style "table3d")

| What | Where | License | Notes |
|---|---|---|---|
| three.js r188 (`three.module.js`, `three.core.js`) | `assets/table3d/vendor/` (vendored, ~2.2 MB) | MIT, (c) 2010-2026 three.js authors (`assets/table3d/vendor/LICENSE`) | Loaded from the local render server, no CDN/network at render time |
| FXAAShader.js (three.js examples) | `assets/table3d/vendor/FXAAShader.js` | MIT (three.js) | FXAA after Jasper Flick / NVIDIA white paper, port by Dave Hoskins |
| Chibi characters "Wren" (ranger) and "Arlo" (wizard), room, props, card back | `assets/table3d/js/*.js` | Own work (part of this repo) | Built procedurally from primitives in code (no models, no textures from elsewhere), not modelled on any existing character or franchise |
| Card back design | `assets/table3d/js/cards.js` | Own work | Deliberately NOT the official Magic card back (trademark) |
| Room environment: wallpaper, wood grain, playmat motif (crescent ring, constellations), night sky, hills, curtains, shelves, dust motes, colour grade | `assets/table3d/js/room.js`, `main.js`, `toon.js` | Own work | Drawn procedurally into canvases / generated in code at load time; no external textures, images or fonts |

No VRM/glTF avatars or animation libraries are used: all character motion (gestures via IK, nods, blinks, lip sync) is computed per frame in plain JS.

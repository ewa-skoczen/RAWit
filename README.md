# RAWit: edit your RAW

RAWit is a browser-based photo editor inspired by Adobe Lightroom, built with WebGL2. Edits run on the GPU, so sliders respond in real time even on large photos.

> **Status:** work in progress. See the roadmap below.

## Features

- Open photos with a file picker or drag and drop: JPG, PNG, WebP and RAW (any format LibRaw reads, such as CR2, CR3, NEF, ARW, DNG, RAF)
- RAW files show their embedded preview instantly, then switch to the full-quality decode, with camera details in a side panel
- Own RAW pipeline in shaders: demosaicing (Malvar-He-Cutler), as-shot white balance, camera color matrix and orientation, all on the GPU
- Smooth pan and zoom, including pinch gestures on touch screens
- Fit to window and 100% pixel view
- Non-destructive edits: the original image is never modified
- Real-time GPU adjustments: exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, saturation, vignette
- White balance as channel gains in linear light, and a base look for RAW (baseline exposure, highlight roll-off, gentle S-curve)
- Crop and straighten: draggable crop box with rule-of-thirds grid, aspect ratios, fine rotation (±45°) and 90° turns, all non-destructive
- Tone curve (master and per color channel, monotone spline) and HSL for eight color ranges
- Local masks: brush, linear and radial gradients, reorderable, each with its own adjustments, tone curve and HSL
- Live histogram (RGB and luminance) with a clipping overlay for blown highlights and crushed shadows
- Undo/redo with a clickable history, built-in and custom presets, and export/import of edits as JSON
- Edits and the last photo are remembered across reloads (IndexedDB)
- Export to JPG or PNG at full or reduced size, rendered on the GPU in bands with a progress bar and cancel
- Collapsible edit panels with typed value fields and double-click reset
- Before/after comparison: toggle the original or drag a split divider
- Keyboard shortcuts (press `?` in the app)
- Correct EXIF orientation and automatic handling of the GPU texture size limit
- Photo library: open a folder, browse thumbnails (RAW previews are read from the files), step through with the arrow keys
- Magnifier: magnify the area under the cursor at 100%, 200% or 400% to check sharpness

## Getting started

Requires Node.js 18 or newer.

```bash
npm install
npm run dev
```

Other scripts: `npm test` (unit tests), `npm run build` (type check and production build), `npm run preview`, `npm run typecheck`.

## Project structure

```
src/
  core/     WebGL2 renderer, shaders and viewport math (no UI code)
  state/    edit state (parameters, masks, crop, curve, HSL), undo history, presets and storage (unit-tested)
  raw/      RAW decoding (LibRaw in a worker) and embedded previews
  ui/       edit panels and viewport interactions
  export/   banded full-resolution export (JPG, PNG)
  lib/      small shared helpers
docs/       architecture notes, color pipeline
```

## How it works

Every edit is a plain, serializable set of parameters. The image is rendered from scratch on each change, which keeps the original untouched and makes history, presets and export straightforward to build on top. See [docs/pipeline.md](docs/pipeline.md) for the order of operations.

## Roadmap

- [x] WebGL2 renderer, sliders, histogram, history, presets, export (v0.1)
- [x] RAW decoding and own GPU RAW pipeline
- [x] Local masks: brush and gradients (up to eight, reorderable, each with its own adjustments, curve and HSL)
- [x] Crop and straighten
- [x] Tone curve
- [x] HSL
- [ ] Render graph with cached passes
- [ ] Noise reduction (luminance, color, detail)
- [ ] Layers: stack, opacity, blend modes, adjustment layers
- [ ] Photo library with thumbnails
- [ ] Polish, demo and documentation

## Known limitations

- RAW files from Bayer sensors go through RAWit's own GPU pipeline (black level, Malvar-He-Cutler demosaicing, as-shot white balance, camera matrix). Other sensors (such as Fujifilm X-Trans) and GPUs without float render targets fall back to LibRaw's processing. Open the page with `?raw=libraw` to force the fallback and compare the two.
- The own pipeline uses one black level for all channels and clips highlights at sensor saturation. Highlight reconstruction is not implemented.
- The embedded preview of a portrait RAW can appear rotated for a moment, until the full decode replaces it.
- Images larger than the GPU texture limit are downscaled, for preview and for export. Tiled rendering is not implemented.
- Export does not carry over metadata (EXIF, ICC profile) and flattens transparency onto white.
- Output is sRGB. Light-based edits run in linear light, but there is no wide-gamut working space or ICC profile handling yet.
- Up to eight masks per photo.
- Presets store the sliders only, not the tone curve or HSL.
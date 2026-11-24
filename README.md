# RAWit: edit your RAW
 
RAWit is a browser-based photo editor inspired by Adobe Lightroom, built with WebGL2. Edits run on the GPU, so sliders respond in real time even on large photos.
 
> **Status:** work in progress. RAW support is planned, see the roadmap below.
 
## Features
 
- Open photos with a file picker or drag and drop (JPG, PNG, WebP)
- Smooth pan and zoom, including pinch gestures on touch screens
- Fit to window and 100% pixel view
- Non-destructive edits: the original image is never modified
- Real-time adjustments computed in a fragment shader:
  - Exposure
  - Contrast
  - Temperature
  - Saturation
  - Vignette
- Correct EXIF orientation and automatic handling of the GPU texture size limit
## Getting started
 
Open `index.html` in a modern browser that supports WebGL2 (Chrome, Edge, Firefox, Safari).
 
Once the project moves to Vite:
 
```bash
npm install
npm run dev
```
 
## How it works
 
Every edit is a plain, serializable set of parameters. The image is rendered from scratch on each change, which keeps the original untouched and makes history, presets and export straightforward to build on top.
 
Light-based adjustments (exposure, temperature, vignette) run in linear color space. Contrast and saturation run after the sRGB encode, because they are perceptual adjustments.
 
## Roadmap
 
- [x] WebGL2 renderer with pan and zoom
- [x] Edit parameters and GPU sliders
- [ ] Lightroom-style layout, before/after view and keyboard shortcuts
- [ ] Live histogram
- [ ] Undo/redo history and presets
- [ ] Full-resolution export (JPG, PNG)
- [ ] RAW decoding with LibRaw compiled to WebAssembly
- [ ] RAW pipeline: white balance, demosaicing, color matrices, tone curve
- [ ] Crop, tone curve, HSL and local masks
- [ ] Photo library with thumbnails
## Known limitations
 
- RAW files are not supported yet. Browsers cannot decode them natively.
- Images larger than the GPU texture limit are downscaled for preview.
- Colors are passed through as sRGB. A linear, wide-gamut pipeline arrives with RAW support.
## License
 
MIT
 

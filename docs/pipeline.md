# Color pipeline

The order of operations in `src/core/shaders.ts` (`develop()`). Update this file whenever the order changes.

| Step | Operation | Space |
| --- | --- | --- |
| 1 | Decode to linear light (JPEG: sRGB decode. RAW: already linear) | linear |
| 2 | White balance: temperature and tint as channel gains, normalized to keep brightness | linear |
| 3 | Exposure (multiply by 2^EV). RAW adds a baseline exposure | linear |
| 4 | Vignette | linear |
| 5 | RAW only: highlight shoulder (smooth roll-off instead of clipping) | linear |
| 6 | Encode to sRGB | sRGB |
| 7 | RAW only: base S-curve and a slight saturation boost | sRGB |
| 8 | Blacks, shadows, highlights, whites, each limited by a brightness mask | sRGB |
| 9 | Contrast around mid-gray | sRGB |
| 10 | Saturation (distance from luma) | sRGB |
| 11 | Local masks: tonal offsets, then the mask's own HSL and curve, mask by mask (see below) | sRGB |
| 12 | HSL: hue, saturation and luminance per color range | sRGB |
| 13 | Tone curve: master curve, then one curve per channel | sRGB |

Noise reduction and sharpening are not steps of `develop()`. They are passes that run before it (see "Render graph"), and the steps above read their result.

## Masks

A mask belongs to a layer (see "Layers"): it decides where that layer shows, and by how much. A layer has at most one mask. The mask is not part of `develop()` any more. The develop shader gives one layer its own edit, and the composite pass multiplies the layer's weight by the mask's value at that pixel.

- Up to eight masks share a two-layer RGBA8 texture array, four per color channel group and one per channel (`src/core/mask-atlas.ts`). The slot of a mask is the index of its layer in the stack, so the stack and the atlas are limited to eight layers together. It is at most 3072 px on the long edge and smoothly interpolated, so soft masks stay soft in full-size exports. Moving a layer redraws the channels it swaps from the stored data.
- Brush strokes are drawn on the GPU as instanced soft stamps along the path (`stamp-walker.ts` spaces them). The strokes themselves are stored as plain data (normalized coordinates), so they survive undo, saving and export, and the texture can always be rebuilt from them.
- Gradients are computed per pixel from two points (linear) or a center and radii (radial), not stored as pixels.
- Invert and amount are applied in the composite shader, so changing them never redraws a mask.
- A mask lives in photo space, like layer pictures, so it follows the photo through a crop or a turn. It does not follow a picture layer that is moved.
- The red overlay is a preview aid (`FINISH_FRAG`) and is left out of exports and histograms.

## HSL and tone curve

Both change the whole photo (a mask cannot carry them) and run last, on the display-referred result, so they act on what the user sees.

- **HSL** (`hslAdjust` in `src/core/shaders.ts`, with a CPU twin `applyHsl` in `src/state/hsl.ts` that the unit tests use). A pixel is converted to HSL. Its hue is placed between two neighboring color ranges (red 0°, orange 30°, yellow 60°, green 120°, aqua 180°, blue 240°, purple 270°, magenta 300°) and the change is a smooth blend of the two, so there are no steps between ranges. Hue moves by up to 30° at ±100, saturation scales by 0 to 2, and luminance moves lightness half way to white or black. Pixels with little saturation are mostly left alone, because their hue is noise and shifting it would add color casts to gray areas. The step is skipped entirely when every slider is zero.
- **Tone curve** (`src/state/curve.ts`). Each channel is a list of points joined by a monotone cubic spline, which cannot overshoot between points. The master curve and the red, green and blue curves are combined into one 256-texel lookup texture (`buildLut`) that the shader samples with linear filtering, so the cost is one texture read per channel whatever the number of points. A curve with no changes is not uploaded and the shader skips it. The 8-bit table is precise enough for 8-bit output; a float table would be the change to make if 16-bit export is added.
- **On masks.** Every mask can carry its own curve and HSL changes. Inside the mask loop, after the mask's tonal offsets, its HSL and then its curve are applied to the mask's result, which is blended in at the mask's value like the rest. The photo-wide HSL and curve still run last, over everything, masked or not. Curves and HSL changes sit in two small textures, one row for the whole photo and one row per mask (`curveData` and `hslData` in `core/renderer.ts`), so the shader reads a mask's row by its index and the cost does not depend on the number of masks. A mask without a curve or HSL changes does no extra work.
- The histogram and the export use the same shader, so they include both steps.

## Crop and straighten

A crop is plain data (`src/state/crop.ts`): the center of a frame on the photo, its size in units of the photo's long edge, and an angle. The frame is a rectangle that is rotated around its center and laid over the photo, so a crop does not depend on the resolution of the preview or the export.

- The vertex shader maps each corner of the output frame to a point on the photo (`vUv`) with one rotation, and the fragment shader samples the photo there. There is no extra pass and no resampling of a cropped copy, so a crop costs nothing at draw time and the export renders the frame directly.
- Masks stay attached to the photo, not to the frame: they are sampled at `vUv`, so they keep their place when the crop or angle changes. The vignette follows the frame instead (`vFrame`), as in Lightroom's post-crop vignette.
- The `View` has two sizes. `imageWidth` and `imageHeight` are the size of the frame (what is shown and exported), `sourceWidth` and `sourceHeight` the size of the photo. Pointer positions are converted to photo coordinates with `View.toNormalized`, so brushes and gradients land correctly on a rotated crop.
- While the crop tool is on, the frame is the bounding box of the turned photo, so the whole photo is visible and the crop box can be dragged over it. The box lives in a draft and enters the history only when Done is pressed. The box cannot leave the photo: a drag is limited to the farthest position that keeps all four corners inside (bisection, because the set of valid boxes is convex), and changing the angle shrinks the box when it would stick out (`fitCrop`).

## Render graph: passes before the develop shader

`src/core/render-graph.ts` runs the steps that need a whole-photo pass before `develop()`. The chain is:

source photo → noise reduction (`denoise.ts`) → sharpening (`sharpen.ts`) → `develop()`

- A stage is a fragment shader plus its settings (`Stage`). `filter-pass.ts` runs it over the whole photo and returns a new texture of the same size and kind (RGBA8 for 8-bit photos, RGBA16F for RAW data), with mipmaps. It draws in bands of about 600 000 pixels with a pause between them, so the page stays responsive, and it can be cancelled.
- Every stage keeps its result under a key made of its settings and the id of the texture it read. When settings change, only the stages whose key changed, and the ones after them, are computed again. Moving a sharpening slider does not repeat noise reduction. A neutral stage (all settings at zero) is skipped and costs nothing.
- A new chain replaces the old one only when every stage of it is done, so `Renderer` always reads a consistent result. A request that is replaced by a newer one is thrown away, and so are its textures. While a pass runs, the previous result stays on screen.
- Each result is a full-size texture. For a 24 MP RAW photo that is about 190 MB per active stage, which is why neutral stages are not kept.
- Exports wait until the passes match the current settings.
- A new stage is one new file with a shader and a `defineStage` call, plus one entry in the list in `Renderer`.

### Noise reduction

Works in an sRGB-like encoding (RAW data is encoded first and decoded after), where noise has about the same size in shadows and highlights.

- Luminance: a bilateral filter over 7 × 7 pixels. A neighbor counts less the farther it is and the more it differs in color. Detail puts back part of the removed difference (all of the large part, a fifth of the small part, which is grain).
- Color: the same filter on the two color-difference channels over 17 × 17 pixels (every second pixel), guided by brightness.

### Sharpening

An unsharp mask on brightness only, so colors get no fringes. The photo is blurred with a Gaussian of the chosen radius, and the difference between the photo and the blur is added back, times the amount. Masking measures how much brightness changes around the pixel and fades the sharpening out in flat areas. A higher masking value also protects stronger noise. The result is limited so there are no strong halos. Sharpening runs after noise reduction, so grain is not sharpened.

## Layers

The edit state is a stack of layers (`state/layers.ts`), bottom to top. The first one is the photo itself, the master: it defines the canvas size, cannot be moved or deleted, and the crop applies to the whole stack. Every layer has its own edit (sliders, tone curve, HSL, and for picture layers noise reduction and sharpening), its own blend mode and opacity, and an optional mask.

There are two kinds:

- **Picture layers** show a picture. The photo layer shows the opened photo. A duplicate of it shares the same decoded texture but has its own edit and mask. An added picture (a texture, a sky, a logo) has a place on the photo: center, width in units of the long edge, rotation.
- **Adjustment layers** have no picture. Their edit applies to everything below them, limited by their mask. The develop shader reads the accumulated result instead of the photo (`uScreenSource`). They have no noise reduction or sharpening: those would depend on a composite that changes with every edit below.

How it is drawn (`core/layer-shader.ts`, `Renderer.renderScene`):

- A stack with only the plain photo is developed straight into the canvas. Otherwise two scratch targets (RGBA16F when the GPU can render to floats) are swapped. The first plain photo layer is developed straight into the accumulator. Every later layer is developed into a third target, then `LAYER_FRAG` blends it over the accumulator: the mask weight and the opacity decide how much of the blend replaces the base.
- Blending happens in sRGB, because the blend formulas (Multiply, Screen, Overlay, Soft light, Hard light, Darken, Lighten, Difference, Color, Luminosity) are defined for display values. They are the formulas of the W3C Compositing and Blending specification, which match Photoshop. `state/blend.ts` has a CPU version of each, and a GPU test compares the two.
- Each layer has its own row in the curve and HSL lookup textures (`LUT_ROWS`), selected by `uRow`.
- Noise reduction and sharpening run per picture layer before develop. Each layer has its own render graph (`Renderer.setLayerPasses`), keyed by the layer id and its settings, so only a layer whose settings changed is computed again.
- Pictures are sampled with mipmaps and straight (not premultiplied) alpha. Pictures are scaled to at most 4096 px on the long edge (about 64 MB of GPU memory each) and stored in IndexedDB per photo. The edit state keeps only a reference (`imageId`), so history snapshots stay small.
- The edit file keeps the crop and the photo, adjustment and photo-duplicate layers. Added pictures are not part of it.
- Older edit files and saved sessions (global edit plus a list of masks) are migrated: the global edit becomes the photo layer, and every mask becomes an adjustment layer with the mask's offsets. Only seven of them fit, because the photo takes one of the eight slots.

## Why this order

- Light-based edits (white balance, exposure, vignette) belong in linear space: doubling the light is +1 EV there, and channel gains behave like real white balance.
- The shoulder sits before the sRGB encode and works on values above 1.0, which RAW data has and a JPEG does not. Pulling highlights down lowers the knee of the shoulder, so detail above 1.0 returns to the visible range. This is the RAW headroom recovery.
- JPEGs already carry their camera's tone curve, so steps 5 and 7 are skipped for them.
- Tone sliders and contrast are perceptual adjustments, so they run after the sRGB encode.

## Tuning the RAW look

The constants at the top of the fragment shader (`RAW_BASELINE_EV`, `RAW_KNEE`, `RAW_S_CURVE`, `RAW_SATURATION`) set the base look. They were chosen without calibration data, so adjust them to taste.

## RAW front end

RAW files from Bayer sensors run through RAWit's own pass (`src/core/raw-frontend.ts`) before the steps above. It reads the sensor mosaic as an integer texture and, for every output pixel:

1. subtracts the black level and scales by the white level,
2. demosaics with the Malvar-He-Cutler 5×5 filters (a bilinear-quality baseline with much less zippering; borders are mirrored by whole pixels so the color pattern stays intact),
3. multiplies by the camera's as-shot white balance and clips at sensor saturation, so blown neutrals stay white instead of turning pink,
4. applies the camera-to-sRGB matrix (LibRaw's `rgb_cam`, or one built from `cam_xyz` the way dcraw does it),
5. rotates according to the orientation flag.

The result is a 16-bit float texture of linear sRGB, so step 1 of the table above is skipped for it. Temperature and tint in step 2 are edits relative to the as-shot white balance.

Files this pass cannot handle (X-Trans and other non-Bayer sensors, missing color data, GPUs without float render targets) use LibRaw's finished image instead, decoded without auto-brightening. `?raw=libraw` in the page address forces that route, which is a quick way to compare the two pipelines.

Known limits: one black level for all channels, no highlight reconstruction, no lens corrections or noise reduction.

## Export

Export runs the same shaders as the preview, so the file matches what you see. The only difference is the background: transparent pixels are flattened onto white instead of the dark stage color. The image is rendered in horizontal bands into an offscreen framebuffer and assembled on a 2D canvas before encoding.

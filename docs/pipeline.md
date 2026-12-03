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

Noise reduction is not a step of `develop()`. It is a separate pass that runs before it (see "Noise reduction"), and the steps above read its result.

## Local adjustments (masks)

Every pixel gets its own effective edit. What a mask changes depends on the kind of adjustment:

- **Light-based adjustments** (white balance, exposure, the highlight knee, vignette) multiply the light. They commute, so the offsets of all masks are simply added to the global values, each weighted by the mask's value at that pixel, before the base look runs. Order makes no difference here.
- **Tonal adjustments** (blacks, shadows, highlights, whites, contrast, saturation) do not commute. They run after the base look: first the global edit, then every mask in turn, each blending its result in at the mask's value. The last mask in the list is applied first and the first one ends up on top, like layers, so **the order of the masks matters where they overlap**.

No extra pass is needed. The develop shader runs once per pixel.

- Up to eight masks share a two-layer RGBA8 texture array, four masks per layer and one per color channel (`src/core/mask-atlas.ts`). It is at most 3072 px on the long edge and smoothly interpolated, so soft masks stay soft in full-size exports. Moving a mask in the list redraws the channels it swaps from the stored data.
- Brush strokes are drawn on the GPU as instanced soft stamps along the path (`stamp-walker.ts` spaces them). The strokes themselves are stored as plain data (normalized coordinates), so they survive undo, saving and export, and the texture can always be rebuilt from them.
- Gradients are computed per pixel from two points (linear) or a center and radii (radial), not stored as pixels.
- Invert and amount are applied in the shader, so changing them never redraws a mask.
- The red overlay is a preview aid and is left out of exports and histograms.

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

## Noise reduction

`src/core/denoise.ts` holds the shader and the pass. It runs once over the whole photo, not per frame, and the result is kept in a second texture of the same size (RGBA8 for 8-bit photos, RGBA16F for RAW data). `Renderer` reads that texture instead of the original while it exists. It is dropped when the photo changes, and a newer request cancels an older one that is still running.

- Luminance: a bilateral filter over 7 × 7 pixels. A neighbor counts less the farther it is and the more it differs in color. Detail then puts back part of the removed difference (all of the large part, a fifth of the small part, which is grain).
- Color: the same filter on the two color-difference channels over 17 × 17 pixels (every second pixel), guided by brightness.
- RAW data is converted to an sRGB-like encoding for the filter and back afterwards, so noise has a similar size in shadows and highlights.
- The pass draws in bands of about 600 000 pixels with a pause between them, so the page stays responsive. Exports wait for it to finish.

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

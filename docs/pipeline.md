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

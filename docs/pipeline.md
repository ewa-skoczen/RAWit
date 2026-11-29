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

## RAW input

For RAW files LibRaw demosaics the sensor data, applies the camera white balance and color matrix, and returns linear 16-bit RGB in sRGB primaries, without auto-brightening so the highlight headroom survives. That data is uploaded as an RGBA16F texture.

Next stage: RAWit's own RAW front end (black level, white balance multipliers, demosaicing and the camera matrix in the shaders) replaces LibRaw's processing, and temperature and tint become a calibrated white balance.

## Export

Export runs the same shaders as the preview, so the file matches what you see. The only difference is the background: transparent pixels are flattened onto white instead of the dark stage color. The image is rendered in horizontal bands into an offscreen framebuffer and assembled on a 2D canvas before encoding.

# Color pipeline

The order of operations in `src/core/shaders.ts`. Update this file whenever the order changes.

| Step | Operation | Space |
| --- | --- | --- |
| 1 | Decode the sRGB texture to linear light | linear |
| 2 | Exposure (multiply by 2^EV) | linear |
| 3 | Temperature (warm/cool channel gain) | linear |
| 4 | Vignette | linear |
| 5 | Encode back to sRGB | sRGB |
| 6 | Contrast around mid-gray | sRGB |
| 7 | Saturation (distance from luma) | sRGB |

## Planned changes

- Stage 8: a RAW front end (black level, white balance, demosaicing, camera matrix to a linear working space) is inserted before step 1, and temperature becomes a real white balance.
- Stage 8: a tone curve is added between steps 4 and 5.

## Export

Export runs the same shaders as the preview, so the file matches what you see. The only difference is the background: transparent pixels are flattened onto white instead of the dark stage color. The image is rendered in horizontal bands into an offscreen framebuffer and assembled on a 2D canvas before encoding.

## RAW input (stage 7)

For RAW files LibRaw demosaics the sensor data, applies the camera white balance and color matrix, and returns linear 16-bit RGB in sRGB primaries. That data is uploaded as an RGBA16F texture and the shader skips step 1 (the sRGB decode), because the values are already linear. Everything after step 1 is unchanged.

Stage 8 replaces this with RAWit's own pipeline: black level, white balance, demosaicing and the camera matrix run in the shaders, so white balance becomes a real, lossless edit.

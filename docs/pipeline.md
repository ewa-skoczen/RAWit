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

export interface Histogram {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  /** Fraction (0 to 1) of pixels whose brightest channel is at or below 1/255. */
  shadowClip: number;
  /** Fraction (0 to 1) of pixels whose brightest channel is at or above 254/255. */
  highlightClip: number;
}

/**
 * Builds 256-bin histograms from RGBA bytes. Thresholds match the clipping overlay in the
 * fragment shader (0.005 and 0.995), so the overlay and the corner indicators agree.
 */
export function computeHistogram(rgba: Uint8Array): Histogram {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  let shadows = 0;
  let highlights = 0;
  const pixels = rgba.length / 4;

  for (let i = 0; i < rgba.length; i += 4) {
    const red = rgba[i];
    const green = rgba[i + 1];
    const blue = rgba[i + 2];
    r[red]++;
    g[green]++;
    b[blue]++;
    luma[Math.round(0.2126 * red + 0.7152 * green + 0.0722 * blue)]++;
    const brightest = Math.max(red, green, blue);
    if (brightest <= 1) shadows++;
    if (brightest >= 254) highlights++;
  }
  return { r, g, b, luma, shadowClip: shadows / pixels, highlightClip: highlights / pixels };
}

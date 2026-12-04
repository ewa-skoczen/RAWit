/**
 * Blend modes for layers, with a CPU version of every formula. The GPU version lives in
 * `core/layer-shader.ts`, and a test compares the two. The formulas are the ones of the W3C
 * "Compositing and Blending" specification, which match Photoshop. They work on sRGB values (0 to 1)
 * after the photo is developed, because that is what the formulas are defined for.
 */
export const BLEND_MODES = [
  { id: 'normal', label: 'Normal' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'screen', label: 'Screen' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'soft-light', label: 'Soft light' },
  { id: 'hard-light', label: 'Hard light' },
  { id: 'darken', label: 'Darken' },
  { id: 'lighten', label: 'Lighten' },
  { id: 'difference', label: 'Difference' },
  { id: 'color', label: 'Color' },
  { id: 'luminosity', label: 'Luminosity' },
] as const;

export type BlendMode = (typeof BLEND_MODES)[number]['id'];

export const isBlendMode = (value: unknown): value is BlendMode => BLEND_MODES.some((mode) => mode.id === value);

/** The number the shader uses for a mode (its position in `BLEND_MODES`). */
export const blendIndex = (mode: BlendMode): number => BLEND_MODES.findIndex((m) => m.id === mode);

type Rgb = readonly [number, number, number];

const multiply = (b: number, s: number): number => b * s;
const screen = (b: number, s: number): number => b + s - b * s;
const hardLight = (b: number, s: number): number => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));
const softLight = (b: number, s: number): number => {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return b + (2 * s - 1) * (d - b);
};

const lum = (c: Rgb): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

function clipColor(c: Rgb): Rgb {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let out: [number, number, number] = [c[0], c[1], c[2]];
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as [number, number, number];
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as [number, number, number];
  return out;
}

const setLum = (c: Rgb, l: number): Rgb => {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
};


/** The color a layer pixel `s` gives over a base pixel `b` in this mode, before opacity is applied. */
export function blendRgb(mode: BlendMode, b: Rgb, s: Rgb): [number, number, number] {
  const each = (f: (x: number, y: number) => number): [number, number, number] => [f(b[0], s[0]), f(b[1], s[1]), f(b[2], s[2])];
  switch (mode) {
    case 'multiply': return each(multiply);
    case 'screen': return each(screen);
    case 'overlay': return each((x, y) => hardLight(y, x)); // overlay is hard light with the layers swapped
    case 'soft-light': return each(softLight);
    case 'hard-light': return each(hardLight);
    case 'darken': return each(Math.min);
    case 'lighten': return each(Math.max);
    case 'difference': return each((x, y) => Math.abs(x - y));
    case 'color': return [...setLum(s, lum(b))] as [number, number, number];
    case 'luminosity': return [...setLum(b, lum(s))] as [number, number, number];
    default: return [s[0], s[1], s[2]];
  }
}

/** Puts a layer pixel over an opaque base pixel. `alpha` is the pixel's own alpha times the layer opacity. */
export function compositePixel(mode: BlendMode, base: Rgb, layer: Rgb, alpha: number): [number, number, number] {
  const blended = blendRgb(mode, base, layer);
  return [0, 1, 2].map((i) => base[i] + (blended[i] - base[i]) * alpha) as [number, number, number];
}


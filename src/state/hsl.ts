import { clamp } from '../lib/math';

/** The eight color ranges, in hue order. `hue` is the center of the range in degrees. */
export const HSL_BANDS = [
  { id: 'red', label: 'Red', hue: 0, color: '#e5484d' },
  { id: 'orange', label: 'Orange', hue: 30, color: '#f08a24' },
  { id: 'yellow', label: 'Yellow', hue: 60, color: '#e8c600' },
  { id: 'green', label: 'Green', hue: 120, color: '#46a758' },
  { id: 'aqua', label: 'Aqua', hue: 180, color: '#12a594' },
  { id: 'blue', label: 'Blue', hue: 240, color: '#3e63dd' },
  { id: 'purple', label: 'Purple', hue: 270, color: '#8e4ec6' },
  { id: 'magenta', label: 'Magenta', hue: 300, color: '#d6409f' },
] as const;

/** Change of one color range. All three go from -100 to 100. */
export interface HslBand { hue: number; sat: number; lum: number }
export type HslAdjust = HslBand[];

/** +100 on a hue slider moves the colors of that range by this many degrees. */
export const HUE_SHIFT_DEGREES = 30;
/** How far +100 or -100 on a luminance slider moves lightness toward white or black. */
export const LUM_STRENGTH = 0.5;
/** Pixels with less saturation than this are left mostly alone, because their hue is noise. */
export const GRAY_THRESHOLD = 0.2;

export const defaultHsl = (): HslAdjust => HSL_BANDS.map(() => ({ hue: 0, sat: 0, lum: 0 }));
export const isDefaultHsl = (hsl: HslAdjust): boolean => hsl.every((b) => b.hue === 0 && b.sat === 0 && b.lum === 0);

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? clamp(value, -100, 100) : 0);

/** A valid adjustment from anything, with eight bands. */
export function sanitizeHsl(input: unknown): HslAdjust {
  const list = Array.isArray(input) ? input : [];
  return HSL_BANDS.map((_, i) => {
    const band = (typeof list[i] === 'object' && list[i] !== null ? list[i] : {}) as Record<string, unknown>;
    return { hue: num(band.hue), sat: num(band.sat), lum: num(band.lum) };
  });
}

/** The values the shader reads: hue, saturation, luminance for each band, scaled to -1..1. */
export function hslUniform(hsl: HslAdjust): Float32Array {
  const out = new Float32Array(HSL_BANDS.length * 3);
  hsl.forEach((b, i) => { out[i * 3] = b.hue / 100; out[i * 3 + 1] = b.sat / 100; out[i * 3 + 2] = b.lum / 100; });
  return out;
}

/*
 * A CPU version of the shader's HSL step (see `hslAdjust` in core/shaders.ts). The shader is the real
 * thing, this one exists so the behavior can be unit-tested. Keep the two in step.
 */
type Rgb = [number, number, number];
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const CENTERS = [...HSL_BANDS.map((b) => b.hue / 360), 1];

export function rgbToHsl([r, g, b]: Rgb): Rgb {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-5) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = (((g - b) / d) % 6 + 6) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]: Rgb): Rgb {
  const k = (n: number): number => clamp(Math.abs((((h * 6 + n) % 6) + 6) % 6 - 3) - 1, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  return [l + c * (k(0) - 0.5), l + c * (k(4) - 0.5), l + c * (k(2) - 0.5)];
}

export function applyHsl(rgb: Rgb, hsl: HslAdjust): Rgb {
  const [h, s, l] = rgbToHsl(rgb);
  let i = 7;
  for (let j = 0; j < 8; j++) if (h >= CENTERS[j] && h < CENTERS[j + 1]) { i = j; break; }
  const t = smoothstep(0, 1, (h - CENTERS[i]) / (CENTERS[i + 1] - CENTERS[i]));
  const a = hsl[i];
  const b = hsl[(i + 1) % 8];
  const hue = (a.hue + (b.hue - a.hue) * t) / 100;
  const sat = (a.sat + (b.sat - a.sat) * t) / 100;
  const lum = (a.lum + (b.lum - a.lum) * t) / 100;
  const k = smoothstep(0, GRAY_THRESHOLD, s); // how much this pixel counts as colored
  const h2 = (((h + hue * (HUE_SHIFT_DEGREES / 360) * k) % 1) + 1) % 1;
  const s2 = clamp(s * (1 + sat * k), 0, 1);
  const target = lum > 0 ? 1 : 0;
  const l2 = l + (target - l) * Math.abs(lum) * LUM_STRENGTH * k;
  return hslToRgb([h2, s2, l2]);
}

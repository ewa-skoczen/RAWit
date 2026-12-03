import { clamp } from '../lib/math';

/** A point on a tone curve. Both axes run from 0 (black) to 1 (white). */
export interface CurvePoint { x: number; y: number }

export const CURVE_CHANNELS = ['rgb', 'r', 'g', 'b'] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];

/**
 * A tone curve per channel. `rgb` is applied first and moves all channels together, then `r`, `g` and `b`
 * each move one channel, which is how color is graded with curves. Points are sorted by x. The first
 * point is at x = 0 and the last at x = 1, only their height can change.
 */
export type ToneCurve = Record<CurveChannel, CurvePoint[]>;

export const MAX_CURVE_POINTS = 16;
/** Smallest horizontal distance between two points, so a curve never has a vertical step. */
export const MIN_POINT_GAP = 0.02;

const identity = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }];
export const defaultCurve = (): ToneCurve => ({ rgb: identity(), r: identity(), g: identity(), b: identity() });

export const isIdentityPoints = (points: readonly CurvePoint[]): boolean =>
  points.length === 2 && points[0].x === 0 && points[0].y === 0 && points[1].x === 1 && points[1].y === 1;
export const isDefaultCurve = (curve: ToneCurve): boolean => CURVE_CHANNELS.every((channel) => isIdentityPoints(curve[channel]));

function sanitizePoints(input: unknown): CurvePoint[] {
  if (!Array.isArray(input)) return identity();
  const points = input
    .filter((p): p is CurvePoint => typeof p === 'object' && p !== null
      && typeof (p as CurvePoint).x === 'number' && Number.isFinite((p as CurvePoint).x)
      && typeof (p as CurvePoint).y === 'number' && Number.isFinite((p as CurvePoint).y))
    .map((p) => ({ x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) }))
    .sort((a, b) => a.x - b.x);
  if (points.length < 2) return identity();
  points[0] = { x: 0, y: points[0].y };
  points[points.length - 1] = { x: 1, y: points[points.length - 1].y };
  const result: CurvePoint[] = [points[0]];
  for (let i = 1; i < points.length - 1 && result.length < MAX_CURVE_POINTS - 1; i++) {
    if (points[i].x - result[result.length - 1].x >= MIN_POINT_GAP && 1 - points[i].x >= MIN_POINT_GAP) result.push(points[i]);
  }
  result.push(points[points.length - 1]);
  return result;
}

/** A valid curve from anything. Edits saved before curves existed get the default curve. */
export function sanitizeCurve(input: unknown): ToneCurve {
  const source = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  return { rgb: sanitizePoints(source.rgb), r: sanitizePoints(source.r), g: sanitizePoints(source.g), b: sanitizePoints(source.b) };
}

/** Slopes for a monotone cubic Hermite spline (Fritsch-Carlson), so the curve never overshoots between points. */
function tangents(points: readonly CurvePoint[]): number[] {
  const n = points.length;
  const d: number[] = [];
  for (let k = 0; k < n - 1; k++) d.push((points[k + 1].y - points[k].y) / (points[k + 1].x - points[k].x));
  const m: number[] = [d[0]];
  for (let k = 1; k < n - 1; k++) m.push(d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2);
  m.push(d[n - 2]);
  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) { m[k] = 0; m[k + 1] = 0; continue; }
    const a = m[k] / d[k];
    const b = m[k + 1] / d[k];
    const s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[k] = t * a * d[k]; m[k + 1] = t * b * d[k]; }
  }
  return m;
}

/** The height of the curve at x. */
export function evalCurve(points: readonly CurvePoint[], x: number, slopes: readonly number[] = tangents(points)): number {
  if (x <= points[0].x) return points[0].y;
  const last = points.length - 1;
  if (x >= points[last].x) return points[last].y;
  let k = 0;
  while (k < last - 1 && x > points[k + 1].x) k++;
  const h = points[k + 1].x - points[k].x;
  const t = (x - points[k].x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const y = (2 * t3 - 3 * t2 + 1) * points[k].y + (t3 - 2 * t2 + t) * h * slopes[k]
    + (-2 * t3 + 3 * t2) * points[k + 1].y + (t3 - t2) * h * slopes[k + 1];
  return clamp(y, 0, 1);
}

export const LUT_SIZE = 256;

/**
 * The whole curve as a lookup table the shader samples: 256 RGBA8 texels, one per input level, where
 * red, green and blue hold the result for that channel after the master curve and the channel curve.
 */
export function buildLut(curve: ToneCurve): Uint8Array {
  const slopes = {
    rgb: tangents(curve.rgb), r: tangents(curve.r), g: tangents(curve.g), b: tangents(curve.b),
  };
  const lut = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i++) {
    const master = evalCurve(curve.rgb, i / (LUT_SIZE - 1), slopes.rgb);
    lut[i * 4] = Math.round(evalCurve(curve.r, master, slopes.r) * 255);
    lut[i * 4 + 1] = Math.round(evalCurve(curve.g, master, slopes.g) * 255);
    lut[i * 4 + 2] = Math.round(evalCurve(curve.b, master, slopes.b) * 255);
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

/**
 * Adds a point. A point too close to a neighbor is not added, and the neighbor is returned instead so the
 * caller can drag that one. `index` is the point to drag in the new list.
 */
export function addPoint(points: readonly CurvePoint[], x: number, y: number): { points: CurvePoint[]; index: number } {
  const cx = clamp(x, 0, 1);
  const cy = clamp(y, 0, 1);
  let nearest = 0;
  for (let i = 1; i < points.length; i++) if (Math.abs(points[i].x - cx) < Math.abs(points[nearest].x - cx)) nearest = i;
  if (points.length >= MAX_CURVE_POINTS || Math.abs(points[nearest].x - cx) < MIN_POINT_GAP) return { points: [...points], index: nearest };
  const next = [...points, { x: cx, y: cy }].sort((a, b) => a.x - b.x);
  return { points: next, index: next.findIndex((p) => p.x === cx && p.y === cy) };
}

/** Moves a point. The ends only move up and down, and the others stay between their neighbors. */
export function movePoint(points: readonly CurvePoint[], index: number, x: number, y: number): CurvePoint[] {
  const last = points.length - 1;
  const lo = index === 0 ? 0 : points[index - 1].x + MIN_POINT_GAP;
  const hi = index === last ? 1 : points[index + 1].x - MIN_POINT_GAP;
  const nx = index === 0 ? 0 : index === last ? 1 : clamp(x, lo, hi);
  return points.map((p, i) => (i === index ? { x: nx, y: clamp(y, 0, 1) } : p));
}

/** Removes a point. The two ends cannot be removed. */
export function removePoint(points: readonly CurvePoint[], index: number): CurvePoint[] {
  if (index <= 0 || index >= points.length - 1) return [...points];
  return points.filter((_, i) => i !== index);
}

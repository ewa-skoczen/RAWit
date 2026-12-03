import { clamp } from '../lib/math';
import { defaultCurve, sanitizeCurve, type ToneCurve } from './curve';
import { defaultParams, type EditParams } from './edit-params';
import { defaultHsl, sanitizeHsl, type HslAdjust } from './hsl';
import { sanitizeParams } from './serialize';

/** The most masks one photo can have. They share a two-layer texture: four masks per layer, one per color channel. */
export const MAX_MASKS = 8;

export type MaskKind = 'brush' | 'linear' | 'radial';

/** One brush stroke. Coordinates are normalized (0 to 1 across the image), so strokes do not depend on resolution. */
export interface BrushStroke {
  erase: boolean;
  /** Brush diameter as a fraction of the image's long edge. */
  size: number;
  hardness: number;
  flow: number;
  /** x, y, pressure for every point, flattened. */
  points: number[];
}

/**
 * A local adjustment: a mask plus a set of slider offsets. Where the mask is white, the offsets
 * are added to the global edit, so a mask at 50% applies half of them.
 */
export interface Mask {
  id: string;
  name: string;
  kind: MaskKind;
  /** Opacity of the whole mask, 0 to 100. */
  amount: number;
  invert: boolean;
  /** Softness of a radial gradient's edge, 0 to 100. */
  feather: number;
  /** Linear gradient: x1, y1, x2, y2. Radial: center x, center y, radius x, radius y. All normalized. */
  geometry: number[];
  strokes: BrushStroke[];
  delta: EditParams;
  /** Tone curve and HSL changes that apply only where the mask is. */
  curve: ToneCurve;
  hsl: HslAdjust;
}

const KINDS: readonly MaskKind[] = ['brush', 'linear', 'radial'];
const MAX_STROKES = 500;
const MAX_POINTS = 30000; // numbers per stroke, so 10,000 points

export function createMask(kind: MaskKind, name: string, geometry: number[] = []): Mask {
  const id = `mask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, name, kind, amount: 100, invert: false, feather: 50, geometry, strokes: [], delta: defaultParams(), curve: defaultCurve(), hsl: defaultHsl() };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const finite = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

function sanitizeStroke(input: unknown): BrushStroke | null {
  if (!isRecord(input) || !Array.isArray(input.points)) return null;
  const numbers = input.points.slice(0, MAX_POINTS).map((value) => finite(value, Number.NaN));
  const usable = numbers.length - (numbers.length % 3);
  const points = numbers.slice(0, usable);
  if (points.length === 0 || points.some(Number.isNaN)) return null;
  for (let i = 0; i < points.length; i += 3) {
    points[i] = clamp(points[i], -0.5, 1.5);
    points[i + 1] = clamp(points[i + 1], -0.5, 1.5);
    points[i + 2] = clamp(points[i + 2], 0, 1);
  }
  return {
    erase: input.erase === true,
    size: clamp(finite(input.size, 0.05), 0.002, 0.5),
    hardness: clamp(finite(input.hardness, 0.5), 0, 1),
    flow: clamp(finite(input.flow, 1), 0.01, 1),
    points,
  };
}

/** Turns anything into a valid list of masks. Used for saved edits and imported edit files. */
export function sanitizeMasks(input: unknown): Mask[] {
  if (!Array.isArray(input)) return [];
  const masks: Mask[] = [];
  for (const item of input) {
    if (masks.length >= MAX_MASKS) break;
    if (!isRecord(item) || !KINDS.includes(item.kind as MaskKind)) continue;
    const kind = item.kind as MaskKind;

    let geometry: number[] = [];
    if (kind !== 'brush') {
      const raw = Array.isArray(item.geometry) ? item.geometry.slice(0, 4).map((value) => finite(value, Number.NaN)) : [];
      if (raw.length !== 4 || raw.some(Number.isNaN)) continue; // a gradient without a shape is useless
      geometry = raw;
    }
    const strokes = kind === 'brush' && Array.isArray(item.strokes)
      ? item.strokes.slice(0, MAX_STROKES).map(sanitizeStroke).filter((stroke): stroke is BrushStroke => stroke !== null)
      : [];

    masks.push({
      id: typeof item.id === 'string' && item.id ? item.id.slice(0, 60) : createMask(kind, '').id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 40) : `Mask ${masks.length + 1}`,
      kind,
      amount: clamp(finite(item.amount, 100), 0, 100),
      invert: item.invert === true,
      feather: clamp(finite(item.feather, 50), 0, 100),
      geometry,
      strokes,
      delta: sanitizeParams(item.delta),
      curve: sanitizeCurve(item.curve),
      hsl: sanitizeHsl(item.hsl),
    });
  }
  return masks;
}

/**
 * Moves a mask one place up (-1) or down (1) in the list. Masks higher in the list are applied later,
 * on top of the ones below. Returns the same array when the mask cannot move.
 */
export function moveMask(masks: readonly Mask[], id: string, direction: -1 | 1): readonly Mask[] {
  const from = masks.findIndex((mask) => mask.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= masks.length) return masks;
  const moved = [...masks];
  [moved[from], moved[to]] = [moved[to], moved[from]];
  return moved;
}

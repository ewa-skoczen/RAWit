import { clamp } from '../lib/math';

/** Noise reduction settings, each from 0 to 100. */
export interface Denoise {
  /** How strongly brightness noise (grain) is smoothed. */
  luminance: number;
  /** How much of the fine texture that the smoothing took away is put back. */
  detail: number;
  /** How strongly color noise (blotches of color) is smoothed. */
  color: number;
}

export const defaultDenoise = (): Denoise => ({ luminance: 0, detail: 50, color: 0 });

/** True when the settings change nothing. Detail alone does nothing without luminance smoothing. */
export const isNeutralDenoise = (d: Denoise): boolean => d.luminance === 0 && d.color === 0;

const value = (input: unknown, fallback: number): number =>
  (typeof input === 'number' && Number.isFinite(input) ? clamp(input, 0, 100) : fallback);

/** Valid settings from anything. Edits saved before noise reduction existed get the neutral ones. */
export function sanitizeDenoise(input: unknown): Denoise {
  const source = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const base = defaultDenoise();
  return { luminance: value(source.luminance, base.luminance), detail: value(source.detail, base.detail), color: value(source.color, base.color) };
}

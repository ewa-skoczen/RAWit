import { clamp } from '../lib/math';

/** Sharpening settings. */
export interface Sharpen {
  /** Strength, 0 to 150. Zero turns sharpening off. */
  amount: number;
  /** Size of the details that are sharpened, in pixels of the photo, 0.5 to 3. */
  radius: number;
  /** How much flat areas are protected from sharpening, 0 to 100. High values sharpen only edges. */
  masking: number;
}

export const SHARPEN_RANGE = {
  amount: { min: 0, max: 150 },
  radius: { min: 0.5, max: 3 },
  masking: { min: 0, max: 100 },
} as const;

export const defaultSharpen = (): Sharpen => ({ amount: 0, radius: 1, masking: 0 });

/** True when the settings change nothing. */
export const isNeutralSharpen = (s: Sharpen): boolean => s.amount === 0;

const value = (input: unknown, key: keyof Sharpen, fallback: number): number => {
  const { min, max } = SHARPEN_RANGE[key];
  return typeof input === 'number' && Number.isFinite(input) ? clamp(input, min, max) : fallback;
};

/** Valid settings from anything. Edits saved before sharpening existed get the neutral ones. */
export function sanitizeSharpen(input: unknown): Sharpen {
  const source = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const base = defaultSharpen();
  return {
    amount: value(source.amount, 'amount', base.amount),
    radius: value(source.radius, 'radius', base.radius),
    masking: value(source.masking, 'masking', base.masking),
  };
}

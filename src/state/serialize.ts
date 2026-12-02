import { clamp } from '../lib/math';
import { SLIDERS, defaultParams, type EditParams } from './edit-params';

/** Turns anything into valid params: unknown keys are dropped, bad values fall back to defaults. */
export function sanitizeParams(input: unknown): EditParams {
  const params = defaultParams();
  if (typeof input !== 'object' || input === null) return params;
  const source = input as Record<string, unknown>;
  for (const slider of SLIDERS) {
    const value = source[slider.key];
    if (typeof value === 'number' && Number.isFinite(value)) params[slider.key] = clamp(value, slider.min, slider.max);
  }
  return params;
}

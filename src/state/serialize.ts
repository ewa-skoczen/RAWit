import { clamp } from '../lib/math';
import { SLIDERS, defaultParams, type EditParams } from './edit-params';

const FORMAT = 'rawit-edit';
const VERSION = 1;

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

export function serializeEdit(params: EditParams): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, params }, null, 2);
}

/** Parses an exported edit file. Returns null when the text is not a RAWit edit file. */
export function parseEdit(text: string): EditParams | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) return null;
    const file = data as { format?: unknown; params?: unknown };
    if (file.format !== FORMAT || typeof file.params !== 'object' || file.params === null) return null;
    return sanitizeParams(file.params);
  } catch {
    return null;
  }
}

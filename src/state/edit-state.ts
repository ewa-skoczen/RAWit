import { sanitizeCrop, type Crop } from './crop';
import { defaultCurve, sanitizeCurve, type ToneCurve } from './curve';
import { defaultParams, type EditParams } from './edit-params';
import { defaultDenoise, sanitizeDenoise, type Denoise } from './denoise';
import { defaultHsl, sanitizeHsl, type HslAdjust } from './hsl';
import { defaultSharpen, sanitizeSharpen, type Sharpen } from './sharpen';
import { sanitizeMasks, type Mask } from './masks';
import { sanitizeParams } from './serialize';

/** Everything the user has done to a photo: the global edit, the local masks and the crop. */
export interface EditState {
  params: EditParams;
  masks: Mask[];
  /** The crop and straighten angle, or null for the whole photo. */
  crop: Crop | null;
  /** The tone curve, applied last to the whole photo. */
  curve: ToneCurve;
  /** Hue, saturation and luminance changes for eight color ranges. */
  hsl: HslAdjust;
  /** Noise reduction, applied to the photo before everything else. */
  denoise: Denoise;
  /** Sharpening, applied after noise reduction and before everything else. */
  sharpen: Sharpen;
}

export const defaultState = (): EditState => ({ params: defaultParams(), masks: [], crop: null, curve: defaultCurve(), hsl: defaultHsl(), denoise: defaultDenoise(), sharpen: defaultSharpen() });

/** Valid state from anything. Edits saved before masks or crops existed still load. */
export function sanitizeState(input: unknown): EditState {
  if (typeof input === 'object' && input !== null && 'params' in input) {
    const source = input as { params: unknown; masks?: unknown; crop?: unknown; curve?: unknown; hsl?: unknown; denoise?: unknown; sharpen?: unknown };
    return {
      params: sanitizeParams(source.params),
      masks: sanitizeMasks(source.masks),
      crop: sanitizeCrop(source.crop),
      curve: sanitizeCurve(source.curve),
      hsl: sanitizeHsl(source.hsl),
      denoise: sanitizeDenoise(source.denoise),
      sharpen: sanitizeSharpen(source.sharpen),
    };
  }
  return { ...defaultState(), params: sanitizeParams(input) };
}

const FORMAT = 'rawit-edit';
const VERSION = 6;

export function serializeState(state: EditState): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, params: state.params, masks: state.masks, crop: state.crop, curve: state.curve, hsl: state.hsl, denoise: state.denoise, sharpen: state.sharpen }, null, 2);
}

/** Parses an exported edit file (version 1 had no masks, versions below 3 no crop, versions below 4 no curve or HSL, versions below 5 no noise reduction, versions below 6 no sharpening). Returns null when it is not a RAWit edit file. */
export function parseState(text: string): EditState | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) return null;
    const file = data as { format?: unknown; params?: unknown; masks?: unknown; crop?: unknown; curve?: unknown; hsl?: unknown; denoise?: unknown; sharpen?: unknown };
    if (file.format !== FORMAT || typeof file.params !== 'object' || file.params === null) return null;
    return sanitizeState({ params: file.params, masks: file.masks, crop: file.crop, curve: file.curve, hsl: file.hsl, denoise: file.denoise, sharpen: file.sharpen });
  } catch {
    return null;
  }
}

import { sanitizeCrop, type Crop } from './crop';
import { defaultParams, type EditParams } from './edit-params';
import { sanitizeMasks, type Mask } from './masks';
import { sanitizeParams } from './serialize';

/** Everything the user has done to a photo: the global edit, the local masks and the crop. */
export interface EditState {
  params: EditParams;
  masks: Mask[];
  /** The crop and straighten angle, or null for the whole photo. */
  crop: Crop | null;
}

export const defaultState = (): EditState => ({ params: defaultParams(), masks: [], crop: null });

/** Valid state from anything. Edits saved before masks or crops existed still load. */
export function sanitizeState(input: unknown): EditState {
  if (typeof input === 'object' && input !== null && 'params' in input) {
    const source = input as { params: unknown; masks?: unknown; crop?: unknown };
    return { params: sanitizeParams(source.params), masks: sanitizeMasks(source.masks), crop: sanitizeCrop(source.crop) };
  }
  return { params: sanitizeParams(input), masks: [], crop: null };
}

const FORMAT = 'rawit-edit';
const VERSION = 3;

export function serializeState(state: EditState): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, params: state.params, masks: state.masks, crop: state.crop }, null, 2);
}

/** Parses an exported edit file (version 1 had no masks, versions below 3 no crop). Returns null when it is not a RAWit edit file. */
export function parseState(text: string): EditState | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) return null;
    const file = data as { format?: unknown; params?: unknown; masks?: unknown; crop?: unknown };
    if (file.format !== FORMAT || typeof file.params !== 'object' || file.params === null) return null;
    return sanitizeState({ params: file.params, masks: file.masks, crop: file.crop });
  } catch {
    return null;
  }
}

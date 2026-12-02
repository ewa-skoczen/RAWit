import { defaultParams, type EditParams } from './edit-params';
import { sanitizeMasks, type Mask } from './masks';
import { sanitizeParams } from './serialize';

/** Everything the user has done to a photo: the global edit plus the local masks. */
export interface EditState {
  params: EditParams;
  masks: Mask[];
}

export const defaultState = (): EditState => ({ params: defaultParams(), masks: [] });

/** Valid state from anything. Edits saved before masks existed are plain params and still load. */
export function sanitizeState(input: unknown): EditState {
  if (typeof input === 'object' && input !== null && 'params' in input) {
    const source = input as { params: unknown; masks?: unknown };
    return { params: sanitizeParams(source.params), masks: sanitizeMasks(source.masks) };
  }
  return { params: sanitizeParams(input), masks: [] };
}

const FORMAT = 'rawit-edit';
const VERSION = 2;

export function serializeState(state: EditState): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, params: state.params, masks: state.masks }, null, 2);
}

/** Parses an exported edit file (version 1 had no masks). Returns null when it is not a RAWit edit file. */
export function parseState(text: string): EditState | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) return null;
    const file = data as { format?: unknown; params?: unknown; masks?: unknown };
    if (file.format !== FORMAT || typeof file.params !== 'object' || file.params === null) return null;
    return sanitizeState({ params: file.params, masks: file.masks });
  } catch {
    return null;
  }
}

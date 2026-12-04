import { sanitizeCrop, type Crop } from './crop';
import { BASE_IMAGE, createBaseLayer, layersFromLegacy, sanitizeLayers, type Layer } from './layers';

/**
 * Everything the user has done to a photo: the crop and the stack of layers. The first layer shows the photo
 * itself, and each layer has its own edit and its own mask. See `layers.ts`.
 */
export interface EditState {
  /** The crop and straighten angle, or null for the whole photo. It applies to the whole stack. */
  crop: Crop | null;
  /** From the bottom layer to the top one. The first is always the base layer. */
  layers: Layer[];
}

export const defaultState = (): EditState => ({ crop: null, layers: [createBaseLayer()] });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * Valid state from anything. Edits saved before layers existed (a global edit plus masks, or plain
 * slider values from the very first version) still load: see `layersFromLegacy`.
 */
export function sanitizeState(input: unknown): EditState {
  if (!isRecord(input)) return defaultState();
  if (Array.isArray(input.layers)) return { crop: sanitizeCrop(input.crop), layers: sanitizeLayers(input.layers) };
  if ('params' in input) return { crop: sanitizeCrop(input.crop), layers: layersFromLegacy(input) };
  return { crop: null, layers: layersFromLegacy({ params: input }) };
}

const FORMAT = 'rawit-edit';
const VERSION = 7;

/** Layers that show another picture are not written: the picture is not part of an edit file. */
export function serializeState(state: EditState): string {
  const portable = state.layers.filter((layer) => layer.kind === 'adjustment' || layer.imageId === BASE_IMAGE);
  return JSON.stringify({ format: FORMAT, version: VERSION, crop: state.crop, layers: portable }, null, 2);
}

/**
 * Parses an exported edit file. Versions below 7 had a global edit and masks instead of layers (version 1 had
 * no masks, versions below 3 no crop, versions below 4 no curve or HSL, versions below 5 no noise
 * reduction, version 5 no sharpening). Returns null when it is not a RAWit edit file.
 */
export function parseState(text: string): EditState | null {
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data) || data.format !== FORMAT) return null;
    if (Array.isArray(data.layers)) return sanitizeState({ crop: data.crop, layers: data.layers });
    if (!isRecord(data.params)) return null;
    return sanitizeState({ params: data.params, masks: data.masks, crop: data.crop, curve: data.curve, hsl: data.hsl, denoise: data.denoise, sharpen: data.sharpen });
  } catch {
    return null;
  }
}

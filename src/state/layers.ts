import { clamp } from '../lib/math';
import { isBlendMode, type BlendMode } from './blend';
import { normalizeAngle } from './crop';
import { defaultCurve, sanitizeCurve, type ToneCurve } from './curve';
import { defaultDenoise, sanitizeDenoise, type Denoise } from './denoise';
import { defaultParams, type EditParams } from './edit-params';
import { defaultHsl, sanitizeHsl, type HslAdjust } from './hsl';
import { sanitizeMask, type Mask } from './masks';
import { sanitizeParams } from './serialize';
import { defaultSharpen, sanitizeSharpen, type Sharpen } from './sharpen';

/**
 * Everything a layer does to its picture. Each layer has its own copy, so every layer can be edited
 * separately. Noise reduction and sharpening only apply to layers that have a picture.
 */
export interface LayerEdit {
  params: EditParams;
  curve: ToneCurve;
  hsl: HslAdjust;
  denoise: Denoise;
  sharpen: Sharpen;
}

export const defaultLayerEdit = (): LayerEdit => ({
  params: defaultParams(), curve: defaultCurve(), hsl: defaultHsl(), denoise: defaultDenoise(), sharpen: defaultSharpen(),
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const finite = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

export function sanitizeLayerEdit(input: unknown): LayerEdit {
  const source = isRecord(input) ? input : {};
  return {
    params: sanitizeParams(source.params),
    curve: sanitizeCurve(source.curve),
    hsl: sanitizeHsl(source.hsl),
    denoise: sanitizeDenoise(source.denoise),
    sharpen: sanitizeSharpen(source.sharpen),
  };
}

/**
 * The two kinds of layer:
 *  - an image layer shows a picture: the photo that was opened (the base layer and its duplicates) or
 *    another picture that was added
 *  - an adjustment layer has no picture of its own. Its edit is applied to everything below it.
 * Both can have a mask, which decides where the layer shows.
 */
export type LayerKind = 'image' | 'adjustment';

/** The picture id of the photo that was opened. Every layer with this id shows that photo, so duplicates share its data. */
export const BASE_IMAGE = 'base';
/** The first layer of every photo. It decides the size of the canvas, and it cannot be deleted or moved. */
export const BASE_LAYER_ID = 'base';

export interface Layer {
  id: string;
  name: string;
  kind: LayerKind;
  /** Which stored picture an image layer shows. Null for an adjustment layer. */
  imageId: string | null;
  /** Width divided by height of the picture (image layers). */
  aspect: number;
  visible: boolean;
  /** 0 to 100. */
  opacity: number;
  blend: BlendMode;
  /** Placement of an added picture on the photo. A layer that shows the photo itself fills the canvas and ignores these. */
  cx: number;
  cy: number;
  /** Width of the picture in units of the photo's long edge, so 1 is as wide as the long edge. */
  scale: number;
  /** How far the picture is turned clockwise, in degrees, -180 to 180. */
  angle: number;
  edit: LayerEdit;
  /** Where the layer shows. Null shows it everywhere. */
  mask: Mask | null;
}

/** Layers per photo, the base layer included. This is also the number of masks, one per layer. */
export const MAX_LAYERS = 8;
export const SCALE_RANGE = { min: 0.02, max: 4 } as const;
export const CENTER_RANGE = { min: -0.5, max: 1.5 } as const;

const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
export const newImageId = (): string => newId('img');

/** True for a layer that shows the photo that was opened: it fills the canvas exactly, with no placement. */
export const showsPhoto = (layer: Layer): boolean => layer.kind === 'image' && layer.imageId === BASE_IMAGE;
export const isBaseLayer = (layer: Layer): boolean => layer.id === BASE_LAYER_ID;
/** Only layers with a picture can be noise-reduced or sharpened. */
export const hasPicture = (layer: Layer): boolean => layer.kind === 'image';

const layerDefaults = (): Omit<Layer, 'id' | 'name' | 'kind' | 'imageId'> => ({
  aspect: 1, visible: true, opacity: 100, blend: 'normal', cx: 0.5, cy: 0.5, scale: 1, angle: 0, edit: defaultLayerEdit(), mask: null,
});

export const createBaseLayer = (): Layer => ({ ...layerDefaults(), id: BASE_LAYER_ID, name: 'Photo', kind: 'image', imageId: BASE_IMAGE });

/** An adjustment layer starts neutral: it changes nothing until its sliders are moved. */
export const createAdjustmentLayer = (name: string): Layer => ({ ...layerDefaults(), id: newId('layer'), name, kind: 'adjustment', imageId: null });

/** A new layer for a picture that was added. It fits inside the photo, centered. */
export function createImageLayer(name: string, imageId: string, aspect: number, photoWidth: number, photoHeight: number): Layer {
  const long = Math.max(photoWidth, photoHeight);
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const width = Math.min(photoWidth, photoHeight * safeAspect) / long; // the largest size that fits
  return {
    ...layerDefaults(), id: newId('layer'), name, kind: 'image', imageId, aspect: safeAspect,
    scale: clamp(width, SCALE_RANGE.min, SCALE_RANGE.max),
  };
}

function sanitizeLayer(item: unknown, taken: Set<string>): Layer | null {
  if (!isRecord(item)) return null;
  const kind: LayerKind = item.kind === 'adjustment' ? 'adjustment' : 'image';
  const imageId = kind === 'image' && typeof item.imageId === 'string' && item.imageId ? item.imageId.slice(0, 80) : null;
  if (kind === 'image' && !imageId) return null;
  let id = typeof item.id === 'string' && item.id ? item.id.slice(0, 60) : newId('layer');
  if (taken.has(id)) id = newId('layer');
  taken.add(id);
  return {
    id,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : 'Layer',
    kind,
    imageId,
    aspect: clamp(finite(item.aspect, 1), 0.01, 100),
    visible: item.visible !== false,
    opacity: clamp(finite(item.opacity, 100), 0, 100),
    blend: isBlendMode(item.blend) ? item.blend : 'normal',
    cx: clamp(finite(item.cx, 0.5), CENTER_RANGE.min, CENTER_RANGE.max),
    cy: clamp(finite(item.cy, 0.5), CENTER_RANGE.min, CENTER_RANGE.max),
    scale: clamp(finite(item.scale, 1), SCALE_RANGE.min, SCALE_RANGE.max),
    angle: normalizeAngle(finite(item.angle, 0)),
    edit: sanitizeLayerEdit(item.edit),
    mask: sanitizeMask(item.mask),
  };
}

/**
 * Valid layers from anything, from the bottom one to the top one. The base layer is always first: it is
 * added when it is missing and moved to the front when it is elsewhere.
 */
export function sanitizeLayers(input: unknown): Layer[] {
  const taken = new Set<string>();
  const layers = (Array.isArray(input) ? input : []).map((item) => sanitizeLayer(item, taken)).filter((layer): layer is Layer => layer !== null);
  const base = layers.find(isBaseLayer);
  const rest = layers.filter((layer) => !isBaseLayer(layer)).slice(0, MAX_LAYERS - 1);
  const first: Layer = base
    ? { ...base, kind: 'image', imageId: BASE_IMAGE, blend: 'normal', cx: 0.5, cy: 0.5, scale: 1, angle: 0 }
    : createBaseLayer();
  return [first, ...rest];
}

/**
 * Layers for edits saved before layers existed. The global edit becomes the base layer, and every local
 * mask becomes an adjustment layer with the same offsets, curve and HSL changes and the same mask. The old
 * list had its first mask on top, the stack has its top layer last.
 */
export function layersFromLegacy(source: Record<string, unknown>): Layer[] {
  const base: Layer = { ...createBaseLayer(), edit: sanitizeLayerEdit({ params: source.params, curve: source.curve, hsl: source.hsl, denoise: source.denoise, sharpen: source.sharpen }) };
  const masks = Array.isArray(source.masks) ? source.masks : [];
  const adjustments: Layer[] = [];
  for (const item of masks) {
    if (adjustments.length >= MAX_LAYERS - 1) break;
    const mask = sanitizeMask(item);
    if (!mask || !isRecord(item)) continue;
    adjustments.push({ ...createAdjustmentLayer(mask.name), edit: sanitizeLayerEdit({ params: item.delta, curve: item.curve, hsl: item.hsl }), mask });
  }
  return [base, ...adjustments.reverse()];
}

/** The stack is stored from the bottom layer to the top one. Moves a layer one place up (1) or down (-1). The base layer stays at the bottom. */
export function moveLayer(layers: readonly Layer[], id: string, direction: -1 | 1): readonly Layer[] {
  const from = layers.findIndex((layer) => layer.id === id);
  const to = from + direction;
  if (from < 1 || to < 1 || to >= layers.length) return layers;
  const moved = [...layers];
  [moved[from], moved[to]] = [moved[to], moved[from]];
  return moved;
}

/** A copy of a layer right above it, with the same picture, edit and mask. Returns the same array when the stack is full. */
export function duplicateLayer(layers: readonly Layer[], id: string): readonly Layer[] {
  const index = layers.findIndex((layer) => layer.id === id);
  if (index < 0 || layers.length >= MAX_LAYERS) return layers;
  const original = layers[index];
  const copy: Layer = {
    ...original, id: newId('layer'), name: `${original.name} copy`,
    mask: original.mask ? { ...original.mask, id: newId('mask') } : null,
  };
  return [...layers.slice(0, index + 1), copy, ...layers.slice(index + 1)];
}

/** Picture ids that are still in use by the stack, the photo itself left out. */
export const usedImages = (layers: readonly Layer[]): Set<string> =>
  new Set(layers.flatMap((layer) => (layer.imageId && layer.imageId !== BASE_IMAGE ? [layer.imageId] : [])));

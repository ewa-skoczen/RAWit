import { describe, expect, it } from 'vitest';
import { defaultParams } from './edit-params';
import {
  BASE_IMAGE, BASE_LAYER_ID, MAX_LAYERS, createAdjustmentLayer, createBaseLayer, createImageLayer, duplicateLayer,
  hasPicture, layersFromLegacy, moveLayer, sanitizeLayers, showsPhoto, usedImages,
} from './layers';
import { createMask } from './masks';

const base = createBaseLayer();
const picture = (name: string) => createImageLayer(name, `img-${name}`, 1.5, 6000, 4000);

describe('new layers', () => {
  it('the base layer shows the photo and has a neutral edit and no mask', () => {
    expect(base).toMatchObject({ id: BASE_LAYER_ID, kind: 'image', imageId: BASE_IMAGE, opacity: 100, blend: 'normal', mask: null });
    expect(base.edit.params).toEqual(defaultParams());
    expect(showsPhoto(base)).toBe(true);
  });
  it('an adjustment layer has no picture and starts neutral', () => {
    const layer = createAdjustmentLayer('Sky');
    expect(layer).toMatchObject({ kind: 'adjustment', imageId: null, mask: null });
    expect(layer.edit.params).toEqual(defaultParams());
    expect(hasPicture(layer)).toBe(false);
    expect(showsPhoto(layer)).toBe(false);
  });
  it('an image layer fits inside the photo, centered', () => {
    expect(createImageLayer('a', 'i', 1.5, 6000, 4000).scale).toBeCloseTo(1);
    expect(createImageLayer('b', 'i', 1, 6000, 4000).scale).toBeCloseTo(4000 / 6000); // limited by the short edge
    expect(createImageLayer('c', 'i', 4, 6000, 4000).scale).toBeCloseTo(1); // limited by the long edge
  });
});

describe('sanitizeLayers', () => {
  it('always has the base layer first', () => {
    expect(sanitizeLayers(undefined)).toEqual([base]);
    const a = createAdjustmentLayer('A');
    const layers = sanitizeLayers([a, { ...base, opacity: 40 }]);
    expect(layers.map((l) => l.id)).toEqual([BASE_LAYER_ID, a.id]);
    expect(layers[0].opacity).toBe(40);
  });
  it('forces the base layer to show the photo, unblended and unplaced', () => {
    const [first] = sanitizeLayers([{ ...base, blend: 'multiply', cx: 0.1, scale: 2, angle: 40 }]);
    expect(first).toMatchObject({ blend: 'normal', cx: 0.5, scale: 1, angle: 0 });
  });
  it('repairs numbers and drops what is not a layer', () => {
    const layers = sanitizeLayers([base, { nope: 1 }, 5, null, { kind: 'image' }, { kind: 'image', imageId: 'i', opacity: 900, blend: 'bogus', scale: 0, cx: 'x', angle: 370 }]);
    expect(layers).toHaveLength(2);
    expect(layers[1]).toMatchObject({ opacity: 100, blend: 'normal', scale: 0.02, cx: 0.5, angle: 10 });
  });
  it('gives layers unique ids and limits their number', () => {
    const many = Array.from({ length: MAX_LAYERS + 4 }, () => ({ id: 'same', kind: 'adjustment' }));
    const layers = sanitizeLayers(many);
    expect(layers).toHaveLength(MAX_LAYERS);
    expect(new Set(layers.map((l) => l.id)).size).toBe(MAX_LAYERS);
  });
  it('keeps the edit and the mask of a layer', () => {
    const layer = { ...createAdjustmentLayer('A'), mask: createMask('radial', 'R', [0.5, 0.5, 0.2, 0.2]) };
    layer.edit.params.exposure = 1.25;
    const [, clean] = sanitizeLayers(JSON.parse(JSON.stringify([base, layer])));
    expect(clean.edit.params.exposure).toBe(1.25);
    expect(clean.mask?.kind).toBe('radial');
  });
});

describe('stack operations', () => {
  it('move within the stack, but never the base layer or below it', () => {
    const [a, b] = [createAdjustmentLayer('a'), createAdjustmentLayer('b')];
    const stack = [base, a, b];
    expect(moveLayer(stack, a.id, 1).map((l) => l.id)).toEqual([BASE_LAYER_ID, b.id, a.id]);
    expect(moveLayer(stack, a.id, -1)).toBe(stack); // that would put it under the base layer
    expect(moveLayer(stack, BASE_LAYER_ID, 1)).toBe(stack);
    expect(moveLayer(stack, b.id, 1)).toBe(stack);
  });
  it('duplicate right above the original, with the same picture, edit and a new mask', () => {
    const a = { ...picture('a'), mask: createMask('brush', 'B') };
    const result = duplicateLayer([base, a], a.id);
    expect(result.map((l) => l.name)).toEqual(['Photo', 'a', 'a copy']);
    expect(result[2].imageId).toBe(a.imageId);
    expect(result[2].id).not.toBe(a.id);
    expect(result[2].mask?.id).not.toBe(a.mask.id);
  });
  it('the photo can be duplicated, and the copy still shows the photo', () => {
    const result = duplicateLayer([base], BASE_LAYER_ID);
    expect(showsPhoto(result[1])).toBe(true);
    expect(result[1].id).not.toBe(BASE_LAYER_ID);
  });
  it('cannot be duplicated past the limit', () => {
    const full = sanitizeLayers(Array.from({ length: MAX_LAYERS }, () => ({ kind: 'adjustment' })));
    expect(duplicateLayer(full, full[1].id)).toBe(full);
  });
  it('lists the added pictures in use, not the photo', () => {
    expect([...usedImages([base, picture('a'), createAdjustmentLayer('x')])]).toEqual(['img-a']);
  });
});

describe('layers from edits saved before layers existed', () => {
  it('make the global edit the base layer and every mask an adjustment layer, first mask on top', () => {
    const m1 = { ...createMask('radial', 'First', [0.5, 0.5, 0.2, 0.2]), delta: { exposure: 1 } };
    const m2 = { ...createMask('brush', 'Second'), delta: { contrast: 30 } };
    const layers = layersFromLegacy({ params: { saturation: 15 }, masks: [m1, m2] });
    expect(layers.map((l) => l.name)).toEqual(['Photo', 'Second', 'First']);
    expect(layers[0].edit.params.saturation).toBe(15);
    expect(layers[2].edit.params.exposure).toBe(1);
    expect(layers[1].edit.params.contrast).toBe(30);
    expect(layers[2].kind).toBe('adjustment');
    expect(layers[2].mask?.kind).toBe('radial');
  });
  it('carry over the curve and HSL of a mask, and skip broken masks', () => {
    const hsl = Array.from({ length: 8 }, () => ({ hue: 0, sat: 0, lum: 0 }));
    hsl[2] = { hue: 10, sat: -20, lum: 5 };
    const layers = layersFromLegacy({ params: {}, masks: [{ kind: 'bogus' }, { ...createMask('brush', 'B'), hsl }] });
    expect(layers).toHaveLength(2);
    expect(layers[1].edit.hsl[2]).toEqual({ hue: 10, sat: -20, lum: 5 });
  });
  it('keep at most seven masks, since the base layer takes the eighth place', () => {
    const masks = Array.from({ length: 8 }, (_, i) => createMask('brush', `m${i}`));
    expect(layersFromLegacy({ params: {}, masks })).toHaveLength(MAX_LAYERS);
  });
});

import { describe, expect, it } from 'vitest';
import { defaultParams } from './edit-params';
import { defaultState, parseState, sanitizeState, serializeState } from './edit-state';
import { BASE_IMAGE, createAdjustmentLayer, createImageLayer } from './layers';
import { createMask } from './masks';

describe('sanitizeState', () => {
  it('loads edits saved before masks existed (plain params)', () => {
    const state = sanitizeState({ ...defaultParams(), exposure: 1.5 });
    expect(state.layers).toHaveLength(1);
    expect(state.layers[0].edit.params.exposure).toBe(1.5);
    expect(state.crop).toBeNull();
  });

  it('loads edits saved with a global edit and masks', () => {
    const mask = createMask('radial', 'Radial 1', [0.5, 0.5, 0.2, 0.2]);
    const state = sanitizeState({
      params: { contrast: 20 }, masks: [{ ...mask, delta: { exposure: 0.5 } }], curve: null, crop: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5, angle: 3 },
    });
    expect(state.layers).toHaveLength(2);
    expect(state.layers[0].edit.params.contrast).toBe(20);
    expect(state.layers[1]).toMatchObject({ name: 'Radial 1', kind: 'adjustment' });
    expect(state.layers[1].edit.params.exposure).toBe(0.5);
    expect(state.crop?.angle).toBe(3);
  });

  it('drops a broken crop but keeps the rest', () => {
    const state = sanitizeState({ params: { contrast: 5 }, masks: [], crop: { cx: 'x' } });
    expect(state.crop).toBeNull();
    expect(state.layers[0].edit.params.contrast).toBe(5);
  });

  it('keeps layers of the current format', () => {
    const layer = createAdjustmentLayer('Sky');
    layer.edit.params.exposure = -1;
    const state = sanitizeState(JSON.parse(JSON.stringify({ ...defaultState(), layers: [...defaultState().layers, layer] })));
    expect(state.layers.map((l) => l.name)).toEqual(['Photo', 'Sky']);
    expect(state.layers[1].edit.params.exposure).toBe(-1);
  });

  it('turns garbage into the default state', () => {
    expect(sanitizeState(null)).toEqual(defaultState());
    expect(sanitizeState('x')).toEqual(defaultState());
  });
});

describe('edit files', () => {
  it('round-trips layers, masks and a crop', () => {
    const sky = { ...createAdjustmentLayer('Sky'), blend: 'multiply' as const, opacity: 60, mask: { ...createMask('brush', 'B'), strokes: [{ erase: false, size: 0.05, hardness: 0.5, flow: 1, points: [0.1, 0.2, 1] }] } };
    sky.edit.params.highlights = -40;
    sky.edit.denoise = { luminance: 30, detail: 70, color: 55 };
    const state = { crop: { cx: 0.4, cy: 0.5, w: 0.6, h: 0.4, angle: -3.5 }, layers: [...defaultState().layers, sky] };
    expect(parseState(serializeState(state))).toEqual(state);
  });

  it('leaves out layers that show another picture, but keeps duplicates of the photo', () => {
    const [base] = defaultState().layers;
    const other = createImageLayer('Logo', 'img-1', 1, 6000, 4000);
    const copy = { ...base, id: 'copy-1' };
    const parsed = parseState(serializeState({ crop: null, layers: [base, other, copy] }));
    expect(parsed?.layers.map((l) => l.id)).toEqual([base.id, 'copy-1']);
    expect(parsed?.layers.every((l) => l.imageId === BASE_IMAGE)).toBe(true);
  });

  it('still reads files of version 3 (global edit, masks, crop)', () => {
    const file = JSON.stringify({ format: 'rawit-edit', version: 3, params: { exposure: 1 }, masks: [], crop: null });
    expect(parseState(file)?.layers[0].edit.params.exposure).toBe(1);
  });

  it('still reads version 1 files, which had no masks', () => {
    const file = JSON.stringify({ format: 'rawit-edit', version: 1, params: { exposure: 2 } });
    const state = parseState(file);
    expect(state?.layers).toHaveLength(1);
    expect(state?.layers[0].edit.params.exposure).toBe(2);
  });

  it('reads files of version 6 with a global edit, sharpening and masks with their own curve', () => {
    const file = JSON.stringify({
      format: 'rawit-edit', version: 6, params: { exposure: 1 }, sharpen: { amount: 40, radius: 1.2, masking: 10 },
      masks: [{ ...createMask('linear', 'Grad', [0.5, 0, 0.5, 1]), delta: { exposure: -1 } }], layers: undefined,
    });
    const state = parseState(file);
    expect(state?.layers[0].edit.sharpen.amount).toBe(40);
    expect(state?.layers[1].edit.params.exposure).toBe(-1);
  });

  it('rejects files that are not RAWit edits', () => {
    expect(parseState('not json')).toBeNull();
    expect(parseState('{"a":1}')).toBeNull();
    expect(parseState('{"format":"rawit-edit"}')).toBeNull();
  });
});

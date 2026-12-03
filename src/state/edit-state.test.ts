import { describe, expect, it } from 'vitest';
import { defaultParams } from './edit-params';
import { defaultState, parseState, sanitizeState, serializeState } from './edit-state';
import { createMask } from './masks';

describe('sanitizeState', () => {
  it('loads edits saved before masks existed (plain params)', () => {
    const state = sanitizeState({ ...defaultParams(), exposure: 1.5 });
    expect(state.params.exposure).toBe(1.5);
    expect(state.masks).toEqual([]);
    expect(state.crop).toBeNull();
  });

  it('drops a broken crop but keeps the rest', () => {
    const state = sanitizeState({ params: { contrast: 5 }, masks: [], crop: { cx: 'x' } });
    expect(state.crop).toBeNull();
    expect(state.params.contrast).toBe(5);
  });

  it('keeps params and masks of the current format', () => {
    const mask = createMask('radial', 'Radial 1', [0.5, 0.5, 0.2, 0.2]);
    const state = sanitizeState({ params: { contrast: 20 }, masks: [mask] });
    expect(state.params.contrast).toBe(20);
    expect(state.masks).toHaveLength(1);
  });

  it('turns garbage into the default state', () => {
    expect(sanitizeState(null)).toEqual(defaultState());
  });
});

describe('edit files', () => {
  it('round-trips params and masks', () => {
    const mask = { ...createMask('brush', 'Brush 1'), strokes: [{ erase: false, size: 0.05, hardness: 0.5, flow: 1, points: [0.1, 0.2, 1] }] };
    const state = { params: { ...defaultParams(), exposure: 1 }, masks: [mask], crop: null };
    expect(parseState(serializeState(state))).toEqual(state);
  });

  it('round-trips a crop', () => {
    const state = { params: defaultParams(), masks: [], crop: { cx: 0.4, cy: 0.5, w: 0.6, h: 0.4, angle: -3.5 } };
    expect(parseState(serializeState(state))).toEqual(state);
  });

  it('still reads version 1 files, which had no masks', () => {
    const file = JSON.stringify({ format: 'rawit-edit', version: 1, params: { exposure: 2 } });
    expect(parseState(file)).toEqual({ params: { ...defaultParams(), exposure: 2 }, masks: [], crop: null });
  });

  it('rejects files that are not RAWit edits', () => {
    expect(parseState('not json')).toBeNull();
    expect(parseState('{"a":1}')).toBeNull();
  });
});

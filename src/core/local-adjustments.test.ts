import { describe, expect, it } from 'vitest';
import { SLIDERS, defaultParams } from '../state/edit-params';
import { MAX_MASKS, createMask } from '../state/masks';
import { PARAM_ORDER, buildLocalAdjustments, shaderUnits } from './local-adjustments';
import { FRAG } from './shaders';

describe('PARAM_ORDER', () => {
  it('matches the order of the sliders, which the shader depends on', () => {
    expect(PARAM_ORDER).toEqual(SLIDERS.map((slider) => slider.key));
  });
});

describe('buildLocalAdjustments', () => {
  it('packs amounts, inversion and offsets in shader units', () => {
    const mask = { ...createMask('radial', 'r', [0.5, 0.5, 0.2, 0.2]), amount: 50, invert: true, delta: { ...defaultParams(), exposure: 1.5, contrast: 40 } };
    const local = buildLocalAdjustments([mask], 0);
    expect(local.amount[0]).toBe(0.5);
    expect(local.invert[0]).toBe(1);
    expect(local.deltas[PARAM_ORDER.indexOf('exposure')]).toBe(1.5); // stops are not scaled
    expect(local.deltas[PARAM_ORDER.indexOf('contrast')]).toBeCloseTo(0.4, 6);
    expect(local.overlay).toBe(0);
  });

  it('leaves unused slots at zero', () => {
    const local = buildLocalAdjustments([], -1);
    expect([...local.amount, ...local.invert, ...local.deltas].every((value) => value === 0)).toBe(true);
  });

  it('converts units per parameter', () => {
    expect(shaderUnits('exposure', 2)).toBe(2);
    expect(shaderUnits('saturation', 50)).toBe(0.5);
  });
});

describe('mask limits', () => {
  it('sizes the packed arrays for every mask', () => {
    const local = buildLocalAdjustments([], -1);
    expect(local.amount).toHaveLength(MAX_MASKS);
    expect(local.invert).toHaveLength(MAX_MASKS);
    expect(local.deltas).toHaveLength(MAX_MASKS * PARAM_ORDER.length);
  });

  it('keeps the shader arrays in step with MAX_MASKS', () => {
    expect(FRAG).toContain(`uMaskDelta[${MAX_MASKS * PARAM_ORDER.length}]`);
    expect(FRAG).toContain(`float weight[${MAX_MASKS}]`);
    expect(FRAG).toContain(`uMaskAmount[${MAX_MASKS / 4}]`);
  });
});

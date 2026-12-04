import { describe, expect, it } from 'vitest';
import { BLEND_MODES, blendIndex, blendRgb, compositePixel } from './blend';

const near = (a: readonly number[], b: readonly number[]): void => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5));

describe('blend modes', () => {
  it('list their shader numbers in order', () => {
    expect(BLEND_MODES.map((m) => blendIndex(m.id))).toEqual(BLEND_MODES.map((_, i) => i));
  });
  it('normal takes the layer, multiply darkens, screen lightens', () => {
    near(blendRgb('normal', [0.2, 0.4, 0.6], [0.9, 0.1, 0.3]), [0.9, 0.1, 0.3]);
    near(blendRgb('multiply', [0.5, 0.5, 0.5], [0.5, 1, 0]), [0.25, 0.5, 0]);
    near(blendRgb('screen', [0.5, 0.5, 0.5], [0.5, 1, 0]), [0.75, 1, 0.5]);
  });
  it('overlay and hard light are each other with the layers swapped', () => {
    const a = [0.3, 0.6, 0.8] as const;
    const b = [0.7, 0.2, 0.5] as const;
    near(blendRgb('overlay', a, b), blendRgb('hard-light', b, a));
  });
  it('soft light leaves the base alone for a middle gray layer', () => {
    near(blendRgb('soft-light', [0.2, 0.5, 0.9], [0.5, 0.5, 0.5]), [0.2, 0.5, 0.9]);
  });
  it('darken, lighten and difference compare channels', () => {
    near(blendRgb('darken', [0.2, 0.8, 0.5], [0.4, 0.3, 0.5]), [0.2, 0.3, 0.5]);
    near(blendRgb('lighten', [0.2, 0.8, 0.5], [0.4, 0.3, 0.5]), [0.4, 0.8, 0.5]);
    near(blendRgb('difference', [0.2, 0.8, 0.5], [0.4, 0.3, 0.5]), [0.2, 0.5, 0]);
  });
  it('color keeps the base brightness and luminosity keeps the base color', () => {
    const base = [0.2, 0.5, 0.8] as const;
    const layer = [0.9, 0.1, 0.1] as const;
    const lum = (c: readonly number[]): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    expect(lum(blendRgb('color', base, layer))).toBeCloseTo(lum(base), 5);
    expect(lum(blendRgb('luminosity', base, layer))).toBeCloseTo(lum(layer), 5);
    near(blendRgb('color', base, base), base);
    near(blendRgb('luminosity', base, base), base);
  });
  it('mixes by alpha', () => {
    near(compositePixel('normal', [0, 0, 0], [1, 1, 1], 0.25), [0.25, 0.25, 0.25]);
    near(compositePixel('multiply', [0.5, 0.5, 0.5], [0, 0, 0], 0), [0.5, 0.5, 0.5]);
  });
});

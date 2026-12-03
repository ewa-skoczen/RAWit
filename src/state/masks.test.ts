import { describe, expect, it } from 'vitest';
import { defaultParams } from './edit-params';
import { MAX_MASKS, createMask, moveMask, sanitizeMasks } from './masks';

const stroke = { erase: false, size: 0.05, hardness: 0.5, flow: 1, points: [0.1, 0.2, 1, 0.3, 0.4, 1] };

describe('createMask', () => {
  it('starts at full amount with no offsets and no strokes', () => {
    const mask = createMask('brush', 'Brush 1');
    expect(mask).toMatchObject({ kind: 'brush', name: 'Brush 1', amount: 100, invert: false, strokes: [] });
    expect(mask.delta).toEqual(defaultParams());
  });

  it('gives every mask its own id', () => {
    expect(createMask('brush', 'a').id).not.toBe(createMask('brush', 'b').id);
  });
});

describe('sanitizeMasks', () => {
  it('turns anything that is not a list into no masks', () => {
    expect(sanitizeMasks(undefined)).toEqual([]);
    expect(sanitizeMasks('x')).toEqual([]);
  });

  it('keeps at most MAX_MASKS masks', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ kind: 'brush', name: `m${i}`, strokes: [] }));
    expect(sanitizeMasks(many)).toHaveLength(MAX_MASKS);
  });

  it('drops unknown kinds and gradients without a usable shape', () => {
    const masks = sanitizeMasks([
      { kind: 'spiral' },
      { kind: 'linear', geometry: [0, 0, 1] },
      { kind: 'linear', geometry: [0, 0.2, 1, 'x'] },
      { kind: 'radial', geometry: [0.5, 0.5, 0.2, 0.2] },
    ]);
    expect(masks).toHaveLength(1);
    expect(masks[0].kind).toBe('radial');
  });

  it('clamps numbers and sanitizes the offsets', () => {
    const [mask] = sanitizeMasks([{ kind: 'radial', geometry: [0.5, 0.5, 0.2, 0.2], amount: 500, feather: -20, delta: { exposure: 99 } }]);
    expect(mask).toMatchObject({ amount: 100, feather: 0 });
    expect(mask.delta.exposure).toBe(5);
  });

  it('keeps valid strokes and repairs their numbers', () => {
    const [mask] = sanitizeMasks([{
      kind: 'brush',
      strokes: [stroke, { ...stroke, size: 9, flow: 0, points: [0.1, 0.2, 1, 0.5] }, { points: 'no' }, { ...stroke, points: [] }],
    }]);
    expect(mask.strokes).toHaveLength(2);
    expect(mask.strokes[0].points).toEqual(stroke.points);
    expect(mask.strokes[1]).toMatchObject({ size: 0.5, flow: 0.01 });
    expect(mask.strokes[1].points).toHaveLength(3); // a dangling number is cut off
  });

  it('ignores strokes on gradient masks', () => {
    const [mask] = sanitizeMasks([{ kind: 'linear', geometry: [0, 0, 1, 1], strokes: [stroke] }]);
    expect(mask.strokes).toEqual([]);
  });
});

describe('moveMask', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => createMask('brush', name));

  it('moves a mask up and down', () => {
    expect(moveMask([a, b, c], b.id, -1).map((m) => m.name)).toEqual(['b', 'a', 'c']);
    expect(moveMask([a, b, c], b.id, 1).map((m) => m.name)).toEqual(['a', 'c', 'b']);
  });

  it('returns the same list when the mask is already at the end, or unknown', () => {
    const masks = [a, b, c];
    expect(moveMask(masks, a.id, -1)).toBe(masks);
    expect(moveMask(masks, c.id, 1)).toBe(masks);
    expect(moveMask(masks, 'missing', 1)).toBe(masks);
  });

  it('does not change the original list', () => {
    const masks = [a, b];
    moveMask(masks, a.id, 1);
    expect(masks.map((m) => m.name)).toEqual(['a', 'b']);
  });
});

describe('curve and HSL on a mask', () => {
  it('start neutral and survive sanitizing', () => {
    const mask = createMask('radial', 'R', [0.5, 0.5, 0.2, 0.2]);
    mask.curve.rgb = [{ x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 }];
    mask.hsl[2] = { hue: 10, sat: -20, lum: 5 };
    const [clean] = sanitizeMasks(JSON.parse(JSON.stringify([mask])));
    expect(clean.curve).toEqual(mask.curve);
    expect(clean.hsl).toEqual(mask.hsl);
  });
  it('are filled in for masks saved before they existed', () => {
    const old = { id: 'a', name: 'Old', kind: 'radial', geometry: [0.5, 0.5, 0.2, 0.2], delta: {} };
    const [mask] = sanitizeMasks([old]);
    expect(mask.curve.rgb).toHaveLength(2);
    expect(mask.hsl).toHaveLength(8);
  });
});

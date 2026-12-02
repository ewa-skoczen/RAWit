import { describe, expect, it } from 'vitest';
import { defaultParams } from './edit-params';
import { sanitizeParams } from './serialize';

describe('sanitizeParams', () => {
  it('clamps out-of-range values', () => {
    expect(sanitizeParams({ exposure: 99, contrast: -500 })).toMatchObject({ exposure: 5, contrast: -100 });
  });

  it('fills missing keys with defaults', () => {
    expect(sanitizeParams({ exposure: 1 })).toEqual({ ...defaultParams(), exposure: 1 });
  });

  it('ignores values that are not finite numbers', () => {
    expect(sanitizeParams({ exposure: 'bright', contrast: Number.NaN })).toEqual(defaultParams());
  });

  it('turns anything that is not an object into defaults', () => {
    expect(sanitizeParams(null)).toEqual(defaultParams());
    expect(sanitizeParams('x')).toEqual(defaultParams());
  });
});

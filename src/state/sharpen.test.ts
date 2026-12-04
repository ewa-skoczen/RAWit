import { describe, expect, it } from 'vitest';
import { defaultSharpen, isNeutralSharpen, sanitizeSharpen } from './sharpen';

describe('sharpen settings', () => {
  it('start neutral', () => {
    expect(isNeutralSharpen(defaultSharpen())).toBe(true);
  });
  it('are active when the amount is set, whatever the other values are', () => {
    expect(isNeutralSharpen({ amount: 30, radius: 1, masking: 0 })).toBe(false);
    expect(isNeutralSharpen({ amount: 0, radius: 3, masking: 100 })).toBe(true);
  });
  it('are sanitized', () => {
    expect(sanitizeSharpen(undefined)).toEqual(defaultSharpen());
    expect(sanitizeSharpen({ amount: 500, radius: 0, masking: -4 })).toEqual({ amount: 150, radius: 0.5, masking: 0 });
    expect(sanitizeSharpen({ amount: 'x', radius: 2 })).toEqual({ amount: 0, radius: 2, masking: 0 });
  });
});

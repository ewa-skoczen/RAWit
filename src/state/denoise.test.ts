import { describe, expect, it } from 'vitest';
import { defaultDenoise, isNeutralDenoise, sanitizeDenoise } from './denoise';

describe('denoise settings', () => {
  it('start neutral', () => {
    expect(isNeutralDenoise(defaultDenoise())).toBe(true);
  });
  it('are active when luminance or color is set, but not detail alone', () => {
    expect(isNeutralDenoise({ luminance: 10, detail: 50, color: 0 })).toBe(false);
    expect(isNeutralDenoise({ luminance: 0, detail: 50, color: 5 })).toBe(false);
    expect(isNeutralDenoise({ luminance: 0, detail: 100, color: 0 })).toBe(true);
  });
  it('are sanitized', () => {
    expect(sanitizeDenoise(null)).toEqual(defaultDenoise());
    expect(sanitizeDenoise({ luminance: 150, detail: -3, color: 'x' })).toEqual({ luminance: 100, detail: 0, color: 0 });
    expect(sanitizeDenoise({ luminance: 40 }).detail).toBe(50);
  });
});

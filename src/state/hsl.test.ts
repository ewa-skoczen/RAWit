import { describe, expect, it } from 'vitest';
import { applyHsl, defaultHsl, hslToRgb, hslUniform, isDefaultHsl, rgbToHsl, sanitizeHsl } from './hsl';

const close = (a: number[], b: number[], digits = 4): void => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

describe('color conversion', () => {
  it('round-trips', () => {
    for (const c of [[1, 0, 0], [0.2, 0.6, 0.9], [0.5, 0.5, 0.5], [0.9, 0.8, 0.1], [0, 0, 0], [1, 1, 1]] as Array<[number, number, number]>) {
      close(hslToRgb(rgbToHsl(c)), c);
    }
  });
  it('puts pure colors at the right hue', () => {
    expect(rgbToHsl([1, 0, 0])[0]).toBeCloseTo(0);
    expect(rgbToHsl([0, 1, 0])[0]).toBeCloseTo(1 / 3);
    expect(rgbToHsl([0, 0, 1])[0]).toBeCloseTo(2 / 3);
    expect(rgbToHsl([1, 1, 0])[0]).toBeCloseTo(1 / 6);
  });
});

describe('applyHsl', () => {
  it('changes nothing when every slider is zero', () => {
    for (const c of [[1, 0, 0], [0.3, 0.7, 0.2], [0.5, 0.5, 0.5], [0.1, 0.2, 0.9]] as Array<[number, number, number]>) {
      close(applyHsl(c, defaultHsl()), c);
    }
  });
  it('desaturates only the chosen color', () => {
    const hsl = defaultHsl();
    hsl[5] = { hue: 0, sat: -100, lum: 0 };   // blue
    close(applyHsl([0, 0, 1], hsl), [0.5, 0.5, 0.5]);
    close(applyHsl([1, 0, 0], hsl), [1, 0, 0]);
    close(applyHsl([0, 1, 0], hsl), [0, 1, 0]);
  });
  it('leaves grays alone, whatever the sliders say', () => {
    const hsl = defaultHsl().map(() => ({ hue: 100, sat: 100, lum: 100 }));
    const out = applyHsl([0.4, 0.4, 0.4], hsl);
    expect(Math.abs(out[0] - out[1])).toBeLessThan(1e-9);
  });
  it('moves yellow toward green with a positive hue shift', () => {
    const hsl = defaultHsl();
    hsl[2] = { hue: 100, sat: 0, lum: 0 };
    const [h] = rgbToHsl(applyHsl([1, 1, 0], hsl));
    expect(h).toBeGreaterThan(1 / 6 + 0.05);
    expect(h).toBeLessThan(1 / 3);
  });
  it('brightens and darkens', () => {
    const up = defaultHsl(); up[3] = { hue: 0, sat: 0, lum: 100 };
    const down = defaultHsl(); down[3] = { hue: 0, sat: 0, lum: -100 };
    const green: [number, number, number] = [0.1, 0.7, 0.2];
    expect(rgbToHsl(applyHsl(green, up))[2]).toBeGreaterThan(rgbToHsl(green)[2]);
    expect(rgbToHsl(applyHsl(green, down))[2]).toBeLessThan(rgbToHsl(green)[2]);
  });
  it('has no jumps: a smooth change of hue gives a smooth change of result', () => {
    const hsl = defaultHsl();
    hsl[0] = { hue: 0, sat: -100, lum: 0 };
    let previous = applyHsl(hslToRgb([0, 1, 0.5]), hsl);
    for (let i = 1; i <= 360; i++) {
      const next = applyHsl(hslToRgb([i / 360, 1, 0.5]), hsl);
      for (let c = 0; c < 3; c++) expect(Math.abs(next[c] - previous[c])).toBeLessThan(0.05);
      previous = next;
    }
  });
});

describe('state helpers', () => {
  it('sanitizes to eight clamped bands', () => {
    const hsl = sanitizeHsl([{ hue: 500, sat: 'x', lum: -3 }]);
    expect(hsl).toHaveLength(8);
    expect(hsl[0]).toEqual({ hue: 100, sat: 0, lum: -3 });
    expect(isDefaultHsl(sanitizeHsl(null))).toBe(true);
  });
  it('packs the values for the shader', () => {
    const hsl = defaultHsl();
    hsl[1] = { hue: 50, sat: -100, lum: 25 };
    const u = hslUniform(hsl);
    expect(u).toHaveLength(24);
    expect(Array.from(u.slice(3, 6))).toEqual([0.5, -1, 0.25]);
  });
});

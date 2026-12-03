import { describe, expect, it } from 'vitest';
import {
  addPoint, buildLut, defaultCurve, evalCurve, isDefaultCurve, movePoint, removePoint, sanitizeCurve, MAX_CURVE_POINTS,
} from './curve';

describe('evalCurve', () => {
  it('is the identity for the default curve', () => {
    const { rgb } = defaultCurve();
    for (const x of [0, 0.1, 0.5, 0.77, 1]) expect(evalCurve(rgb, x)).toBeCloseTo(x, 9);
  });
  it('passes through its points', () => {
    const points = [{ x: 0, y: 0 }, { x: 0.25, y: 0.1 }, { x: 0.75, y: 0.9 }, { x: 1, y: 1 }];
    for (const p of points) expect(evalCurve(points, p.x)).toBeCloseTo(p.y, 9);
  });
  it('never overshoots between points (monotone)', () => {
    const points = [{ x: 0, y: 0 }, { x: 0.3, y: 0.7 }, { x: 0.6, y: 0.72 }, { x: 1, y: 1 }];
    let previous = 0;
    for (let i = 0; i <= 200; i++) {
      const y = evalCurve(points, i / 200);
      expect(y).toBeGreaterThanOrEqual(previous - 1e-9);
      expect(y).toBeLessThanOrEqual(1);
      previous = y;
    }
  });
  it('can be inverted', () => {
    const points = [{ x: 0, y: 1 }, { x: 1, y: 0 }];
    expect(evalCurve(points, 0.25)).toBeCloseTo(0.75, 9);
  });
});

describe('buildLut', () => {
  it('is a straight ramp for the default curve', () => {
    const lut = buildLut(defaultCurve());
    expect(lut).toHaveLength(256 * 4);
    for (const i of [0, 1, 100, 200, 255]) {
      expect(lut[i * 4]).toBe(i);
      expect(lut[i * 4 + 1]).toBe(i);
      expect(lut[i * 4 + 2]).toBe(i);
      expect(lut[i * 4 + 3]).toBe(255);
    }
  });
  it('applies the master curve, then a channel curve', () => {
    const curve = defaultCurve();
    curve.rgb = [{ x: 0, y: 0.5 }, { x: 1, y: 1 }];       // lifts blacks to 0.5
    curve.r = [{ x: 0, y: 0 }, { x: 1, y: 0.5 }];          // halves red afterwards
    const lut = buildLut(curve);
    expect(lut[0]).toBe(Math.round(0.25 * 255));           // red: 0.5 * 0.5
    expect(lut[1]).toBe(Math.round(0.5 * 255));            // green: only the master curve
    expect(lut[255 * 4]).toBe(Math.round(0.5 * 255));      // red at white: 1 * 0.5
  });
});

describe('editing points', () => {
  const base = defaultCurve().rgb;
  it('adds a point in order and returns its index', () => {
    const { points, index } = addPoint(base, 0.5, 0.7);
    expect(points).toHaveLength(3);
    expect(index).toBe(1);
    expect(points[1]).toEqual({ x: 0.5, y: 0.7 });
  });
  it('does not add a point on top of another one', () => {
    const { points, index } = addPoint(base, 0.01, 0.3);
    expect(points).toHaveLength(2);
    expect(index).toBe(0);
  });
  it('stops adding at the limit', () => {
    let points = base;
    for (let i = 1; i < 40; i++) points = addPoint(points, i / 40, 0.5).points;
    expect(points.length).toBeLessThanOrEqual(MAX_CURVE_POINTS);
  });
  it('keeps the ends at x = 0 and x = 1 and points between neighbors', () => {
    let points = addPoint(addPoint(base, 0.3, 0.3).points, 0.6, 0.6).points;
    points = movePoint(points, 0, 0.4, 0.2);
    expect(points[0]).toEqual({ x: 0, y: 0.2 });
    points = movePoint(points, 1, 0.9, 0.5);          // may not pass the next point
    expect(points[1].x).toBeLessThan(points[2].x);
    points = movePoint(points, 2, -1, 2);
    expect(points[2].x).toBeGreaterThan(points[1].x);
    expect(points[2].y).toBe(1);
  });
  it('removes inner points only', () => {
    const three = addPoint(base, 0.5, 0.5).points;
    expect(removePoint(three, 1)).toHaveLength(2);
    expect(removePoint(three, 0)).toHaveLength(3);
    expect(removePoint(three, 2)).toHaveLength(3);
  });
});

describe('sanitizeCurve', () => {
  it('gives the default curve for garbage', () => {
    expect(isDefaultCurve(sanitizeCurve(null))).toBe(true);
    expect(isDefaultCurve(sanitizeCurve({ rgb: 'x', r: [{ x: 'a' }] }))).toBe(true);
  });
  it('sorts, clamps and fixes the ends', () => {
    const curve = sanitizeCurve({ rgb: [{ x: 0.8, y: 2 }, { x: 0.2, y: -1 }, { x: 0.5, y: 0.5 }] });
    expect(curve.rgb.map((p) => p.x)).toEqual([0, 0.5, 1]);
    expect(curve.rgb[0].y).toBe(0);
    expect(curve.rgb[2].y).toBe(1);
  });
  it('drops points that crowd each other', () => {
    const curve = sanitizeCurve({ rgb: [{ x: 0, y: 0 }, { x: 0.3, y: 0.4 }, { x: 0.305, y: 0.5 }, { x: 1, y: 1 }] });
    expect(curve.rgb).toHaveLength(3);
  });
  it('round-trips through JSON', () => {
    const curve = defaultCurve();
    curve.g = [{ x: 0, y: 0.1 }, { x: 0.5, y: 0.6 }, { x: 1, y: 1 }];
    expect(sanitizeCurve(JSON.parse(JSON.stringify(curve)))).toEqual(curve);
  });
});

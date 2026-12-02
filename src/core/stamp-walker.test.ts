import { describe, expect, it } from 'vitest';
import { StampWalker } from './stamp-walker';

// A 1000×1000 mask and a brush 10% of the long edge wide: radius 50, a stamp every 15 pixels.
const brush = { size: 0.1, flow: 0.8 };

describe('StampWalker', () => {
  it('stamps once for a single click', () => {
    expect(new StampWalker(1000, 1000, brush).add(0.5, 0.5)).toEqual([500, 500, 50, 0.8]);
  });

  it('places stamps at an even spacing along a line', () => {
    const walker = new StampWalker(1000, 1000, brush);
    walker.add(0, 0.5);
    const stamps = walker.add(0.3, 0.5); // 300 pixels
    expect(stamps.length / 4).toBe(Math.floor(300 / 15));
    expect(stamps[0]).toBe(15);
    expect(stamps[4]).toBe(30);
  });

  it('gives the same stamps whether a stroke arrives in pieces or at once', () => {
    const pieces = new StampWalker(1000, 1000, brush);
    const whole = new StampWalker(1000, 1000, brush);
    const split = [...pieces.add(0, 0.5), ...pieces.add(0.1, 0.5), ...pieces.add(0.3, 0.5)];
    const direct = [...whole.add(0, 0.5), ...whole.add(0.3, 0.5)];
    expect(split.length).toBe(direct.length);
    split.forEach((value, i) => expect(value).toBeCloseTo(direct[i], 9));
  });

  it('scales the radius with pressure but never below a fifth', () => {
    const light = new StampWalker(1000, 1000, brush).add(0.5, 0.5, 0.5);
    const none = new StampWalker(1000, 1000, brush).add(0.5, 0.5, 0);
    expect(light[2]).toBe(25);
    expect(none[2]).toBe(10);
  });

  it('adds nothing when the brush has not moved', () => {
    const walker = new StampWalker(1000, 1000, brush);
    walker.add(0.5, 0.5);
    expect(walker.add(0.5, 0.5)).toEqual([]);
  });
});

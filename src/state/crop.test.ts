import { describe, expect, it } from 'vitest';
import {
  editFrame, extents, fineAngle, fitCrop, frameSize, frameToSource, fullCrop, isFullFrame, isInside,
  normalizeAngle, quarterTurn, quarterTurns, sanitizeCrop, withAspect, withFineAngle,
} from './crop';

const W = 6000;
const H = 4000;

describe('angles', () => {
  it('wraps into -180..180', () => {
    expect(normalizeAngle(270)).toBe(-90);
    expect(normalizeAngle(-190)).toBe(170);
    expect(normalizeAngle(180)).toBe(180);
  });
  it('splits into turns and a fine part', () => {
    expect(fineAngle(93)).toBeCloseTo(3);
    expect(fineAngle(-87)).toBeCloseTo(3);
    expect(quarterTurns(-90)).toBe(3);
    expect(quarterTurns(179)).toBe(2);
  });
  it('keeps the turns when the fine angle changes', () => {
    expect(withFineAngle({ ...fullCrop(W, H, 90) }, 5).angle).toBe(95);
  });
});

describe('full crop', () => {
  it('is the whole photo and counts as no crop', () => {
    const crop = fullCrop(W, H);
    expect(frameSize(crop, W, H)).toEqual({ width: W, height: H });
    expect(isFullFrame(crop, W, H)).toBe(true);
    expect(isInside(crop, W, H)).toBe(true);
  });
  it('swaps its size after a quarter turn', () => {
    const crop = fullCrop(W, H, 90);
    expect(frameSize(crop, W, H)).toEqual({ width: H, height: W });
    expect(isFullFrame(crop, W, H)).toBe(false);
    expect(isInside(crop, W, H)).toBe(true);
  });
  it('quarterTurn keeps the same part of the photo', () => {
    const crop = { cx: 0.4, cy: 0.6, w: 0.5, h: 0.3, angle: 0 };
    const turned = quarterTurn(crop, 1);
    expect(turned).toMatchObject({ cx: 0.4, cy: 0.6, w: 0.3, h: 0.5, angle: 90 });
    expect(quarterTurn(turned, -1)).toEqual(crop);
  });
});

describe('fitCrop', () => {
  it('shrinks a crop that sticks out when the photo is turned', () => {
    const crop = fitCrop({ ...fullCrop(W, H), angle: 5 }, W, H);
    expect(isInside(crop, W, H)).toBe(true);
    expect(crop.w).toBeLessThan(1);
    expect(crop.w / crop.h).toBeCloseTo(1.5, 5); // the shape stays
  });
  it('moves a crop back inside', () => {
    const crop = fitCrop({ cx: 0.98, cy: 0.02, w: 0.3, h: 0.2, angle: 10 }, W, H);
    expect(isInside(crop, W, H)).toBe(true);
    expect(crop.w).toBeCloseTo(0.3, 5);
  });
  it('leaves a valid crop alone', () => {
    const crop = { cx: 0.5, cy: 0.5, w: 0.4, h: 0.3, angle: 3 };
    expect(fitCrop(crop, W, H)).toEqual(crop);
  });
  it('works for every turn of the photo', () => {
    for (const angle of [-180, -135, -90, -46, -1, 0, 44, 90, 135]) {
      expect(isInside(fitCrop({ cx: 0.5, cy: 0.5, w: 1, h: 1, angle }, W, H), W, H)).toBe(true);
    }
  });
});

describe('withAspect', () => {
  it('gives the largest frame of that shape', () => {
    const crop = withAspect(fullCrop(W, H), 1, W, H);
    expect(frameSize(crop, W, H)).toEqual({ width: H, height: H });
    const wide = withAspect(fullCrop(W, H), 16 / 9, W, H);
    expect(frameSize(wide, W, H).width / frameSize(wide, W, H).height).toBeCloseTo(16 / 9, 5);
    expect(isInside(wide, W, H)).toBe(true);
  });
  it('fits tall shapes at an angle', () => {
    const crop = withAspect({ ...fullCrop(W, H), angle: 7 }, 9 / 16, W, H);
    expect(isInside(crop, W, H)).toBe(true);
    const size = frameSize(crop, W, H);
    expect(size.width / size.height).toBeCloseTo(9 / 16, 5);
  });
});

describe('extents and editFrame', () => {
  it('match for a turned photo', () => {
    const frame = editFrame(10, W, H);
    const { ex, ey } = extents({ ...frame, angle: 0 }, W, H);
    expect(ex * 2).toBeCloseTo(W * Math.cos(Math.PI / 18) + H * Math.sin(Math.PI / 18), 3);
    expect(ey * 2).toBeCloseTo(W * Math.sin(Math.PI / 18) + H * Math.cos(Math.PI / 18), 3);
  });
});

describe('frameToSource', () => {
  it('is the identity without a crop', () => {
    expect(frameToSource(null, W, H, W, H, 0.25, 0.75)).toEqual({ x: 0.25, y: 0.75 });
  });
  it('maps the middle of the frame to the crop center', () => {
    const crop = { cx: 0.3, cy: 0.6, w: 0.4, h: 0.2, angle: 12 };
    const p = frameToSource(crop, W, H, 2400, 1200, 0.5, 0.5);
    expect(p.x).toBeCloseTo(0.3);
    expect(p.y).toBeCloseTo(0.6);
  });
  it('turns the photo clockwise for a positive angle', () => {
    // At 90° the right edge of the frame shows what was at the top of the photo... checked via the frame's right-middle point.
    const crop = fullCrop(W, H, 90);
    const right = frameToSource(crop, W, H, H, W, 1, 0.5);
    expect(right.x).toBeCloseTo(0.5);
    expect(right.y).toBeCloseTo(0); // clockwise turn: the top of the photo ends up on the right
  });
  it('maps the frame corners inside the photo for a fitted crop', () => {
    const crop = fitCrop({ ...fullCrop(W, H), angle: 6 }, W, H);
    const size = frameSize(crop, W, H);
    for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const p = frameToSource(crop, W, H, size.width, size.height, fx, fy);
      expect(p.x).toBeGreaterThanOrEqual(-1e-6);
      expect(p.x).toBeLessThanOrEqual(1 + 1e-6);
      expect(p.y).toBeGreaterThanOrEqual(-1e-6);
      expect(p.y).toBeLessThanOrEqual(1 + 1e-6);
    }
  });
});

describe('sanitizeCrop', () => {
  it('rejects anything that is not a crop', () => {
    expect(sanitizeCrop(null)).toBeNull();
    expect(sanitizeCrop({ cx: 0.5 })).toBeNull();
    expect(sanitizeCrop({ cx: 'a', cy: 0, w: 1, h: 1, angle: 0 })).toBeNull();
  });
  it('clamps values', () => {
    expect(sanitizeCrop({ cx: 2, cy: -1, w: 5, h: 0, angle: 370 })).toEqual({ cx: 1, cy: 0, w: 1, h: 0.01, angle: 10 });
  });
});

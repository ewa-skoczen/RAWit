import { describe, expect, it } from 'vitest';
import { editFrame, fitCrop, fullCrop } from '../state/crop';
import { View } from './view';

/** The vertex shader's math, written out in TypeScript. */
function shaderUv(view: View, fx: number, fy: number): { x: number; y: number } {
  const u = view.cropUniforms();
  const px = (fx - 0.5) * view.imageWidth;
  const py = (fy - 0.5) * view.imageHeight;
  const rotX = u.cos;
  const rotY = u.sin;
  return { x: u.cx + (rotX * px - rotY * py) / u.srcW, y: u.cy + (rotY * px + rotX * py) / u.srcH };
}

function viewWith(frame: ReturnType<typeof fullCrop> | null): View {
  const view = new View();
  (globalThis as { window?: unknown }).window ??= { devicePixelRatio: 1 };
  view.resize(1000, 800);
  view.setImage(6000, 4000);
  view.setFrame(frame);
  return view;
}

describe('View with a crop', () => {
  it('uses the size of the frame as the image size', () => {
    const view = viewWith({ cx: 0.5, cy: 0.5, w: 0.5, h: 0.25, angle: 0 });
    expect(view.imageWidth).toBe(3000);
    expect(view.imageHeight).toBe(1500);
    expect(view.sourceWidth).toBe(6000);
  });

  it('starts every photo without a crop', () => {
    const view = viewWith({ cx: 0.5, cy: 0.5, w: 0.5, h: 0.25, angle: 0 });
    view.setImage(100, 50);
    expect(view.frame).toBeNull();
    expect(view.imageWidth).toBe(100);
  });

  it('agrees with the shader for any angle', () => {
    for (const angle of [0, 3, -7.5, 45, 90, -90, 135, 180]) {
      const crop = fitCrop({ cx: 0.45, cy: 0.55, w: 0.6, h: 0.3, angle }, 6000, 4000);
      const view = viewWith(crop);
      // Place the camera so frame fraction (fx, fy) is at the preview point we ask about.
      view.zoom = 1; view.cx = view.imageWidth / 2; view.cy = view.imageHeight / 2;
      view.width = view.imageWidth; view.height = view.imageHeight;
      for (const [fx, fy] of [[0, 0], [1, 0], [0.3, 0.8], [0.5, 0.5], [1, 1]]) {
        const a = view.toNormalized(fx * view.imageWidth, fy * view.imageHeight);
        const b = shaderUv(view, fx, fy);
        expect(a.x).toBeCloseTo(b.x, 6);
        expect(a.y).toBeCloseTo(b.y, 6);
      }
    }
  });

  it('shows the whole turned photo in the editing frame', () => {
    const view = viewWith(editFrame(10, 6000, 4000));
    view.zoom = 1; view.cx = view.imageWidth / 2; view.cy = view.imageHeight / 2;
    view.width = view.imageWidth; view.height = view.imageHeight;
    const middle = view.toNormalized(view.imageWidth / 2, view.imageHeight / 2);
    expect(middle.x).toBeCloseTo(0.5, 6);
    expect(middle.y).toBeCloseTo(0.5, 6);
  });

  it('converts between the frame and the screen both ways', () => {
    const view = viewWith(null);
    const p = view.frameToScreen(1234, 567);
    const q = view.screenToFrame(p.x, p.y);
    expect(q.x).toBeCloseTo(1234, 6);
    expect(q.y).toBeCloseTo(567, 6);
  });
});

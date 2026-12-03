import { clamp } from '../lib/math';

/**
 * A crop with a straighten angle, stored as plain data.
 *
 * The output frame is a rectangle that is rotated around its center and laid over the photo.
 * Everything is normalized so a crop does not depend on the resolution of the preview:
 *  - cx, cy: center of the frame, 0 to 1 across the photo
 *  - w, h: size of the frame in units of the photo's long edge (so 1 is as wide as the long edge)
 *  - angle: how far the photo is turned clockwise, in degrees. Fine straightening is within ±45°,
 *    turns of 90° are added on top (so the range is -180 to 180).
 * "No crop" is stored as null, because the size of a full frame depends on the photo.
 */
export interface Crop {
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number;
}

const RAD = Math.PI / 180;
const MIN_SIZE = 0.01;

export const longEdge = (width: number, height: number): number => Math.max(width, height);

/** Rotates a point clockwise on screen (the y axis points down). */
export function rotate(x: number, y: number, degrees: number): { x: number; y: number } {
  const c = Math.cos(degrees * RAD);
  const s = Math.sin(degrees * RAD);
  return { x: x * c - y * s, y: x * s + y * c };
}

/** Wraps an angle into the range -180 to 180. */
export function normalizeAngle(degrees: number): number {
  let a = degrees % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}

/** The part of the angle that is not a multiple of 90°, from -45 to 45. */
export const fineAngle = (angle: number): number => angle - Math.round(angle / 90) * 90;

/** How many 90° turns the angle contains (0 to 3, clockwise). */
export const quarterTurns = (angle: number): number => ((Math.round(angle / 90) % 4) + 4) % 4;

/** The whole photo, turned by `angle`. */
export function fullCrop(width: number, height: number, angle = 0): Crop {
  const long = longEdge(width, height);
  const odd = quarterTurns(angle) % 2 === 1;
  return { cx: 0.5, cy: 0.5, w: (odd ? height : width) / long, h: (odd ? width : height) / long, angle: normalizeAngle(angle) };
}

/** Size of the output frame in photo pixels. A missing crop is the whole photo. */
export function frameSize(crop: Crop | null, width: number, height: number): { width: number; height: number } {
  if (!crop) return { width, height };
  const long = longEdge(width, height);
  return { width: crop.w * long, height: crop.h * long };
}

/** Half the width and height of the area of the photo that the frame covers, in photo pixels. */
export function extents(crop: Crop, width: number, height: number): { ex: number; ey: number } {
  const { width: fw, height: fh } = frameSize(crop, width, height);
  const c = Math.abs(Math.cos(crop.angle * RAD));
  const s = Math.abs(Math.sin(crop.angle * RAD));
  return { ex: (fw / 2) * c + (fh / 2) * s, ey: (fw / 2) * s + (fh / 2) * c };
}

/** True when all four corners of the frame are inside the photo. */
export function isInside(crop: Crop, width: number, height: number, tolerance = 0.01): boolean {
  const { ex, ey } = extents(crop, width, height);
  const x = crop.cx * width;
  const y = crop.cy * height;
  return x - ex >= -tolerance && x + ex <= width + tolerance && y - ey >= -tolerance && y + ey <= height + tolerance;
}

/**
 * Makes a crop fit inside the photo: it keeps its shape, shrinks around its center if it is too
 * large for the angle, and is then moved back inside.
 */
export function fitCrop(crop: Crop, width: number, height: number): Crop {
  const { ex, ey } = extents(crop, width, height);
  const scale = Math.min(1, ex > 0 ? width / 2 / ex : 1, ey > 0 ? height / 2 / ey : 1);
  const w = Math.max(MIN_SIZE, crop.w * scale);
  const h = Math.max(MIN_SIZE, crop.h * scale);
  const next: Crop = { ...crop, w, h };
  const e = extents(next, width, height);
  const hx = Math.min(0.5, e.ex / width);
  const hy = Math.min(0.5, e.ey / height);
  return { ...next, cx: clamp(crop.cx, hx, 1 - hx), cy: clamp(crop.cy, hy, 1 - hy), angle: normalizeAngle(crop.angle) };
}

/** The largest frame with this width-to-height ratio that fits at the crop's angle, near its center. */
export function withAspect(crop: Crop, ratio: number, width: number, height: number): Crop {
  const long = longEdge(width, height);
  let fw = long;
  let fh = long / ratio;
  if (fh > long) { fh = long; fw = long * ratio; }
  return fitCrop({ ...crop, w: fw / long, h: fh / long }, width, height);
}

/** Replaces the fine part of the angle and keeps the 90° turns. */
export function withFineAngle(crop: Crop, fine: number): Crop {
  return { ...crop, angle: normalizeAngle(Math.round(crop.angle / 90) * 90 + clamp(fine, -45, 45)) };
}

/** Turns the crop by 90° together with the photo. The same part of the photo stays framed. */
export function quarterTurn(crop: Crop, direction: 1 | -1): Crop {
  return { ...crop, w: crop.h, h: crop.w, angle: normalizeAngle(crop.angle + 90 * direction) };
}

/** True when the crop does nothing: the whole photo, not turned. */
export function isFullFrame(crop: Crop, width: number, height: number): boolean {
  if (Math.abs(normalizeAngle(crop.angle)) > 1e-6) return false;
  const { width: fw, height: fh } = frameSize(crop, width, height);
  return Math.abs(fw - width) < 0.5 && Math.abs(fh - height) < 0.5;
}

/**
 * The frame that shows the whole photo turned by `angle`, used while the crop is edited.
 * It is the bounding box of the turned photo, centered on it.
 */
export function editFrame(angle: number, width: number, height: number): Crop {
  const long = longEdge(width, height);
  const c = Math.abs(Math.cos(angle * RAD));
  const s = Math.abs(Math.sin(angle * RAD));
  return { cx: 0.5, cy: 0.5, w: (width * c + height * s) / long, h: (width * s + height * c) / long, angle };
}

/**
 * Maps a point of the output frame (0 to 1 across each axis) to the photo (0 to 1 across each axis).
 * `frameWidth` and `frameHeight` are the pixel size of the frame. This is the same math as the vertex shader.
 */
export function frameToSource(
  crop: Crop | null, width: number, height: number, frameWidth: number, frameHeight: number, fx: number, fy: number,
): { x: number; y: number } {
  if (!crop) return { x: fx, y: fy };
  const px = (fx - 0.5) * frameWidth;
  const py = (fy - 0.5) * frameHeight;
  const c = Math.cos(crop.angle * RAD);
  const s = Math.sin(crop.angle * RAD);
  return { x: crop.cx + (c * px + s * py) / width, y: crop.cy + (-s * px + c * py) / height };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A valid crop from anything, or null. Whether it fits a particular photo is decided later by `fitCrop`. */
export function sanitizeCrop(input: unknown): Crop | null {
  if (!isRecord(input)) return null;
  const { cx, cy, w, h, angle } = input;
  if (!finite(cx) || !finite(cy) || !finite(w) || !finite(h) || !finite(angle)) return null;
  return {
    cx: clamp(cx, 0, 1),
    cy: clamp(cy, 0, 1),
    w: clamp(w, MIN_SIZE, 1),
    h: clamp(h, MIN_SIZE, 1),
    angle: normalizeAngle(angle),
  };
}

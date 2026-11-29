import { findValue, isPixelArray, isRecord } from './normalize';

/** Raw sensor data and everything RAWit's own pipeline needs to turn it into a picture. */
export interface RawMosaic {
  data: Uint16Array;
  /** The full raw frame, including masked borders. */
  rawWidth: number;
  rawHeight: number;
  /** The active (visible) area and where it starts inside the frame. */
  width: number;
  height: number;
  left: number;
  top: number;
  black: number;
  white: number;
  /** Color at (0,0) (1,0) (0,1) (1,1) of the active area: 0 = R, 1 = G, 2 = B. */
  cfa: [number, number, number, number];
  /** As-shot white balance multipliers with green = 1. */
  whiteBalance: [number, number, number];
  /** 3×3, row-major: white-balanced camera RGB to linear sRGB. */
  matrix: number[];
  /** Orientation as LibRaw reports it: 0 none, 3 = 180°, 5 = 90° counter-clockwise, 6 = 90° clockwise. */
  flip: number;
}

/** Thrown when a file cannot go through RAWit's own pipeline. The caller falls back to LibRaw. */
export class MosaicUnsupported extends Error {}

type Matrix3 = number[]; // row-major, 9 numbers

// Linear sRGB (D65) to XYZ.
const XYZ_FROM_SRGB: Matrix3 = [0.412453, 0.35758, 0.180423, 0.212671, 0.71516, 0.072169, 0.019334, 0.119193, 0.950227];

const asNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/**
 * The color filter pattern from LibRaw's `filters` code, or null when it is not a plain RGGB-style
 * Bayer pattern (X-Trans, Foveon, four-color sensors). Green photosites that LibRaw numbers 3 count as green.
 */
export function cfaFromFilters(filters: number | undefined, cdesc = 'RGBG'): [number, number, number, number] | null {
  if (filters === undefined || !Number.isInteger(filters) || filters <= 1000 || !cdesc.startsWith('RGB')) return null;
  const at = (row: number, col: number): number => {
    const code = (filters >>> ((((row << 1) & 14) + (col & 1)) << 1)) & 3;
    return code === 3 ? 1 : code;
  };
  const pattern: [number, number, number, number] = [at(0, 0), at(0, 1), at(1, 0), at(1, 1)];
  const counts = [0, 0, 0];
  for (const color of pattern) counts[color]++;
  return counts[0] === 1 && counts[1] === 2 && counts[2] === 1 ? pattern : null;
}

export function invert3(m: Matrix3): Matrix3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
}

/**
 * Camera RGB to linear sRGB, built from the camera's XYZ-to-camera matrix the way dcraw does it:
 * combine it with sRGB, scale each row so that camera white maps to sRGB white, then invert.
 */
export function matrixFromCamXyz(camXyz: number[][]): Matrix3 | null {
  const camRgb: Matrix3 = [];
  for (let i = 0; i < 3; i++) {
    const row = [0, 1, 2].map((j) => camXyz[i][0] * XYZ_FROM_SRGB[j] + camXyz[i][1] * XYZ_FROM_SRGB[3 + j] + camXyz[i][2] * XYZ_FROM_SRGB[6 + j]);
    const sum = row[0] + row[1] + row[2];
    if (!Number.isFinite(sum) || Math.abs(sum) < 1e-9) return null;
    camRgb.push(...row.map((value) => value / sum));
  }
  return invert3(camRgb);
}

/** The first three numbers of the first three rows, or null when the value is not shaped like that. */
function toRows3(value: unknown): number[][] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const rows: number[][] = [];
  for (let i = 0; i < 3; i++) {
    const row: unknown = value[i];
    if (!Array.isArray(row) || row.length < 3) return null;
    const numbers = row.slice(0, 3).map(Number);
    if (!numbers.every(Number.isFinite)) return null;
    rows.push(numbers);
  }
  return rows;
}

/**
 * Prefers LibRaw's own `rgb_cam`. Its rows add up to 1 by construction, which is also how a bogus
 * (for example all-zero) matrix is recognized. Otherwise the matrix is built from `cam_xyz`.
 */
export function cameraMatrix(meta: unknown): Matrix3 | null {
  const rgbCam = toRows3(findValue(meta, ['rgb_cam']));
  if (rgbCam && rgbCam.every((row) => Math.abs(row[0] + row[1] + row[2] - 1) < 0.05)) return rgbCam.flat();
  const camXyz = toRows3(findValue(meta, ['cam_xyz']));
  if (camXyz && camXyz.every((row) => row.some((value) => value !== 0))) return matrixFromCamXyz(camXyz);
  return null;
}

/** The white balance the camera recorded (`cam_mul`), normalized to green = 1. */
export function asShotMultipliers(meta: unknown): [number, number, number] | null {
  for (const key of ['cam_mul', 'pre_mul']) {
    const value = findValue(meta, [key]);
    if (!Array.isArray(value) || value.length < 3) continue;
    const [r, g, b] = value.slice(0, 3).map(Number);
    if ([r, g, b].every((x) => Number.isFinite(x) && x > 0)) return [r / g, 1, b / g];
  }
  return null;
}

/** Checks that a file can use RAWit's pipeline and gathers its parameters. Throws MosaicUnsupported if not. */
export function buildMosaic(response: unknown, meta: unknown): RawMosaic {
  const record: Record<string, unknown> = isRecord(response) && !isPixelArray(response) ? response : {};
  const number = (...keys: string[]): number | undefined => {
    for (const source of [record, meta]) {
      const value = asNumber(findValue(source, keys));
      if (value !== undefined) return value;
    }
    return undefined;
  };

  const raw = isPixelArray(response) ? response : record.data;
  if (!isPixelArray(raw)) throw new MosaicUnsupported('the decoder returned no raw sensor data');
  let data: Uint16Array;
  if (raw instanceof Uint16Array) {
    data = raw;
  } else if (raw.byteLength % 2 === 0) {
    data = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2); // 16-bit values delivered as bytes
  } else {
    throw new MosaicUnsupported('the raw sensor data is not 16-bit');
  }

  const width = number('width', 'iwidth');
  const height = number('height', 'iheight');
  let rawWidth = number('raw_width') ?? width;
  let rawHeight = number('raw_height') ?? height;
  let left = number('left_margin') ?? 0;
  let top = number('top_margin') ?? 0;
  if (!width || !height || !rawWidth || !rawHeight) throw new MosaicUnsupported('the image sizes are missing');
  if (data.length !== rawWidth * rawHeight && data.length === width * height) {
    rawWidth = width; rawHeight = height; left = 0; top = 0; // the decoder already cropped the frame
  } else if (data.length !== rawWidth * rawHeight) {
    throw new MosaicUnsupported(`the raw buffer holds ${data.length} values, expected ${rawWidth}×${rawHeight}`);
  }
  if (left + width > rawWidth || top + height > rawHeight) throw new MosaicUnsupported('the active area does not fit in the frame');

  const black = number('black') ?? 0;
  const white = number('maximum') ?? (1 << (number('raw_bps') ?? 16)) - 1;
  if (white <= black) throw new MosaicUnsupported('the black and white levels are not usable');

  const cdesc = findValue(meta, ['cdesc']);
  const cfa = cfaFromFilters(number('filters'), typeof cdesc === 'string' ? cdesc : 'RGBG');
  if (!cfa) throw new MosaicUnsupported('only Bayer sensors are handled by the own pipeline');
  const whiteBalance = asShotMultipliers(meta);
  if (!whiteBalance) throw new MosaicUnsupported('there is no white balance data');
  const matrix = cameraMatrix(meta);
  if (!matrix) throw new MosaicUnsupported('there is no camera color matrix');

  return { data, rawWidth, rawHeight, width, height, left, top, black, white, cfa, whiteBalance, matrix, flip: number('flip') ?? 0 };
}

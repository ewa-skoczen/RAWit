import { describe, expect, it } from 'vitest';
import { asShotMultipliers, buildMosaic, cameraMatrix, cfaFromFilters, invert3, matrixFromCamXyz, MosaicUnsupported } from './mosaic';

describe('cfaFromFilters', () => {
  it('decodes the common Bayer patterns', () => {
    expect(cfaFromFilters(3031741620)).toEqual([0, 1, 1, 2]); // Sony A6700 (RGGB)
    expect(cfaFromFilters(2492765332)).toEqual([0, 1, 1, 2]); // 0x94949494, RGGB
    expect(cfaFromFilters(1633771873)).toEqual([1, 0, 2, 1]); // 0x61616161, GRBG
    expect(cfaFromFilters(370546198)).toEqual([2, 1, 1, 0]);  // 0x16161616, BGGR
  });

  it('rejects sensors that are not plain Bayer', () => {
    expect(cfaFromFilters(9)).toBeNull();       // X-Trans
    expect(cfaFromFilters(0)).toBeNull();
    expect(cfaFromFilters(undefined)).toBeNull();
    expect(cfaFromFilters(3031741620, 'GMCY')).toBeNull();
  });
});

describe('color matrices', () => {
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  it('inverts a 3×3 matrix', () => {
    const m = [2, 0, 0, 0, 4, 0, 0, 0, 5];
    expect(invert3(m)).toEqual([0.5, 0, 0, 0, 0.25, 0, 0, 0, 0.2]);
    expect(invert3([1, 2, 3, 2, 4, 6, 1, 1, 1])).toBeNull();
  });

  it('builds the identity when the camera sees sRGB exactly', () => {
    const srgbToXyz = [0.412453, 0.35758, 0.180423, 0.212671, 0.71516, 0.072169, 0.019334, 0.119193, 0.950227];
    const xyzToSrgb = invert3(srgbToXyz) as number[];
    const camXyz = [xyzToSrgb.slice(0, 3), xyzToSrgb.slice(3, 6), xyzToSrgb.slice(6, 9)];
    const matrix = matrixFromCamXyz(camXyz) as number[];
    matrix.forEach((value, index) => expect(value).toBeCloseTo(identity[index], 6));
  });

  it('prefers rgb_cam when its rows add up to one', () => {
    expect(cameraMatrix({ color_data: { rgb_cam: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] } })).toEqual(identity);
  });

  it('ignores a bogus rgb_cam and falls back to cam_xyz, or to nothing', () => {
    const zeros = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    expect(cameraMatrix({ rgb_cam: zeros })).toBeNull();
    const camXyz = [[0.8, 0.1, 0.1], [0.1, 0.9, 0], [0, 0.2, 0.8]];
    expect(cameraMatrix({ rgb_cam: zeros, cam_xyz: camXyz })).not.toBeNull();
  });
});

describe('asShotMultipliers', () => {
  it('normalizes cam_mul to green = 1', () => {
    const [r, g, b] = asShotMultipliers({ color_data: { cam_mul: [2669, 1024, 1660, 1024] } }) as number[];
    expect(r).toBeCloseTo(2.606, 3);
    expect(g).toBe(1);
    expect(b).toBeCloseTo(1.621, 3);
  });

  it('returns null without usable data', () => {
    expect(asShotMultipliers({ cam_mul: [0, 0, 0, 0], pre_mul: [0, 0, 0, 0] })).toBeNull();
    expect(asShotMultipliers({})).toBeNull();
  });
});

describe('buildMosaic', () => {
  const meta = {
    width: 4, height: 2, raw_width: 6, raw_height: 4, left_margin: 1, top_margin: 1, flip: 0,
    filters: 3031741620, cdesc: 'RGBG',
    color_data: { black: 512, maximum: 16383, cam_mul: [2669, 1024, 1660, 1024], rgb_cam: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] },
  };

  it('collects everything the own pipeline needs', () => {
    const mosaic = buildMosaic({ raw_width: 6, raw_height: 4, data: new Uint16Array(24) }, meta);
    expect(mosaic).toMatchObject({
      rawWidth: 6, rawHeight: 4, width: 4, height: 2, left: 1, top: 1, black: 512, white: 16383, cfa: [0, 1, 1, 2], flip: 0,
    });
    expect(mosaic.matrix).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(mosaic.whiteBalance[1]).toBe(1);
  });

  it('accepts data that the decoder already cropped to the active area', () => {
    const mosaic = buildMosaic({ data: new Uint16Array(8) }, meta);
    expect(mosaic).toMatchObject({ rawWidth: 4, rawHeight: 2, left: 0, top: 0 });
  });

  it('reads 16-bit values delivered as bytes', () => {
    expect(buildMosaic({ data: new Uint8Array(48) }, meta).data).toBeInstanceOf(Uint16Array);
  });

  it('throws MosaicUnsupported with a reason', () => {
    expect(() => buildMosaic({}, meta)).toThrow(MosaicUnsupported);
    expect(() => buildMosaic({ data: new Uint16Array(7) }, meta)).toThrow(/expected 6×4/);
    expect(() => buildMosaic({ data: new Uint16Array(24) }, { ...meta, filters: 9 })).toThrow(/Bayer/);
  });
});

import { describe, expect, it } from 'vitest';
import { extractInfo, formatShutter, normalizeImage } from './normalize';

describe('normalizeImage', () => {
  it('reads 8-bit RGB with the size from the response', () => {
    const image = normalizeImage({ data: new Uint8Array(2 * 2 * 3), width: 2, height: 2 }, {});
    expect(image).toMatchObject({ width: 2, height: 2, channels: 3, maxValue: 255 });
  });

  it('reads 16-bit samples', () => {
    const image = normalizeImage({ data: new Uint16Array(12), width: 2, height: 2, bits: 16 }, {});
    expect(image).toMatchObject({ channels: 3, maxValue: 65535 });
  });

  it('reinterprets bytes as 16-bit samples when the data is 16-bit', () => {
    const image = normalizeImage({ data: new Uint8Array(24), width: 2, height: 2, bits: 16 }, {});
    expect(image.data).toBeInstanceOf(Uint16Array);
    expect(image.data.length).toBe(12);
  });

  it('falls back to the size in the metadata', () => {
    const image = normalizeImage({ data: new Uint8Array(12) }, { width: 2, height: 2 });
    expect(image.width).toBe(2);
  });

  it('fails clearly when data or size is missing', () => {
    expect(() => normalizeImage({}, {})).toThrow(/no pixel data/);
    expect(() => normalizeImage({ data: new Uint8Array(12) }, {})).toThrow(/image size/);
    expect(() => normalizeImage({ data: new Uint8Array(10), width: 2, height: 2 }, {})).toThrow(/pixel count/);
  });
});

describe('extractInfo', () => {
  it('formats the shooting details', () => {
    expect(extractInfo({
      camera_make: 'Canon', camera_model: 'Canon EOS R5', iso_speed: 100, shutter: 0.004, aperture: 2.8, focal_len: 35,
    })).toEqual({ camera: 'Canon EOS R5', iso: 'ISO 100', shutter: '1/250 s', aperture: 'f/2.8', focalLength: '35 mm' });
  });

  it('searches nested objects and joins make and model', () => {
    expect(extractInfo({ idata: { make: 'Nikon', model: 'D850' }, other: { iso_speed: 64 } }))
      .toEqual({ camera: 'Nikon D850', iso: 'ISO 64' });
  });

  it('reads the metadata of a real Sony A6700 file', () => {
    expect(extractInfo({
      camera_make: 'Sony', camera_model: 'ILCE-6700', iso_speed: 1250, aperture: 5.599999904632568,
      focal_len: 121, shutter: 0.00039999998989515007, lens: { Lens: 'E 70-350mm F4.5-6.3 G OSS', MinFocal: 70 },
    })).toEqual({
      camera: 'Sony ILCE-6700', lens: 'E 70-350mm F4.5-6.3 G OSS', iso: 'ISO 1250',
      shutter: '1/2500 s', aperture: 'f/5.6', focalLength: '121 mm',
    });
  });

  it('returns an empty object when nothing is known', () => {
    expect(extractInfo({})).toEqual({});
    expect(extractInfo(null)).toEqual({});
  });
});

describe('formatShutter', () => {
  it('formats fast and slow shutter speeds', () => {
    expect(formatShutter(0.002)).toBe('1/500 s');
    expect(formatShutter(2)).toBe('2 s');
    expect(formatShutter(undefined)).toBeUndefined();
  });
});

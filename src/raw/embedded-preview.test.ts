import { describe, expect, it } from 'vitest';
import { findJpegStarts } from './embedded-preview';

describe('findJpegStarts', () => {
  it('finds JPEG start markers', () => {
    const bytes = new Uint8Array([1, 2, 0xff, 0xd8, 0xff, 0xe0, 9, 0xff, 0xd8, 0xff, 0xdb]);
    expect(findJpegStarts(bytes)).toEqual([2, 7]);
  });

  it('ignores FF D8 that is not followed by FF', () => {
    expect(findJpegStarts(new Uint8Array([0xff, 0xd8, 0x00, 0x00]))).toEqual([]);
  });

  it('respects the limit', () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0, 0xff, 0xd8, 0xff, 0, 0xff, 0xd8, 0xff, 0]);
    expect(findJpegStarts(bytes, 2)).toEqual([0, 4]);
  });
});

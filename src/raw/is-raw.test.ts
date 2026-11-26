import { describe, expect, it } from 'vitest';
import { isRawFile } from './is-raw';

describe('isRawFile', () => {
  it('recognizes RAW extensions in any case', () => {
    expect(isRawFile('IMG_0001.CR2')).toBe(true);
    expect(isRawFile('DSC_1.nef')).toBe(true);
    expect(isRawFile('archive.tar.dng')).toBe(true);
  });

  it('rejects other files', () => {
    expect(isRawFile('photo.jpg')).toBe(false);
    expect(isRawFile('noextension')).toBe(false);
    expect(isRawFile('.hidden')).toBe(false);
  });
});

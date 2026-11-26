import { describe, expect, it } from 'vitest';
import { exportSize } from './export-size';

describe('exportSize', () => {
  it('keeps the original size when the long edge is large enough', () => {
    expect(exportSize(6000, 4000, 6000)).toEqual({ width: 6000, height: 4000 });
    expect(exportSize(6000, 4000, 9000)).toEqual({ width: 6000, height: 4000 });
  });

  it('scales landscape and portrait images by the long edge', () => {
    expect(exportSize(6000, 4000, 3000)).toEqual({ width: 3000, height: 2000 });
    expect(exportSize(4000, 6000, 3000)).toEqual({ width: 2000, height: 3000 });
  });

  it('rounds to whole pixels and never goes below one pixel', () => {
    expect(exportSize(100, 1, 10)).toEqual({ width: 10, height: 1 });
  });
});

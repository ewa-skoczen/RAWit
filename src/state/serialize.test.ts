import { describe, expect, it } from 'vitest';
import { defaultParams } from './edit-params';
import { parseEdit, sanitizeParams, serializeEdit } from './serialize';

describe('edit serialization', () => {
  it('round-trips params', () => {
    const params = { ...defaultParams(), exposure: 1.5, contrast: -20 };
    expect(parseEdit(serializeEdit(params))).toEqual(params);
  });

  it('clamps out-of-range values', () => {
    expect(sanitizeParams({ exposure: 99, contrast: -500 })).toMatchObject({ exposure: 5, contrast: -100 });
  });

  it('fills missing keys with defaults', () => {
    expect(sanitizeParams({ exposure: 1 })).toEqual({ ...defaultParams(), exposure: 1 });
  });

  it('ignores values that are not finite numbers', () => {
    expect(sanitizeParams({ exposure: 'bright', contrast: Number.NaN })).toEqual(defaultParams());
  });

  it('rejects files that are not RAWit edits', () => {
    expect(parseEdit('not json')).toBeNull();
    expect(parseEdit('{"a":1}')).toBeNull();
  });
});

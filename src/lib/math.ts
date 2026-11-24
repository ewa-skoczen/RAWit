export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Formats a number with an explicit plus sign for positive values. */
export const signed = (value: number, digits = 0): string =>
  (value > 0 ? '+' : '') + value.toFixed(digits);

import { LUT_SIZE, buildLut, isDefaultCurve } from '../state/curve';
import type { ParamKey } from '../state/edit-params';
import { HSL_BANDS, isDefaultHsl } from '../state/hsl';
import type { Mask } from '../state/masks';
import { MAX_MASKS } from '../state/masks';

/** The order in which parameters are packed for the shader. The shader indexes by this order. */
export const PARAM_ORDER: readonly ParamKey[] = [
  'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temperature', 'tint', 'saturation', 'vignette',
];

/** What the develop shader needs to apply the masks. */
export interface LocalAdjustments {
  /** Opacity of each mask, 0 to 1. */
  amount: Float32Array;
  /** 1 where a mask is inverted. */
  invert: Float32Array;
  /** Parameter offsets, MAX_MASKS × PARAM_ORDER.length, in the shader's units. */
  deltas: Float32Array;
  /** Mask shown as a red overlay, or -1. */
  overlay: number;
  /** Lookup table of each mask's tone curve (LUT_SIZE RGBA8 texels per mask), and 1 where the curve does something. */
  curves: Uint8Array;
  curveOn: Float32Array;
  /** Each mask's HSL changes, HSL_BANDS.length RGBA texels per mask (hue, saturation, luminance, unused), and 1 where it does something. */
  hsl: Float32Array;
  hslOn: Float32Array;
}

export const emptyLocalAdjustments = (): LocalAdjustments => ({
  amount: new Float32Array(MAX_MASKS),
  invert: new Float32Array(MAX_MASKS),
  deltas: new Float32Array(MAX_MASKS * PARAM_ORDER.length),
  overlay: -1,
  curves: new Uint8Array(MAX_MASKS * LUT_SIZE * 4),
  curveOn: new Float32Array(MAX_MASKS),
  hsl: new Float32Array(MAX_MASKS * HSL_BANDS.length * 4),
  hslOn: new Float32Array(MAX_MASKS),
});

/** Exposure is in stops, everything else is a percentage, which the shader wants as a fraction. */
export const shaderUnits = (key: ParamKey, value: number): number => (key === 'exposure' ? value : value / 100);

export function buildLocalAdjustments(masks: readonly Mask[], overlay: number): LocalAdjustments {
  const local = emptyLocalAdjustments();
  local.overlay = overlay;
  masks.slice(0, MAX_MASKS).forEach((mask, index) => {
    local.amount[index] = mask.amount / 100;
    local.invert[index] = mask.invert ? 1 : 0;
    PARAM_ORDER.forEach((key, k) => { local.deltas[index * PARAM_ORDER.length + k] = shaderUnits(key, mask.delta[key]); });
    if (!isDefaultCurve(mask.curve)) {
      local.curveOn[index] = 1;
      local.curves.set(buildLut(mask.curve), index * LUT_SIZE * 4);
    }
    if (!isDefaultHsl(mask.hsl)) {
      local.hslOn[index] = 1;
      mask.hsl.forEach((band, i) => {
        const at = (index * HSL_BANDS.length + i) * 4;
        local.hsl[at] = band.hue / 100; local.hsl[at + 1] = band.sat / 100; local.hsl[at + 2] = band.lum / 100;
      });
    }
  });
  return local;
}

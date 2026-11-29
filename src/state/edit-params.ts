export type ParamKey =
  | 'exposure' | 'contrast' | 'highlights' | 'shadows' | 'whites' | 'blacks'
  | 'temperature' | 'tint' | 'saturation' | 'vignette';

/** A complete set of edits. Plain serializable data: the original image is never modified. */
export type EditParams = Record<ParamKey, number>;

export interface SliderDef {
  key: ParamKey;
  label: string;
  group: string;
  min: number;
  max: number;
  step: number;
  def: number;
  /** Decimal places shown in the value field. */
  decimals: number;
}

const percent = (key: ParamKey, label: string, group: string): SliderDef =>
  ({ key, label, group, min: -100, max: 100, step: 1, def: 0, decimals: 0 });

/** Single source of truth: the UI, defaults, ranges and shader uniforms all derive from this list. */
export const SLIDERS: readonly SliderDef[] = [
  { key: 'exposure', label: 'Exposure', group: 'Basic', min: -5, max: 5, step: 0.01, def: 0, decimals: 2 },
  percent('contrast', 'Contrast', 'Basic'),
  percent('highlights', 'Highlights', 'Basic'),
  percent('shadows', 'Shadows', 'Basic'),
  percent('whites', 'Whites', 'Basic'),
  percent('blacks', 'Blacks', 'Basic'),
  percent('temperature', 'Temperature', 'Color'),
  percent('tint', 'Tint', 'Color'),
  percent('saturation', 'Saturation', 'Color'),
  percent('vignette', 'Vignette', 'Effects'),
];

export function defaultParams(): EditParams {
  const params = {} as EditParams;
  for (const slider of SLIDERS) params[slider.key] = slider.def;
  return params;
}

export type ParamKey = 'exposure' | 'contrast' | 'temperature' | 'saturation' | 'vignette';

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

/** Single source of truth: the UI, defaults, ranges and shader uniforms all derive from this list. */
export const SLIDERS: readonly SliderDef[] = [
  { key: 'exposure',    label: 'Exposure',    group: 'Basic',   min: -5,   max: 5,   step: 0.01, def: 0, decimals: 2 },
  { key: 'contrast',    label: 'Contrast',    group: 'Basic',   min: -100, max: 100, step: 1,    def: 0, decimals: 0 },
  { key: 'temperature', label: 'Temperature', group: 'Color',   min: -100, max: 100, step: 1,    def: 0, decimals: 0 },
  { key: 'saturation',  label: 'Saturation',  group: 'Color',   min: -100, max: 100, step: 1,    def: 0, decimals: 0 },
  { key: 'vignette',    label: 'Vignette',    group: 'Effects', min: -100, max: 100, step: 1,    def: 0, decimals: 0 },
];

export function defaultParams(): EditParams {
  const params = {} as EditParams;
  for (const slider of SLIDERS) params[slider.key] = slider.def;
  return params;
}

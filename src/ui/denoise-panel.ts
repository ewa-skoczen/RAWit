import { defaultDenoise, type Denoise } from '../state/denoise';
import { createSliderPanel, type SliderSpec } from './slider-panel';

const SPECS: ReadonlyArray<SliderSpec<Denoise>> = [
  { key: 'luminance', label: 'Luminance', min: 0, max: 100, step: 1 },
  { key: 'detail', label: 'Detail', min: 0, max: 100, step: 1 },
  { key: 'color', label: 'Color', min: 0, max: 100, step: 1 },
];

/** The noise reduction panel: luminance, detail and color, each from 0 to 100. */
export function createDenoisePanel(root: HTMLElement, onChange: (denoise: Denoise, label: string, key?: string) => void) {
  return createSliderPanel<Denoise>(
    root,
    { id: 'denoise', specs: SPECS, defaults: defaultDenoise, resetLabel: 'Reset noise reduction', changeLabel: (spec) => `Noise ${spec.label.toLowerCase()}` },
    onChange,
  );
}

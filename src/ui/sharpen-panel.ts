import { SHARPEN_RANGE, defaultSharpen, type Sharpen } from '../state/sharpen';
import { createSliderPanel, type SliderSpec } from './slider-panel';

const SPECS: ReadonlyArray<SliderSpec<Sharpen>> = [
  { key: 'amount', label: 'Amount', ...SHARPEN_RANGE.amount, step: 1 },
  { key: 'radius', label: 'Radius', ...SHARPEN_RANGE.radius, step: 0.1, decimals: 1 },
  { key: 'masking', label: 'Masking', ...SHARPEN_RANGE.masking, step: 1 },
];

/** The sharpening panel: amount, radius and masking. */
export function createSharpenPanel(root: HTMLElement, onChange: (sharpen: Sharpen, label: string, key?: string) => void) {
  return createSliderPanel<Sharpen>(
    root,
    { id: 'sharpen', specs: SPECS, defaults: defaultSharpen, resetLabel: 'Reset sharpening', changeLabel: (spec) => `Sharpen ${spec.label.toLowerCase()}` },
    onChange,
  );
}

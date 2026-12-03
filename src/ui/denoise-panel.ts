import { clamp } from '../lib/math';
import { defaultDenoise, type Denoise } from '../state/denoise';

type OnChange = (denoise: Denoise, label: string, key?: string) => void;

const PROPERTIES: ReadonlyArray<{ key: keyof Denoise; label: string }> = [
  { key: 'luminance', label: 'Luminance' },
  { key: 'detail', label: 'Detail' },
  { key: 'color', label: 'Color' },
];

/** The noise reduction panel: three sliders from 0 to 100, a reset button and a line that says what the GPU is doing. */
export function createDenoisePanel(root: HTMLElement, onChange: OnChange) {
  let denoise: Denoise = defaultDenoise();
  const sliders = new Map<keyof Denoise, HTMLInputElement>();
  const fields = new Map<keyof Denoise, HTMLInputElement>();

  for (const { key, label } of PROPERTIES) {
    const row = document.createElement('div');
    row.className = 'row';
    const line = document.createElement('div');
    line.className = 'line';
    const text = document.createElement('label');
    text.textContent = label;
    const field = document.createElement('input');
    field.type = 'number';
    field.className = 'num';
    field.min = '0'; field.max = '100'; field.step = '1';
    field.setAttribute('aria-label', `${label} value`);
    line.append(text, field);
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0'; slider.max = '100'; slider.step = '1';
    slider.setAttribute('aria-label', `Noise reduction ${label.toLowerCase()}`);
    row.append(line, slider);
    root.append(row);

    const set = (value: number): void => onChange({ ...denoise, [key]: value }, `Noise ${label.toLowerCase()}`, `denoise:${key}`);
    slider.addEventListener('input', () => set(Number(slider.value)));
    field.addEventListener('change', () => {
      const typed = Number(field.value);
      if (field.value.trim() === '' || Number.isNaN(typed)) { field.value = slider.value; return; }
      set(Math.round(clamp(typed, 0, 100)));
    });
    const reset = (): void => set(defaultDenoise()[key]);
    text.addEventListener('dblclick', reset);
    slider.addEventListener('dblclick', reset);
    sliders.set(key, slider);
    fields.set(key, field);
  }

  const status = document.createElement('div');
  status.className = 'swatch-name';
  status.setAttribute('role', 'status');
  const resetButton = document.createElement('button');
  resetButton.textContent = 'Reset noise reduction';
  resetButton.addEventListener('click', () => onChange(defaultDenoise(), 'Reset noise reduction'));
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(resetButton);
  root.append(status, actions);

  return {
    /** Shows these settings. Call whenever the edit state changes. */
    render(next: Denoise): void {
      denoise = next;
      for (const { key } of PROPERTIES) {
        const slider = sliders.get(key);
        const field = fields.get(key);
        if (slider) slider.value = String(next[key]);
        if (field) field.value = String(next[key]);
      }
    },
    /** A short note under the sliders, such as "Reducing noise…". */
    setStatus(text: string): void { status.textContent = text; },
  };
}

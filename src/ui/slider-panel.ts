import { clamp } from '../lib/math';

export interface SliderSpec<T> {
  key: keyof T & string;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Number of decimals shown in the value field. */
  decimals?: number;
}

type OnChange<T> = (value: T, label: string, key?: string) => void;

/**
 * A panel of plain sliders with value fields, a reset button and a status line, for settings that are an
 * object of numbers (noise reduction, sharpening). Double-clicking a label or slider resets that value.
 */
export function createSliderPanel<T extends object>(
  root: HTMLElement,
  options: { id: string; specs: ReadonlyArray<SliderSpec<T>>; defaults: () => T; resetLabel: string; changeLabel: (spec: SliderSpec<T>) => string },
  onChange: OnChange<T>,
) {
  let current = options.defaults();
  const sliders = new Map<string, HTMLInputElement>();
  const fields = new Map<string, HTMLInputElement>();
  const show = (spec: SliderSpec<T>, value: number): string => value.toFixed(spec.decimals ?? 0);

  for (const spec of options.specs) {
    const row = document.createElement('div');
    row.className = 'row';
    const line = document.createElement('div');
    line.className = 'line';
    const text = document.createElement('label');
    text.textContent = spec.label;
    const field = document.createElement('input');
    field.type = 'number';
    field.className = 'num';
    field.min = String(spec.min); field.max = String(spec.max); field.step = String(spec.step);
    field.setAttribute('aria-label', `${spec.label} value`);
    line.append(text, field);
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(spec.min); slider.max = String(spec.max); slider.step = String(spec.step);
    slider.setAttribute('aria-label', `${options.id} ${spec.label.toLowerCase()}`);
    row.append(line, slider);
    root.append(row);

    const set = (value: number): void => onChange({ ...current, [spec.key]: value }, options.changeLabel(spec), `${options.id}:${spec.key}`);
    slider.addEventListener('input', () => set(Number(slider.value)));
    field.addEventListener('change', () => {
      const typed = Number(field.value);
      if (field.value.trim() === '' || Number.isNaN(typed)) { field.value = show(spec, Number(slider.value)); return; }
      set(clamp(typed, spec.min, spec.max));
    });
    const reset = (): void => set(options.defaults()[spec.key] as number);
    text.addEventListener('dblclick', reset);
    slider.addEventListener('dblclick', reset);
    sliders.set(spec.key, slider);
    fields.set(spec.key, field);
  }

  const status = document.createElement('div');
  status.className = 'swatch-name';
  status.setAttribute('role', 'status');
  const resetButton = document.createElement('button');
  resetButton.textContent = options.resetLabel;
  resetButton.addEventListener('click', () => onChange(options.defaults(), options.resetLabel));
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(resetButton);
  root.append(status, actions);

  return {
    /** Shows these settings. Call whenever the edit state changes. */
    render(next: T): void {
      current = next;
      for (const spec of options.specs) {
        const value = next[spec.key] as number;
        const slider = sliders.get(spec.key);
        const field = fields.get(spec.key);
        if (slider) slider.value = String(value);
        if (field) field.value = show(spec, value);
      }
    },
    /** A short note under the sliders, such as "Reducing noise…". */
    setStatus(text: string): void { status.textContent = text; },
  };
}

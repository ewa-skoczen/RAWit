import { SLIDERS, type EditParams, type ParamKey } from '../state/edit-params';

/** Builds the edit panel from SLIDERS. Double-clicking a row resets that slider. */
export function createPanel(root: HTMLElement, onChange: (key: ParamKey, value: number) => void) {
  const inputs = new Map<ParamKey, HTMLInputElement>();
  const outputs = new Map<ParamKey, HTMLOutputElement>();
  let group = '';

  for (const slider of SLIDERS) {
    if (slider.group !== group) {
      group = slider.group;
      const heading = document.createElement('h3');
      heading.textContent = group;
      root.append(heading);
    }
    const row = document.createElement('div');
    row.className = 'row';

    const label = document.createElement('label');
    label.htmlFor = `slider-${slider.key}`;
    label.textContent = slider.label;
    const output = document.createElement('output');
    label.append(output);

    const input = document.createElement('input');
    input.type = 'range';
    input.id = `slider-${slider.key}`;
    input.min = String(slider.min);
    input.max = String(slider.max);
    input.step = String(slider.step);

    row.append(label, input);
    root.append(row);
    input.addEventListener('input', () => onChange(slider.key, Number(input.value)));
    row.addEventListener('dblclick', () => onChange(slider.key, slider.def));
    inputs.set(slider.key, input);
    outputs.set(slider.key, output);
  }

  return {
    /** Pushes the current params into the slider positions and value labels. */
    sync(params: EditParams): void {
      for (const slider of SLIDERS) {
        const value = params[slider.key];
        const input = inputs.get(slider.key);
        const output = outputs.get(slider.key);
        if (input) input.value = String(value);
        if (output) output.textContent = slider.format(value);
      }
    },
  };
}

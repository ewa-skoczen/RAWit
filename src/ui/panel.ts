import { clamp } from '../lib/math';
import { SLIDERS, type EditParams, type ParamKey } from '../state/edit-params';

/**
 * Builds the edit panel from SLIDERS: one collapsible section per group, and a slider plus a typed
 * value field per parameter. Double-click a label or slider to reset it. The same panel edits the
 * global params or a mask's offsets, so it only deals in plain values.
 */
export function createPanel(root: HTMLElement, onChange: (key: ParamKey, value: number) => void) {
  const sliders = new Map<ParamKey, HTMLInputElement>();
  const fields = new Map<ParamKey, HTMLInputElement>();
  const rows = new Map<ParamKey, HTMLElement>();
  const groups: Array<{ details: HTMLElement; keys: ParamKey[] }> = [];
  let group = '';
  let body: HTMLElement = root;

  for (const def of SLIDERS) {
    if (def.group !== group) {
      group = def.group;
      const details = document.createElement('details');
      details.className = 'group';
      details.open = true;
      const summary = document.createElement('summary');
      summary.textContent = group;
      body = document.createElement('div');
      details.append(summary, body);
      root.append(details);
      groups.push({ details, keys: [] });
    }
    groups[groups.length - 1].keys.push(def.key);

    const row = document.createElement('div');
    row.className = 'row';

    const line = document.createElement('div');
    line.className = 'line';
    const label = document.createElement('label');
    label.htmlFor = `slider-${def.key}`;
    label.textContent = def.label;

    const field = document.createElement('input');
    field.type = 'number';
    field.className = 'num';
    field.min = String(def.min);
    field.max = String(def.max);
    field.step = String(def.step);
    field.setAttribute('aria-label', `${def.label} value`);
    line.append(label, field);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.id = `slider-${def.key}`;
    slider.min = String(def.min);
    slider.max = String(def.max);
    slider.step = String(def.step);

    row.append(line, slider);
    body.append(row);

    slider.addEventListener('input', () => onChange(def.key, Number(slider.value)));
    field.addEventListener('change', () => {
      const typed = Number(field.value);
      if (field.value.trim() === '' || Number.isNaN(typed)) { field.value = slider.value; return; }
      onChange(def.key, Number(clamp(typed, def.min, def.max).toFixed(def.decimals)));
    });
    const reset = (): void => onChange(def.key, def.def);
    label.addEventListener('dblclick', reset);
    slider.addEventListener('dblclick', reset);

    sliders.set(def.key, slider);
    fields.set(def.key, field);
    rows.set(def.key, row);
  }

  return {
    /** Pushes values into the slider positions and value fields. */
    sync(values: EditParams): void {
      for (const def of SLIDERS) {
        const value = values[def.key];
        const slider = sliders.get(def.key);
        const field = fields.get(def.key);
        if (slider) slider.value = String(value);
        if (field) field.value = value.toFixed(def.decimals);
      }
    },
    /** Hides sliders that do not apply (a mask has no vignette). Empty groups disappear too. */
    setHidden(hidden: ReadonlySet<ParamKey>): void {
      for (const [key, row] of rows) row.hidden = hidden.has(key);
      for (const { details, keys } of groups) details.hidden = keys.every((key) => hidden.has(key));
    },
  };
}

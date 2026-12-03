import { clamp } from '../lib/math';
import { HSL_BANDS, defaultHsl, type HslAdjust, type HslBand } from '../state/hsl';

type OnChange = (hsl: HslAdjust, label: string, key?: string) => void;

const PROPERTIES: ReadonlyArray<{ key: keyof HslBand; label: string }> = [
  { key: 'hue', label: 'Hue' },
  { key: 'sat', label: 'Saturation' },
  { key: 'lum', label: 'Luminance' },
];

/**
 * The HSL panel: a row of eight color swatches picks a color range, three sliders change its hue,
 * saturation and luminance. A dot on a swatch shows that the range has changes.
 */
export function createHslPanel(root: HTMLElement, onChange: OnChange) {
  let hsl: HslAdjust = defaultHsl();
  let selected = 0;

  const swatches = document.createElement('div');
  swatches.className = 'swatches';
  swatches.setAttribute('role', 'group');
  swatches.setAttribute('aria-label', 'Color range');
  const swatchButtons = HSL_BANDS.map((band, index) => {
    const button = document.createElement('button');
    button.className = 'swatch';
    button.style.setProperty('--swatch', band.color);
    button.title = band.label;
    button.setAttribute('aria-label', band.label);
    button.addEventListener('click', () => { selected = index; update(); });
    swatches.append(button);
    return button;
  });

  const name = document.createElement('div');
  name.className = 'swatch-name';
  root.append(swatches, name);

  const sliders = new Map<keyof HslBand, HTMLInputElement>();
  const fields = new Map<keyof HslBand, HTMLInputElement>();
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
    field.min = '-100'; field.max = '100'; field.step = '1';
    field.setAttribute('aria-label', `${label} value`);
    line.append(text, field);
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '-100'; slider.max = '100'; slider.step = '1';
    slider.setAttribute('aria-label', label);
    row.append(line, slider);
    root.append(row);

    const set = (value: number): void => {
      const band = HSL_BANDS[selected];
      const next = hsl.map((b, i) => (i === selected ? { ...b, [key]: value } : b));
      onChange(next, `${band.label} ${label.toLowerCase()}`, `hsl:${selected}:${key}`);
    };
    slider.addEventListener('input', () => set(Number(slider.value)));
    field.addEventListener('change', () => {
      const typed = Number(field.value);
      if (field.value.trim() === '' || Number.isNaN(typed)) { field.value = slider.value; return; }
      set(Math.round(clamp(typed, -100, 100)));
    });
    const reset = (): void => set(0);
    text.addEventListener('dblclick', reset);
    slider.addEventListener('dblclick', reset);
    sliders.set(key, slider);
    fields.set(key, field);
  }

  const resetBand = document.createElement('button');
  resetBand.textContent = 'Reset color';
  resetBand.addEventListener('click', () => {
    onChange(hsl.map((b, i) => (i === selected ? { hue: 0, sat: 0, lum: 0 } : b)), `Reset ${HSL_BANDS[selected].label}`);
  });
  const resetAll = document.createElement('button');
  resetAll.textContent = 'Reset all colors';
  resetAll.addEventListener('click', () => onChange(defaultHsl(), 'Reset HSL'));
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(resetBand, resetAll);
  root.append(actions);

  function update(): void {
    swatchButtons.forEach((button, i) => {
      const b = hsl[i];
      button.setAttribute('aria-pressed', String(i === selected));
      button.classList.toggle('changed', b.hue !== 0 || b.sat !== 0 || b.lum !== 0);
    });
    name.textContent = HSL_BANDS[selected].label;
    for (const { key } of PROPERTIES) {
      const value = hsl[selected][key];
      const slider = sliders.get(key);
      const field = fields.get(key);
      if (slider) slider.value = String(value);
      if (field) field.value = String(value);
    }
  }
  update();

  return {
    /** Shows these changes. Call whenever the edit state changes. */
    render(next: HslAdjust): void {
      hsl = next;
      update();
    },
  };
}

import type { Layer } from '../state/layers';
import type { MaskKind } from '../state/masks';
import type { BrushSettings } from './mask-tool';

export interface MasksPanelHandlers {
  add: (kind: MaskKind) => void;
  remove: () => void;
  update: (change: Partial<{ amount: number; invert: boolean; feather: number }>) => void;
  clear: () => void;
  overlay: (on: boolean) => void;
  brush: (change: Partial<BrushSettings>) => void;
}

export interface MasksPanelState {
  /** The selected layer, whose mask is shown. */
  layer: Layer;
  /** True while the mask tool is active on the photo. */
  editing: boolean;
  overlay: boolean;
  brush: BrushSettings;
}

const HINTS: Record<MaskKind, string> = {
  brush: 'Paint on the photo to show the layer there. Hold Space to pan. Press E to switch between painting and erasing.',
  linear: 'Drag on the photo to place the gradient. The layer is fully shown at the start and fades out at the end.',
  radial: 'Drag from the center outward to set the size of the circle.',
};
const KIND_NAME: Record<MaskKind, string> = { brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient' };

interface RangeRow { row: HTMLElement; input: HTMLInputElement; output: HTMLOutputElement }

function rangeRow(label: string, min: number, max: number, step: number, onInput: (value: number) => void): RangeRow {
  const row = document.createElement('div');
  row.className = 'row';
  const line = document.createElement('div');
  line.className = 'line';
  const name = document.createElement('span');
  name.textContent = label;
  const output = document.createElement('output');
  line.append(name, output);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => onInput(Number(input.value)));
  row.append(line, input);
  return { row, input, output };
}

function checkRow(label: string, onChange: (on: boolean) => void): { row: HTMLElement; input: HTMLInputElement } {
  const row = document.createElement('label');
  row.className = 'check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.addEventListener('change', () => onChange(input.checked));
  row.append(input, document.createTextNode(label));
  return { row, input };
}

function setRange(range: RangeRow, value: number, text: string): void {
  if (range.input.value !== String(value)) range.input.value = String(value);
  range.output.textContent = text;
}

/**
 * The Mask section of the selected layer. A layer has at most one mask: it decides where the layer shows.
 * Without a mask the section offers to add one, with a mask it shows the options and the tool controls.
 * Controls are created once and updated in place, so a slider is not rebuilt while it is being dragged.
 */
export function createMasksPanel(root: HTMLElement, handlers: MasksPanelHandlers) {
  const adders = document.createElement('div');
  adders.className = 'actions';
  const addButtons = (['brush', 'linear', 'radial'] as const).map((kind) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `+ ${kind === 'brush' ? 'Brush' : kind === 'linear' ? 'Linear' : 'Radial'}`;
    button.title = `Add a ${kind} mask to this layer`;
    button.addEventListener('click', () => handlers.add(kind));
    return button;
  });
  adders.append(...addButtons);
  const noMask = document.createElement('p');
  noMask.className = 'hint';
  noMask.textContent = 'This layer shows everywhere. Add a mask to show it only where you want.';

  const options = document.createElement('div');
  options.className = 'mask-options';
  const title = document.createElement('p');
  title.className = 'swatch-name';
  const hint = document.createElement('p');
  hint.className = 'hint';
  const amount = rangeRow('Amount', 0, 100, 1, (v) => handlers.update({ amount: v }));
  const feather = rangeRow('Feather', 0, 100, 1, (v) => handlers.update({ feather: v }));
  const size = rangeRow('Brush size', 0.5, 30, 0.1, (v) => handlers.brush({ size: v / 100 }));
  const hardness = rangeRow('Hardness', 0, 100, 1, (v) => handlers.brush({ hardness: v / 100 }));
  const flow = rangeRow('Flow', 1, 100, 1, (v) => handlers.brush({ flow: v / 100 }));
  const invert = checkRow('Invert mask', (on) => handlers.update({ invert: on }));
  const erase = checkRow('Erase', (on) => handlers.brush({ erase: on }));
  const overlay = checkRow('Show overlay', (on) => handlers.overlay(on));
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear strokes';
  clear.addEventListener('click', () => handlers.clear());
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Delete mask';
  remove.addEventListener('click', () => handlers.remove());
  const buttons = document.createElement('div');
  buttons.className = 'actions';
  buttons.append(clear, remove);

  options.append(title, hint, amount.row, feather.row, size.row, hardness.row, flow.row, invert.row, erase.row, overlay.row, buttons);
  root.append(adders, noMask, options);

  return {
    render(state: MasksPanelState): void {
      const mask = state.layer.mask;
      adders.hidden = mask !== null;
      noMask.hidden = mask !== null;
      options.hidden = mask === null;
      if (!mask) return;
      const isBrush = mask.kind === 'brush';
      title.textContent = `${KIND_NAME[mask.kind]} mask`;
      hint.textContent = HINTS[mask.kind];
      feather.row.hidden = mask.kind !== 'radial';
      for (const row of [size.row, hardness.row, flow.row, erase.row]) row.hidden = !isBrush;
      clear.hidden = !isBrush;
      overlay.row.hidden = false;
      setRange(amount, mask.amount, `${mask.amount}`);
      setRange(feather, mask.feather, `${mask.feather}`);
      setRange(size, +(state.brush.size * 100).toFixed(1), `${(state.brush.size * 100).toFixed(1)}%`);
      setRange(hardness, Math.round(state.brush.hardness * 100), `${Math.round(state.brush.hardness * 100)}`);
      setRange(flow, Math.round(state.brush.flow * 100), `${Math.round(state.brush.flow * 100)}`);
      invert.input.checked = mask.invert;
      erase.input.checked = state.brush.erase;
      overlay.input.checked = state.overlay;
    },
  };
}

import { MAX_MASKS, type Mask, type MaskKind } from '../state/masks';
import type { BrushSettings } from './mask-tool';

export interface MasksPanelHandlers {
  add: (kind: MaskKind) => void;
  select: (id: string | null) => void;
  remove: (id: string) => void;
  update: (id: string, change: Partial<Pick<Mask, 'amount' | 'invert' | 'feather'>>) => void;
  clear: (id: string) => void;
  overlay: (on: boolean) => void;
  brush: (change: Partial<BrushSettings>) => void;
}

export interface MasksPanelState {
  masks: readonly Mask[];
  selectedId: string | null;
  overlay: boolean;
  brush: BrushSettings;
}

const HINTS: Record<MaskKind, string> = {
  brush: 'Paint on the photo. Hold Space to pan. Press E to switch between painting and erasing.',
  linear: 'Drag on the photo to place the gradient. The effect is full at the start and fades out at the end.',
  radial: 'Drag from the center outward to set the size of the circle.',
};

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
 * The Masks section: add a mask, pick one to edit, and set its opacity and tool options.
 * Controls are created once and updated in place, so a slider is not rebuilt while it is being dragged.
 */
export function createMasksPanel(root: HTMLElement, handlers: MasksPanelHandlers) {
  let current: Mask | null = null;

  const adders = document.createElement('div');
  adders.className = 'actions';
  const addButtons = (['brush', 'linear', 'radial'] as const).map((kind) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `+ ${kind === 'brush' ? 'Brush' : kind === 'linear' ? 'Linear' : 'Radial'}`;
    button.title = `Add a ${kind} mask`;
    button.addEventListener('click', () => handlers.add(kind));
    return button;
  });
  adders.append(...addButtons);

  const list = document.createElement('ul');
  list.className = 'masklist';

  const options = document.createElement('div');
  options.className = 'mask-options';
  const hint = document.createElement('p');
  hint.className = 'hint';
  const amount = rangeRow('Amount', 0, 100, 1, (v) => current && handlers.update(current.id, { amount: v }));
  const feather = rangeRow('Feather', 0, 100, 1, (v) => current && handlers.update(current.id, { feather: v }));
  const size = rangeRow('Brush size', 0.5, 30, 0.1, (v) => handlers.brush({ size: v / 100 }));
  const hardness = rangeRow('Hardness', 0, 100, 1, (v) => handlers.brush({ hardness: v / 100 }));
  const flow = rangeRow('Flow', 1, 100, 1, (v) => handlers.brush({ flow: v / 100 }));
  const invert = checkRow('Invert mask', (on) => current && handlers.update(current.id, { invert: on }));
  const erase = checkRow('Erase', (on) => handlers.brush({ erase: on }));
  const overlay = checkRow('Show overlay', (on) => handlers.overlay(on));
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear strokes';
  clear.addEventListener('click', () => current && handlers.clear(current.id));
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = 'Done';
  done.addEventListener('click', () => handlers.select(null));
  const buttons = document.createElement('div');
  buttons.className = 'actions';
  buttons.append(clear, done);

  options.append(hint, amount.row, feather.row, size.row, hardness.row, flow.row, invert.row, erase.row, overlay.row, buttons);
  root.append(adders, list, options);

  return {
    render(state: MasksPanelState): void {
      current = state.masks.find((mask) => mask.id === state.selectedId) ?? null;
      for (const button of addButtons) button.disabled = state.masks.length >= MAX_MASKS;

      list.replaceChildren(...state.masks.map((mask) => {
        const item = document.createElement('li');
        const select = document.createElement('button');
        select.type = 'button';
        select.className = 'apply';
        select.textContent = mask.name;
        select.setAttribute('aria-pressed', String(mask.id === state.selectedId));
        select.addEventListener('click', () => handlers.select(mask.id === state.selectedId ? null : mask.id));
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `Delete ${mask.name}`);
        remove.addEventListener('click', () => handlers.remove(mask.id));
        item.append(select, remove);
        return item;
      }));

      options.hidden = current === null;
      if (!current) return;
      const isBrush = current.kind === 'brush';
      hint.textContent = HINTS[current.kind];
      feather.row.hidden = current.kind !== 'radial';
      for (const row of [size.row, hardness.row, flow.row, erase.row, clear]) row.hidden = !isBrush;
      setRange(amount, current.amount, `${current.amount}`);
      setRange(feather, current.feather, `${current.feather}`);
      setRange(size, +(state.brush.size * 100).toFixed(1), `${(state.brush.size * 100).toFixed(1)}%`);
      setRange(hardness, Math.round(state.brush.hardness * 100), `${Math.round(state.brush.hardness * 100)}`);
      setRange(flow, Math.round(state.brush.flow * 100), `${Math.round(state.brush.flow * 100)}`);
      invert.input.checked = current.invert;
      erase.input.checked = state.brush.erase;
      overlay.input.checked = state.overlay;
    },
  };
}

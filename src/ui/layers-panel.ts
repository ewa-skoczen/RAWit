import { RAW_EXTENSIONS } from '../raw/is-raw';
import { BLEND_MODES, isBlendMode, type BlendMode } from '../state/blend';
import { CENTER_RANGE, MAX_LAYERS, SCALE_RANGE, isBaseLayer, showsPhoto, type Layer } from '../state/layers';

export interface LayersPanelHandlers {
  /** The person chose a picture file for a new layer. */
  addImage: (file: File) => void;
  /** A new layer without a picture: it applies its edit to everything below it. */
  addAdjustment: () => void;
  select: (id: string) => void;
  remove: (id: string) => void;
  /** 1 moves the layer up the stack, -1 down. */
  move: (id: string, direction: -1 | 1) => void;
  duplicate: (id: string) => void;
  toggle: (id: string) => void;
  rename: (id: string, name: string) => void;
  update: (id: string, change: Partial<Pick<Layer, 'opacity' | 'blend' | 'cx' | 'cy' | 'scale' | 'angle'>>, label: string, key: string) => void;
  /** Puts the layer back in the middle at its fitted size. */
  fit: (id: string) => void;
}

export interface LayersPanelState {
  /** From the bottom layer to the top one. */
  layers: readonly Layer[];
  selectedId: string;
  /** Layers whose picture could not be loaded. */
  missing: ReadonlySet<string>;
}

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
  input.min = String(min); input.max = String(max); input.step = String(step);
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => onInput(Number(input.value)));
  row.append(line, input);
  return { row, input, output };
}

function setRange(range: RangeRow, value: number, text: string): void {
  if (range.input.value !== String(value)) range.input.value = String(value);
  range.output.textContent = text;
}

/**
 * The Layers section: add a layer, pick one to edit, and set its blend mode, opacity and (for an added picture) placement.
 * The list shows the top layer first. Controls are created once and updated in place, so a slider is not
 * rebuilt while it is being dragged.
 */
export function createLayersPanel(root: HTMLElement, handlers: LayersPanelHandlers) {
  let current: Layer | null = null;

  const file = document.createElement('input');
  file.type = 'file';
  file.accept = ['image/*', ...RAW_EXTENSIONS.map((extension) => `.${extension}`)].join(','); // RAW files have no common MIME type
  file.hidden = true;
  file.addEventListener('change', () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (chosen) handlers.addImage(chosen);
  });
  const addAdjustment = document.createElement('button');
  addAdjustment.type = 'button';
  addAdjustment.textContent = '+ Adjustment';
  addAdjustment.addEventListener('click', () => handlers.addAdjustment());
  const addImage = document.createElement('button');
  addImage.type = 'button';
  addImage.textContent = '+ Image…';
  addImage.addEventListener('click', () => file.click());
  const adders = document.createElement('div');
  adders.className = 'actions';
  adders.append(addAdjustment, addImage);

  const limitHint = document.createElement('p');
  limitHint.className = 'hint';
  limitHint.textContent = `You have reached the limit of ${MAX_LAYERS} layers. Delete one to add another.`;
  const emptyHint = document.createElement('p');
  emptyHint.className = 'hint';
  emptyHint.textContent = 'The photo is the first layer. An adjustment layer has no picture: its sliders change everything below it, and a mask decides where. An image layer lays another picture over the photo.';

  const list = document.createElement('ul');
  list.className = 'masklist';

  const options = document.createElement('div');
  options.className = 'mask-options';
  const nameRow = document.createElement('label');
  nameRow.className = 'field';
  nameRow.append('Name');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.addEventListener('change', () => {
    if (!current) return;
    const value = nameInput.value.trim();
    if (!value) { nameInput.value = current.name; return; }
    if (value !== current.name) handlers.rename(current.id, value);
  });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
  nameRow.append(nameInput);

  const blendRow = document.createElement('label');
  blendRow.className = 'field';
  blendRow.append('Blend mode');
  const blend = document.createElement('select');
  for (const mode of BLEND_MODES) blend.append(new Option(mode.label, mode.id));
  blend.addEventListener('change', () => {
    if (current && isBlendMode(blend.value)) handlers.update(current.id, { blend: blend.value as BlendMode }, `${current.name}: blend ${blend.selectedOptions[0].text}`, 'blend');
  });
  blendRow.append(blend);

  const change = (field: 'opacity' | 'cx' | 'cy' | 'scale' | 'angle', label: string, value: number): void => {
    if (current) handlers.update(current.id, { [field]: value }, `${current.name}: ${label}`, field);
  };
  const opacity = rangeRow('Opacity', 0, 100, 1, (v) => change('opacity', 'opacity', v));
  const x = rangeRow('Position X', CENTER_RANGE.min * 100, CENTER_RANGE.max * 100, 0.5, (v) => change('cx', 'position', v / 100));
  const y = rangeRow('Position Y', CENTER_RANGE.min * 100, CENTER_RANGE.max * 100, 0.5, (v) => change('cy', 'position', v / 100));
  const size = rangeRow('Size', SCALE_RANGE.min * 100, SCALE_RANGE.max * 100, 0.5, (v) => change('scale', 'size', v / 100));
  const angle = rangeRow('Rotation', -180, 180, 0.1, (v) => change('angle', 'rotation', v));
  const fit = document.createElement('button');
  fit.type = 'button';
  fit.textContent = 'Fit to photo';
  fit.addEventListener('click', () => current && handlers.fit(current.id));
  const buttons = document.createElement('div');
  buttons.className = 'actions';
  buttons.append(fit);
  const missingHint = document.createElement('p');
  missingHint.className = 'hint';
  missingHint.textContent = 'The picture of this layer is not available any more, so it is not drawn. Delete the layer or add the picture again.';

  const dragHint = document.createElement('p');
  dragHint.className = 'hint';
  dragHint.textContent = 'Drag on the photo to move this layer. Shift + drag scales it, Alt + drag rotates it, and Space + drag pans the photo. A mask on the layer turns the drag into painting.';
  options.append(nameRow, missingHint, dragHint, blendRow, opacity.row, x.row, y.row, size.row, angle.row, buttons);
  root.append(file, adders, limitHint, emptyHint, list, options);

  return {
    render(state: LayersPanelState): void {
      current = state.layers.find((layer) => layer.id === state.selectedId) ?? null;
      const full = state.layers.length >= MAX_LAYERS;
      limitHint.hidden = !full;
      emptyHint.hidden = state.layers.length > 1;
      for (const button of [addAdjustment, addImage]) {
        button.disabled = full;
        button.title = full ? `Up to ${MAX_LAYERS} layers per photo. Delete one to add another.` : button === addImage ? 'Add a picture or a RAW file as a layer' : 'Add a layer with sliders and no picture';
      }

      const top = state.layers.length - 1;
      list.replaceChildren(...[...state.layers].reverse().map((layer, shown) => {
        const index = top - shown; // position in the stack, 0 is the bottom
        const item = document.createElement('li');
        if (layer.id === state.selectedId) item.className = 'selected';
        const eye = document.createElement('button');
        eye.type = 'button';
        eye.textContent = layer.visible ? '●' : '○';
        eye.title = layer.visible ? 'Hide layer' : 'Show layer';
        eye.setAttribute('aria-label', `${layer.visible ? 'Hide' : 'Show'} ${layer.name}`);
        eye.setAttribute('aria-pressed', String(layer.visible));
        eye.addEventListener('click', () => handlers.toggle(layer.id));
        const select = document.createElement('button');
        select.type = 'button';
        select.className = 'apply';
        const prefix = layer.kind === 'adjustment' ? '◐ ' : '';
        const suffix = layer.mask ? ' ▣' : '';
        select.textContent = `${prefix}${layer.name}${suffix}${state.missing.has(layer.id) ? ' (missing picture)' : ''}`;
        select.title = layer.kind === 'adjustment' ? 'Adjustment layer' : showsPhoto(layer) ? 'Shows the photo' : 'Image layer';
        select.setAttribute('aria-pressed', String(layer.id === state.selectedId));
        select.addEventListener('click', () => handlers.select(layer.id));
        const button = (symbol: string, label: string, disabled: boolean, action: () => void): HTMLButtonElement => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = symbol;
          b.title = label;
          b.setAttribute('aria-label', `${label}: ${layer.name}`);
          b.disabled = disabled;
          b.addEventListener('click', action);
          return b;
        };
        item.append(
          eye,
          select,
          button('↑', 'Move up', isBaseLayer(layer) || index === top, () => handlers.move(layer.id, 1)),
          button('↓', 'Move down', isBaseLayer(layer) || index <= 1, () => handlers.move(layer.id, -1)),
          button('⧉', 'Duplicate', full, () => handlers.duplicate(layer.id)),
          button('×', isBaseLayer(layer) ? 'The photo layer cannot be deleted' : 'Delete', isBaseLayer(layer), () => handlers.remove(layer.id)),
        );
        return item;
      }));

      options.hidden = current === null;
      if (!current) return;
      if (document.activeElement !== nameInput) nameInput.value = current.name; // do not fight typing
      missingHint.hidden = !state.missing.has(current.id);
      const placed = current.kind === 'image' && !showsPhoto(current);
      blendRow.hidden = isBaseLayer(current); // the photo layer is always drawn normally
      for (const range of [x, y, size, angle]) range.row.hidden = !placed;
      fit.hidden = !placed;
      dragHint.hidden = !placed;
      blend.value = current.blend;
      setRange(opacity, current.opacity, `${Math.round(current.opacity)}%`);
      setRange(x, +(current.cx * 100).toFixed(1), `${(current.cx * 100).toFixed(1)}%`);
      setRange(y, +(current.cy * 100).toFixed(1), `${(current.cy * 100).toFixed(1)}%`);
      setRange(size, +(current.scale * 100).toFixed(1), `${(current.scale * 100).toFixed(1)}%`);
      setRange(angle, +current.angle.toFixed(1), `${current.angle.toFixed(1)}°`);
    },
  };
}

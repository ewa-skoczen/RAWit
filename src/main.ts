import './style.css';
import { Renderer } from './core/renderer';
import { View } from './core/view';
import { exportToBlob } from './export/export-image';
import { download } from './lib/download';
import { el } from './lib/dom';
import { clamp } from './lib/math';
import { makeTestImage } from './lib/test-image';
import { fileId, photosIn } from './library/files';
import { extractEmbeddedPreview, findJpegStarts } from './raw/embedded-preview';
import { RAW_EXTENSIONS, isRawFile } from './raw/is-raw';
import { decodeRawAuto, uploadRaw } from './raw/load-raw';
import { EditHistory } from './state/edit-history';
import { SLIDERS, type ParamKey } from './state/edit-params';
import { fitCrop, type Crop } from './state/crop';
import { defaultState, parseState, serializeState, type EditState } from './state/edit-state';
import { MAX_MASKS, createMask, type BrushStroke, type Mask, type MaskKind } from './state/masks';
import { loadEdits, loadSession, saveEdits, saveSession } from './state/persistence';
import { isProjectFile, readProject, writeProject } from './project/project-file';
import { askReplace } from './ui/replace-dialog';
import {
  BASE_LAYER_ID, MAX_LAYERS, createAdjustmentLayer, createImageLayer, defaultLayerEdit, duplicateLayer, hasPicture, isBaseLayer,
  moveLayer, newImageId, showsPhoto, usedImages, type Layer, type LayerEdit,
} from './state/layers';
import { RAW_LAYER_TYPE, asRawLayerBlob, decodeLayerImage, loadLayerImage, pruneLayerImages, saveLayerImage } from './layers/layer-images';
import { createLayersPanel } from './ui/layers-panel';
import { deletePreset, listPresets, savePreset } from './state/presets';
import { createCompare } from './ui/compare';
import { createCropTool, type CropTool } from './ui/crop-tool';
import { createCurveEditor } from './ui/curve-editor';
import { createExportDialog } from './ui/export-dialog';
import { createHistogramView } from './ui/histogram';
import { createLibraryPanel } from './ui/library-panel';
import { createMagnifier } from './ui/magnifier';
import { createHistoryPanel } from './ui/history-panel';
import { createHslPanel } from './ui/hsl-panel';
import { createDenoisePanel } from './ui/denoise-panel';
import { isNeutralDenoise } from './state/denoise';
import { isNeutralSharpen } from './state/sharpen';
import { createSharpenPanel } from './ui/sharpen-panel';
import { createMasksPanel } from './ui/masks-panel';
import { createMaskTool, type BrushSettings } from './ui/mask-tool';
import { createLayerTool } from './ui/layer-tool';
import { createPanel } from './ui/panel';
import { createPresetsPanel } from './ui/presets';
import { showRawInfo } from './ui/raw-info';
import { attachViewportControls, type CanvasTool } from './ui/viewport-controls';

const TEST_IMAGE_ID = 'test-image';

const canvas = el<HTMLCanvasElement>('gl');
const stage = el('stage');
const view = new View();
const editHistory = new EditHistory<EditState>(defaultState());
const state = (): EditState => editHistory.current;
let imageId: string | null = null;
let imageName = 'photo';
let showClipping = false;
/** The photo as it was opened, kept so it can go into a project file. Null for the built-in test image. */
let currentPhoto: { blob: Blob | null; name: string; lastModified: number } | null = null;
/** Pictures of layers added in this session, so a project can be saved even if browser storage refused them. */
const layerBlobs = new Map<string, Blob>();
/** True while there are edits that are not saved as a project file. */
let dirty = false;

/* Layers: which one is selected, whether its mask is being edited on the photo, and the brush the next stroke will use. */
let selectedLayerId = BASE_LAYER_ID;
/** A layer with a mask is always ready for painting or dragging its gradient on the photo, except while cropping. */
const maskEditing = (): boolean => selectedMask() !== null && !(cropTool?.active ?? false);
let showMaskOverlay = true;
const brush: BrushSettings = { size: 0.05, hardness: 0.5, flow: 1, erase: false };
const selectedLayer = (): Layer => state().layers.find((layer) => layer.id === selectedLayerId) ?? state().layers[0];
const selectedMask = (): Mask | null => selectedLayer().mask;
const KIND_LABEL: Record<MaskKind, string> = { brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient' };

function createRenderer(): Renderer | null {
  try {
    return new Renderer(canvas);
  } catch (error) {
    el('empty-title').textContent = 'WebGL2 is not supported';
    el('empty-text').textContent = error instanceof Error ? error.message : String(error);
    return null;
  }
}
const renderer = createRenderer();

let toastTimer: number | undefined;
function say(text: string, ms = 4000): void {
  const toast = el('msg');
  toast.textContent = text;
  toast.style.display = 'block';
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.style.display = 'none'; }, ms);
}

/** Render on demand: draw only when something changed, never in a constant loop. */
let renderQueued = false;
function render(): void {
  if (!renderer || renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderer.draw(view, compare.split, showClipping);
    cropTool?.redraw();
    magnifier?.refresh();
    el('zoomLabel').textContent = view.hasImage ? `Zoom ${view.percent}%` : '';
  });
}

function onResize(): void {
  if (!renderer) return;
  renderer.resize();
  view.resize(canvas.clientWidth, canvas.clientHeight);
  render();
}
new ResizeObserver(onResize).observe(stage);
window.addEventListener('resize', onResize);

/* Histogram: depends on the image and the edits only, so it is not recomputed on pan or zoom. */
const histogramCanvas = el<HTMLCanvasElement>('histogram');
const histogram = createHistogramView(histogramCanvas);
new ResizeObserver(() => histogram.redraw()).observe(histogramCanvas);
let histogramQueued = false;
function updateHistogram(): void {
  if (!renderer || histogramQueued) return;
  histogramQueued = true;
  requestAnimationFrame(() => {
    histogramQueued = false;
    histogram.draw(renderer.readHistogram(view));
  });
}

/* Edit state: every change goes through applyState so history, UI and storage stay in sync. */
const labels = new Map(SLIDERS.map((slider) => [slider.key, slider.label] as const));
const panel = createPanel(el('controls'), (key: ParamKey, value: number) => {
  editSelected((edit) => ({ ...edit, params: { ...edit.params, [key]: value } }), labels.get(key) ?? key, key);
});
// The curve, HSL, noise reduction and sharpening panels edit the selected layer, like the sliders do.
const curveEditor = createCurveEditor(el('curve'), (curve, label, key) => editSelected((edit) => ({ ...edit, curve }), label, key));
const hslPanel = createHslPanel(el('hsl'), (hsl, label, key) => editSelected((edit) => ({ ...edit, hsl }), label, key));
const denoisePanel = createDenoisePanel(el('denoise'), (denoise, label, key) => editSelected((edit) => ({ ...edit, denoise }), label, key));
const sharpenPanel = createSharpenPanel(el('sharpen'), (sharpen, label, key) => editSelected((edit) => ({ ...edit, sharpen }), label, key));
const historyPanel = createHistoryPanel(el('history'), (index) => {
  editHistory.jump(index);
  dirty = true;
  onStateChanged();
});

let saveTimer: number | undefined;
function scheduleSave(): void {
  if (!imageId) return;
  const id = imageId;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { void saveEdits(id, editHistory.snapshot()); }, 400);
}

/**
 * Mask pixels live in a GPU texture. This remembers what was drawn into each channel, by reference to
 * the parts of the mask that decide how it looks, so a channel is redrawn only when its shape changed.
 */
interface ShapeKey { kind: MaskKind; strokes: BrushStroke[]; geometry: number[]; feather: number }
const shapeKey = (mask: Mask): ShapeKey => ({ kind: mask.kind, strokes: mask.strokes, geometry: mask.geometry, feather: mask.feather });
const sameShape = (a: ShapeKey | null, b: ShapeKey | null): boolean =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.strokes === b.strokes && a.geometry === b.geometry && a.feather === b.feather);
const rendered: Array<ShapeKey | null> = Array.from({ length: MAX_MASKS }, () => null);

/** Brings the mask texture in line with the layers: the mask of the layer at index i lives in channel i. */
function syncMasks(): void {
  if (!renderer) return;
  const { layers } = state();
  for (let channel = 0; channel < MAX_MASKS; channel++) {
    const mask: Mask | undefined = layers[channel]?.mask ?? undefined;
    const key = mask ? shapeKey(mask) : null;
    if (sameShape(rendered[channel], key)) continue;
    renderer.masks.rebuild(channel, mask);
    rendered[channel] = key;
  }
  const index = layers.findIndex((layer) => layer.id === selectedLayer().id);
  renderer.setMaskOverlay(maskEditing() && showMaskOverlay && layers[index]?.mask ? index : -1);
}

/*
 * Noise reduction and sharpening are cached passes over the whole photo (the render graph), so they are not
 * run on every slider step: a change waits until the sliders rest, and the old result stays on screen until
 * the new one is ready. Only the passes that changed are computed again.
 */
const NO_PASSES = '';
/** Describes which layers have noise reduction or sharpening on, and with what settings. */
const passKey = (s: EditState): string => s.layers
  .filter((layer) => layer.kind === 'image' && (!isNeutralDenoise(layer.edit.denoise) || !isNeutralSharpen(layer.edit.sharpen)))
  .map(({ id, edit: { denoise: d, sharpen: h } }) => `${id}=${isNeutralDenoise(d) ? 'off' : `${d.luminance}|${d.detail}|${d.color}`}#${isNeutralSharpen(h) ? 'off' : `${h.amount}|${h.radius}|${h.masking}`}`)
  .join(';');
let appliedPasses = NO_PASSES;
let passTimer = 0;
let passRun: Promise<void> = Promise.resolve();
const setPassStatus = (text: string): void => { denoisePanel.setStatus(text); sharpenPanel.setStatus(text); };

function schedulePasses(): void {
  const wanted = passKey(state());
  window.clearTimeout(passTimer);
  if (!renderer || !view.hasImage || wanted === appliedPasses) { if (wanted === appliedPasses) setPassStatus(''); return; }
  setPassStatus('The photo will update when you stop moving the sliders…');
  passTimer = window.setTimeout(() => { passRun = runPasses(); }, 350);
}

async function runPasses(): Promise<void> {
  if (!renderer) return;
  const wanted = passKey(state());
  if (wanted === appliedPasses) return;
  setPassStatus('Processing…');
  try {
    if (await renderer.setLayerPasses(state().layers)) {
      appliedPasses = wanted;
      setPassStatus(wanted === NO_PASSES ? '' : 'Applied.');
      render();
      updateHistogram();
    } // otherwise a newer request or another photo replaced this pass, and that one reports its own status
  } catch (error) {
    console.error(error);
    setPassStatus('This GPU could not run this step.');
    say('Noise reduction or sharpening failed. Details are in the console.', 6000);
  }
}

/** Waits until the photo shows the current noise reduction and sharpening, so an export includes them. */
async function settlePasses(): Promise<void> {
  window.clearTimeout(passTimer);
  await passRun;
  if (passKey(state()) !== appliedPasses) await runPasses();
}

/** Brings the sliders, curve, HSL, noise reduction and sharpening panels in line with the selected layer. */
function syncLook(): void {
  const layer = selectedLayer();
  const { edit } = layer;
  panel.sync(edit.params);
  curveEditor.render(edit.curve);
  hslPanel.render(edit.hsl);
  denoisePanel.render(edit.denoise);
  sharpenPanel.render(edit.sharpen);
  // An adjustment layer has no picture of its own to clean or sharpen, it works on whatever is below it.
  el('denoiseGroup').hidden = layer.kind === 'adjustment';
  el('sharpenGroup').hidden = layer.kind === 'adjustment';
}

function renderMasksPanel(): void {
  masksPanel.render({ layer: selectedLayer(), editing: maskEditing(), overlay: showMaskOverlay, brush });
}

/** Updates everything that depends on which layer is selected, which is not part of the history. */
function refreshSelection(): void {
  const layer = selectedLayer();
  selectedLayerId = layer.id;
  el('editTitle').textContent = isBaseLayer(layer) ? 'Edit' : `Edit: ${layer.name}`;
  el('resetAll').textContent = isBaseLayer(layer) ? 'Reset all' : 'Reset layer';
  canvas.classList.toggle('tool', maskEditing());
  if (!maskEditing()) el('brushCursor').hidden = true;
  renderMasksPanel();
  renderLayersPanel();
  syncMasks();
  syncLook();
  render();
}

/**
 * Shows the crop of the current edit. The view is refitted only when the crop itself changed, so
 * moving a slider does not reset the zoom. The frame is left alone while the crop tool is on.
 */
let frameKey = '';
function syncFrame(): void {
  if (!view.hasImage || cropTool?.active) return;
  const crop = state().crop ? fitCrop(state().crop as Crop, view.sourceWidth, view.sourceHeight) : null;
  const key = JSON.stringify(crop);
  if (key === frameKey) return;
  frameKey = key;
  view.setFrame(crop);
}

function onStateChanged(): void {
  syncFrame();
  if (!state().layers.some((layer) => layer.id === selectedLayerId)) { selectedLayerId = BASE_LAYER_ID; } // undo, import or deletion removed it
  syncLayers();
  historyPanel.update(editHistory.list, editHistory.position);
  el<HTMLButtonElement>('undo').disabled = !editHistory.canUndo;
  el<HTMLButtonElement>('redo').disabled = !editHistory.canRedo;
  refreshSelection();
  updateHistogram();
  scheduleSave();
  schedulePasses();
}

function applyState(next: EditState, label: string, key?: string): void {
  editHistory.push(label, next, key);
  dirty = true;
  onStateChanged();
}
function updateLayer(id: string, change: (layer: Layer) => Layer, label: string, key?: string): void {
  applyState({ ...state(), layers: state().layers.map((layer) => (layer.id === id ? change(layer) : layer)) }, label, key && `layer:${id}:${key}`);
}
/** Edits the selected layer's sliders, curve, HSL, noise reduction or sharpening. */
function editSelected(change: (edit: LayerEdit) => LayerEdit, label: string, key?: string): void {
  const layer = selectedLayer();
  updateLayer(layer.id, (l) => ({ ...l, edit: change(l.edit) }), isBaseLayer(layer) ? label : `${layer.name}: ${label}`, key);
}
function updateMask(layerId: string, change: (mask: Mask) => Mask, label: string, key?: string): void {
  updateLayer(layerId, (layer) => (layer.mask ? { ...layer, mask: change(layer.mask) } : layer), label, key);
}
function undo(): void { if (!cropTool?.active && editHistory.undo()) { dirty = true; onStateChanged(); } }
function redo(): void { if (!cropTool?.active && editHistory.redo()) { dirty = true; onStateChanged(); } }

el('resetAll').addEventListener('click', () => {
  const layer = selectedLayer();
  updateLayer(layer.id, (l) => ({ ...l, edit: defaultLayerEdit() }), isBaseLayer(layer) ? 'Reset all' : `Reset ${layer.name}`);
});
el('undo').addEventListener('click', undo);
el('redo').addEventListener('click', redo);

/* Presets */
const presetsPanel = createPresetsPanel(el('presets'), {
  apply: (preset) => editSelected((edit) => ({ ...edit, params: preset.params }), `Preset: ${preset.name}`),
  save: (name) => { void saveCurrentPreset(name); },
  remove: (preset) => { void removePreset(preset.id); },
});
async function refreshPresets(): Promise<void> { presetsPanel.render(await listPresets()); }
async function saveCurrentPreset(name: string): Promise<void> {
  try { await savePreset(name, selectedLayer().edit.params); await refreshPresets(); say(`Saved preset “${name}”.`); }
  catch { say('Could not save the preset in this browser.'); }
}
async function removePreset(id: string): Promise<void> {
  try { await deletePreset(id); await refreshPresets(); } catch { say('Could not delete the preset.'); }
}

/* Export and import of edits as a small JSON file */
el('exportEdits').addEventListener('click', () => {
  download(new Blob([serializeState(state())], { type: 'application/json' }), `${imageName}.rawit.json`);
});
const importInput = el<HTMLInputElement>('importFile');
el('importEdits').addEventListener('click', () => importInput.click());
importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (!file) return;
  const imported = parseState(await file.text());
  if (imported) applyState(imported, 'Imported edits');
  else say('That file is not a RAWit edit file.');
});

/* Layers */
/** Pictures that could not be loaded from storage, so they are not tried again. */
const missingPictures = new Set<string>();
/** Pictures that are being restored from storage right now, by picture id. */
const loadingPictures = new Map<string, Promise<void>>();

/** Gives the renderer the layer stack, and starts restoring pictures it does not have yet (after a reload or an undo). */
function syncLayers(): void {
  if (!renderer) return;
  const { layers } = state();
  renderer.setLayers(layers);
  for (const layer of layers) {
    const pictureId = layer.imageId;
    if (!pictureId || showsPhoto(layer)) continue;
    if (renderer.hasLayerImage(pictureId) || loadingPictures.has(pictureId) || missingPictures.has(pictureId)) continue;
    loadingPictures.set(pictureId, restorePicture(pictureId).finally(() => loadingPictures.delete(pictureId)));
  }
}

/** Decodes a RAW file and keeps it on the GPU as the picture of a layer. */
async function decodeRawPicture(source: Blob, pictureId: string): Promise<{ width: number; height: number }> {
  if (!renderer) throw new Error('No renderer.');
  const bytes = new Uint8Array(await source.arrayBuffer());
  const { width, height } = await uploadRaw(renderer, await decodeRawAuto(bytes), pictureId);
  return { width, height };
}

async function restorePicture(pictureId: string): Promise<void> {
  const photo = imageId;
  if (!photo || !renderer) return;
  try {
    const blob = await loadLayerImage(photo, pictureId);
    if (!blob) throw new Error('The picture is not in storage.');
    if (blob.type === RAW_LAYER_TYPE) {
      await decodeRawPicture(blob, pictureId);
      if (photo !== imageId) { renderer.releaseLayerImages(usedImages(state().layers)); return; }
      render();
      updateHistogram();
      renderLayersPanel();
      return;
    }
    const { bitmap } = await decodeLayerImage(blob, renderer.maxTextureSize);
    if (!renderer || photo !== imageId) { bitmap.close(); return; }
    renderer.setLayerImage(pictureId, bitmap);
    bitmap.close();
    render();
    updateHistogram();
  } catch (error) {
    console.warn('[RAWit] Could not restore a layer picture.', error);
    missingPictures.add(pictureId);
  }
  renderLayersPanel();
}

function renderLayersPanel(): void {
  const { layers } = state();
  const missing = new Set(layers.filter((layer) => hasPicture(layer) && !showsPhoto(layer) && layer.imageId !== null && missingPictures.has(layer.imageId)).map((layer) => layer.id));
  layersPanel.render({ layers, selectedId: selectedLayer().id, missing });
}

function addLayer(layer: Layer, label: string): void {
  selectedLayerId = layer.id;
  applyState({ ...state(), layers: [...state().layers, layer] }, label);
}

function addAdjustmentLayer(): void {
  if (!view.hasImage) { say('Open a photo first.'); return; }
  if (state().layers.length >= MAX_LAYERS) { say(`You can use up to ${MAX_LAYERS} layers per photo.`); return; }
  const count = state().layers.filter((layer) => layer.kind === 'adjustment').length + 1;
  const layer = createAdjustmentLayer(`Adjustment ${count}`);
  addLayer(layer, `Add layer: ${layer.name}`);
}

async function addImageLayer(file: File): Promise<void> {
  if (!renderer || !view.hasImage || !imageId) { say('Open a photo first.'); return; }
  if (state().layers.length >= MAX_LAYERS) { say(`You can use up to ${MAX_LAYERS} layers per photo.`); return; }
  const photo = imageId;
  try {
    const pictureId = newImageId();
    let width: number;
    let height: number;
    if (isRawFile(file.name)) {
      say('Decoding the RAW file for the new layer…', 20000);
      ({ width, height } = await decodeRawPicture(file, pictureId));
      el('msg').style.display = 'none';
      if (photo !== imageId) { renderer.releaseLayerImages(usedImages(state().layers)); return; } // another photo was opened meanwhile
      layerBlobs.set(pictureId, asRawLayerBlob(file));
      void saveLayerImage(photo, pictureId, asRawLayerBlob(file));
    } else {
      const decoded = await decodeLayerImage(file, renderer.maxTextureSize);
      ({ width, height } = decoded);
      if (photo !== imageId) { decoded.bitmap.close(); return; } // another photo was opened while the picture was read
      renderer.setLayerImage(pictureId, decoded.bitmap);
      decoded.bitmap.close();
      layerBlobs.set(pictureId, file);
      void saveLayerImage(photo, pictureId, file);
    }
    const layer = createImageLayer(file.name.replace(/\.[^.]+$/, '') || 'Layer', pictureId, width / height, view.sourceWidth, view.sourceHeight);
    addLayer(layer, `Add layer: ${layer.name}`);
  } catch (error) {
    console.error(error);
    say('Could not read that file. Try a JPG, PNG, WebP or RAW file.', 6000);
  }
}

const layersPanel = createLayersPanel(el('layers'), {
  addImage: (file) => { void addImageLayer(file); },
  addAdjustment: addAdjustmentLayer,
  select: (id) => { selectedLayerId = id; refreshSelection(); },
  remove: (id) => {
    const layer = state().layers.find((l) => l.id === id);
    if (!layer || isBaseLayer(layer)) return;
    if (selectedLayerId === id) selectedLayerId = BASE_LAYER_ID;
    applyState({ ...state(), layers: state().layers.filter((l) => l.id !== id) }, `Delete layer: ${layer.name}`);
  },
  move: (id, direction) => {
    const moved = moveLayer(state().layers, id, direction);
    if (moved !== state().layers) applyState({ ...state(), layers: [...moved] }, `Move layer ${direction > 0 ? 'up' : 'down'}`);
  },
  duplicate: (id) => {
    const copied = duplicateLayer(state().layers, id);
    if (copied === state().layers) return;
    const index = state().layers.findIndex((l) => l.id === id);
    selectedLayerId = copied[index + 1].id;
    applyState({ ...state(), layers: [...copied] }, `Duplicate layer: ${copied[index + 1].name}`);
  },
  toggle: (id) => {
    const layer = state().layers.find((l) => l.id === id);
    if (layer) updateLayer(id, (l) => ({ ...l, visible: !l.visible }), `${layer.visible ? 'Hide' : 'Show'} layer: ${layer.name}`);
  },
  rename: (id, name) => updateLayer(id, (l) => ({ ...l, name }), 'Rename layer'),
  update: (id, change, label, key) => updateLayer(id, (l) => ({ ...l, ...change }), label, key),
  fit: (id) => updateLayer(id, (l) => {
    if (!l.imageId) return l;
    const fitted = createImageLayer(l.name, l.imageId, l.aspect, view.sourceWidth, view.sourceHeight);
    return { ...l, cx: fitted.cx, cy: fitted.cy, scale: fitted.scale, angle: 0 };
  }, 'Fit layer to photo'),
});

/* The mask of the selected layer */
const masksPanel = createMasksPanel(el('masks'), {
  add: (kind) => {
    const layer = selectedLayer();
    if (layer.mask) return;
    const geometry = kind === 'linear' ? [0.5, 0.35, 0.5, 0.65] : kind === 'radial' ? [0.5, 0.5, 0.3, 0.3] : [];
    updateLayer(layer.id, (l) => ({ ...l, mask: createMask(kind, `${KIND_LABEL[kind]} mask`, geometry) }), `${layer.name}: add ${KIND_LABEL[kind].toLowerCase()} mask`);
  },
  remove: () => {
    const layer = selectedLayer();
    updateLayer(layer.id, (l) => ({ ...l, mask: null }), `${layer.name}: delete mask`);
  },
  update: (change) => {
    const layer = selectedLayer();
    const what = Object.keys(change)[0];
    updateMask(layer.id, (m) => ({ ...m, ...change }), `${layer.name}: mask ${what}`, `mask:${what}`);
  },
  clear: () => {
    const layer = selectedLayer();
    updateMask(layer.id, (m) => ({ ...m, strokes: [] }), `${layer.name}: clear strokes`);
  },
  overlay: (on) => { showMaskOverlay = on; refreshSelection(); },
  brush: (change) => { Object.assign(brush, change); renderMasksPanel(); },
});

/** The tool that paints strokes and draws gradients on the photo while a mask is selected. */
const maskTool: CanvasTool | null = renderer
  ? createMaskTool({
    view,
    atlas: renderer.masks,
    selected: () => {
      const mask = selectedMask();
      return maskEditing() && mask ? { mask, channel: state().layers.findIndex((layer) => layer.id === selectedLayer().id) } : null;
    },
    brush: () => ({ ...brush }),
    onStroke: (channel, stroke) => {
      const layer = state().layers[channel] as Layer | undefined;
      if (!layer?.mask) return;
      const next: Mask = { ...layer.mask, strokes: [...layer.mask.strokes, stroke] };
      rendered[channel] = shapeKey(next); // the stroke is already painted, so the channel needs no redraw
      updateMask(layer.id, () => next, `${layer.name}: mask ${stroke.erase ? 'erase' : 'brush stroke'}`);
    },
    onGradient: (channel, geometry) => {
      const layer = state().layers[channel] as Layer | undefined;
      if (!layer?.mask) return;
      const next: Mask = { ...layer.mask, geometry };
      rendered[channel] = shapeKey(next);
      updateMask(layer.id, () => next, `${layer.name}: mask gradient`);
    },
    onPreview: render,
  })
  : null;

/* Crop and straighten. The tool keeps a draft and hands over the result when Done is pressed. */
const cropButton = el('crop');
const cropTool: CropTool | null = renderer
  ? createCropTool({
    view,
    onPreview: render,
    onEditing: (on) => {
      renderer.showOutside = on;
      cropButton.setAttribute('aria-pressed', String(on));
    },
    onDone: (crop) => {
      frameKey = ''; // the view still shows the editing frame, so it must be refitted
      applyState({ ...state(), crop }, crop ? 'Crop' : 'Reset crop');
    },
    onCancel: () => {
      frameKey = '';
      syncFrame();
      render();
    },
  })
  : null;

function toggleCrop(): void {
  if (!cropTool) return;
  if (cropTool.active) { cropTool.commit(); return; }
  if (!view.hasImage) { say('Open a photo first.'); return; }
  cropTool.start(state().crop);
}
cropButton.addEventListener('click', toggleCrop);

/* Opening photos */
interface PhotoInfo {
  name: string;
  width: number;
  height: number;
  textureWidth: number;
  textureHeight: number;
  /** Extra detail for the status bar, such as "RAW, decoded in 2.1 s". */
  label?: string;
}

/** Makes the image already uploaded to the renderer the current one: view and status bar. */
function showPhoto(photo: PhotoInfo): void {
  if (!renderer) return;
  cropTool?.cancel(); // a new photo ends cropping of the old one
  view.resize(canvas.clientWidth, canvas.clientHeight);
  view.setImage(photo.width, photo.height);
  appliedPasses = NO_PASSES; // a new image texture has no passes applied yet
  frameKey = ''; // the new photo starts without a crop until its edits are restored
  if (renderer.masks.resize(photo.width, photo.height)) rendered.fill(null); // a resized atlas starts empty
  el('empty').style.display = 'none';
  const megapixels = ((photo.width * photo.height) / 1e6).toFixed(1);
  el('info').textContent = `${photo.name}, ${photo.width}×${photo.height} px (${megapixels} MP)${photo.label ? `, ${photo.label}` : ''}`;
  el('tex').textContent = photo.textureWidth !== photo.width
    ? `Texture ${photo.textureWidth}×${photo.textureHeight} (downscaled to the ${renderer.maxTextureSize} px GPU limit)`
    : `Texture ${photo.textureWidth}×${photo.textureHeight}, GPU limit ${renderer.maxTextureSize} px`;
}

/** Switches editing to this photo: restores its saved edits or starts a fresh history. */
async function beginEditing(id: string, name: string): Promise<void> {
  imageId = id;
  imageName = name.replace(/\.[^.]+$/, '');
  selectedLayerId = BASE_LAYER_ID;
  missingPictures.clear();
  layerBlobs.clear();
  loadingPictures.clear();
  renderer?.releaseLayerImages(new Set()); // the pictures belong to the photo that is replaced
  const saved = await loadEdits(id);
  if (saved) editHistory.restore(saved);
  else editHistory.reset(defaultState());
  dirty = editHistory.canUndo; // a photo opened with earlier edits counts as having work that is not in a file
  const kept = new Set(editHistory.snapshot().entries.flatMap((entry) => [...usedImages(entry.state.layers)]));
  void pruneLayerImages(id, kept); // pictures that no history entry uses any more
}

/** Remembers the photo so a reload can bring it back together with its edits. */
function remember(id: string, name: string, blob?: Blob): void {
  if (blob) void saveSession({ id, name, blob, lastModified: blob instanceof File ? blob.lastModified : Date.now() });
  else if (id === TEST_IMAGE_ID) void saveSession({ id, name, blob: null, lastModified: 0 });
}

/**
 * Decodes an image the browser understands. EXIF orientation is applied, and images above the GPU
 * texture limit are downscaled (the export renders at that limit too).
 */
async function decodeBitmap(source: ImageBitmapSource): Promise<{ bitmap: ImageBitmap; width: number; height: number }> {
  if (!renderer) throw new Error('No renderer.');
  const options: ImageBitmapOptions = { imageOrientation: 'from-image', premultiplyAlpha: 'none' };
  const bitmap = await createImageBitmap(source, options);
  const { width, height } = bitmap;
  const largest = Math.max(width, height);
  if (largest <= renderer.maxTextureSize) return { bitmap, width, height };
  const scale = renderer.maxTextureSize / largest;
  const small = await createImageBitmap(bitmap, {
    ...options,
    resizeWidth: Math.floor(width * scale),
    resizeHeight: Math.floor(height * scale),
    resizeQuality: 'high',
  });
  bitmap.close();
  return { bitmap: small, width, height };
}

/** Loads a JPG, PNG or WebP file (or a canvas). */
async function load(source: ImageBitmapSource, name: string, id: string, blob?: Blob): Promise<void> {
  if (!renderer) return;
  try {
    el('info').textContent = 'Loading…';
    const { bitmap, width, height } = await decodeBitmap(source);
    const textureWidth = bitmap.width;
    const textureHeight = bitmap.height;
    renderer.setImage(bitmap);
    bitmap.close();

    showRawInfo(null);
    showPhoto({ name, width, height, textureWidth, textureHeight });
    const original = blob ?? (source instanceof Blob ? source : null);
    currentPhoto = { blob: original, name, lastModified: original instanceof File ? original.lastModified : 0 };
    await beginEditing(id, name);
    remember(id, name, blob);
    onStateChanged();
  } catch (error) {
    if (!view.hasImage) el('info').textContent = 'No photo';
    say('Could not decode this file.');
    console.error(error);
  }
}

/**
 * Loads a RAW file in two steps: the embedded JPEG preview appears almost at once, then it is
 * replaced by the full 16-bit decode from LibRaw as soon as that finishes.
 */
async function loadRaw(file: File, id: string, save: boolean): Promise<void> {
  if (!renderer) return;
  const name = file.name;
  let editing: Promise<void> | null = null;
  const startEditing = (): Promise<void> => (editing ??= beginEditing(id, name));
  let previewShown = false;
  let fullShown = false;

  try {
    el('info').textContent = 'Reading RAW…';
    const bytes = new Uint8Array(await file.arrayBuffer());
    const previewStarts = findJpegStarts(bytes); // must run before the decoder takes over the buffer
    const decoding = decodeRawAuto(bytes);

    const preview = extractEmbeddedPreview(file, previewStarts).then(async (bitmap) => {
      if (!bitmap) return;
      if (fullShown) { bitmap.close(); return; }
      renderer.setImage(bitmap);
      showPhoto({
        name, width: bitmap.width, height: bitmap.height, textureWidth: bitmap.width, textureHeight: bitmap.height,
        label: 'embedded preview, decoding RAW…',
      });
      bitmap.close();
      previewShown = true;
      await startEditing();
      onStateChanged();
    }).catch((error: unknown) => console.warn('[RAWit] Could not show the embedded preview.', error));

    const decoded = await decoding;
    fullShown = true;
    await preview; // make sure the preview step is finished before replacing its texture
    const raw = await uploadRaw(renderer, decoded);
    showPhoto({
      name, width: raw.width, height: raw.height, textureWidth: raw.width, textureHeight: raw.height,
      label: `RAW, ${raw.pipeline} pipeline, decoded in ${raw.seconds.toFixed(1)} s`,
    });
    showRawInfo(raw.info, [
      ['Size', `${raw.width} × ${raw.height}`],
      ['Pipeline', raw.pipeline === 'RAWit' ? 'RAWit shaders' : 'LibRaw (fallback)'],
      ['Decoded in', `${raw.seconds.toFixed(1)} s`],
    ]);
    currentPhoto = { blob: file, name, lastModified: file.lastModified };
    await startEditing();
    if (save) remember(id, name, file);
    onStateChanged();
  } catch (error) {
    console.error(error);
    if (previewShown) {
      el('info').textContent = `${name}, embedded preview only`;
      say('Could not decode the full RAW data, so the embedded preview is shown. Details are in the console.', 7000);
    } else {
      if (!view.hasImage) el('info').textContent = 'No photo';
      say('Could not decode this RAW file. Details are in the console.', 7000);
    }
  }
}

/**
 * Opens photos one at a time. When another one is chosen while one is still loading (stepping quickly through
 * the library), only the latest choice is opened after the current one finishes, the ones in between are skipped.
 */
let opening = false;
let nextFile: File | null = null;
async function drainOpenQueue(): Promise<void> {
  opening = true;
  try {
    while (nextFile) {
      const file = nextFile;
      nextFile = null;
      if (isRawFile(file.name)) await loadRaw(file, fileId(file), true);
      else await load(file, file.name, fileId(file), file);
    }
  } finally {
    opening = false;
  }
}
function openFile(file: File): void {
  library.select(fileId(file));
  nextFile = file;
  if (!opening) void drainOpenQueue();
}

/* The library: opened from several files or a folder. One file just opens. */
const libraryPanel = el('library');
const library = createLibraryPanel(libraryPanel, openFile);
function showLibrary(show: boolean): void {
  libraryPanel.hidden = !show;
  el('app').classList.toggle('library-open', show);
  el('libraryBtn').setAttribute('aria-pressed', String(show));
}
/** Saves the photo, the whole edit history and the pictures of layers as one project file. */
async function saveProject(): Promise<boolean> {
  if (!view.hasImage || !imageId || !currentPhoto) { say('Open a photo first.'); return false; }
  const photoId = imageId;
  const history = editHistory.snapshot();
  const wanted = new Set(history.entries.flatMap((entry) => [...usedImages(entry.state.layers)]));
  const pictures: Array<{ id: string; blob: Blob }> = [];
  let missing = 0;
  for (const id of wanted) {
    const blob = layerBlobs.get(id) ?? (await loadLayerImage(photoId, id));
    if (blob) pictures.push({ id, blob }); else missing++;
  }
  const project = writeProject({ name: currentPhoto.name, lastModified: currentPhoto.lastModified, photo: currentPhoto.blob, history, pictures });
  download(project, `${imageName}.rawit`);
  dirty = false;
  say(missing > 0
    ? `Project saved, but ${missing} layer picture${missing > 1 ? 's' : ''} could not be read from this browser and ${missing > 1 ? 'are' : 'is'} missing.`
    : 'Project saved. Open the .rawit file with Open photos to continue.', missing > 0 ? 9000 : 5000);
  return true;
}
el('saveProject').addEventListener('click', () => { void saveProject(); });

/** Brings a project file back: its edits and layer pictures go to browser storage, then the photo opens like any other. */
async function openProject(file: File): Promise<void> {
  const project = await readProject(file);
  if (!project) { say('That file is not a RAWit project, or it is damaged.', 6000); return; }
  const photo = project.photo ? new File([project.photo], project.name, { type: project.photo.type, lastModified: project.lastModified }) : null;
  const id = photo ? fileId(photo) : TEST_IMAGE_ID;
  window.clearTimeout(saveTimer); // a pending save of the photo that is open now must not overwrite what the project brings
  for (const picture of project.pictures) await saveLayerImage(id, picture.id, picture.blob);
  await saveEdits(id, project.history);
  if (photo) openFile(photo);
  else void load(makeTestImage(), 'Test image', TEST_IMAGE_ID);
}

/** Asks before work that is not in a project file is replaced. Resolves to false when the person cancels. */
async function confirmReplace(opening: 'photo' | 'project'): Promise<boolean> {
  if (!dirty || !view.hasImage) return true;
  const choice = await askReplace(imageName, opening);
  if (choice === 'cancel') return false;
  if (choice === 'save') return saveProject();
  return true;
}

async function openFiles(files: Iterable<File>): Promise<void> {
  const list = Array.from(files);
  const project = list.find((file) => isProjectFile(file.name));
  const photos = project ? [] : photosIn(list);
  if (!project && photos.length === 0) { say('No photos found. RAWit opens JPG, PNG, WebP and RAW files, and .rawit projects.'); return; }
  if (!(await confirmReplace(project ? 'project' : 'photo'))) return;
  if (project) { await openProject(project); return; }
  if (photos.length > 1) { library.setItems(photos); showLibrary(true); }
  openFile(photos[0]);
}
el('libraryBtn').addEventListener('click', () => showLibrary(libraryPanel.hidden === true));
el('libraryClose').addEventListener('click', () => showLibrary(false));

/** The magnifier follows the mouse over the photo. It steps aside while cropping or painting a mask. */
const magnifier = renderer
  ? createMagnifier({ renderer, view, canvas, blocked: () => (cropTool?.active ?? false) || maskEditing() })
  : null;

/** Brings back the last photo and its edits after a reload. */
async function restoreSession(): Promise<void> {
  const session = await loadSession();
  if (!session) return;
  if (session.blob) {
    const file = new File([session.blob], session.name, { type: session.blob.type, lastModified: session.lastModified });
    if (isRawFile(file.name)) await loadRaw(file, session.id, false);
    else await load(file, session.name, session.id);
  } else if (session.id === TEST_IMAGE_ID) {
    await load(makeTestImage(), session.name, TEST_IMAGE_ID);
  }
}

const compare = createCompare(() => view.hasImage, render);
/** Drags the selected picture layer, when it has no mask to paint on. */
const layerTool: CanvasTool | null = renderer
  ? createLayerTool({
    view,
    canvas,
    selected: () => {
      const layer = selectedLayer();
      return layer.kind === 'image' && !showsPhoto(layer) && !layer.mask && !(cropTool?.active ?? false) ? layer : null;
    },
    onChange: (placement, what) => {
      const layer = selectedLayer();
      updateLayer(layer.id, (l) => ({ ...l, ...placement }), `${what} layer: ${layer.name}`, `drag-${what}`);
    },
  })
  : null;
attachViewportControls(canvas, view, render, () => (maskTool?.active() ? maskTool : layerTool));

/* Toolbar buttons and keyboard shortcuts */
const actions = {
  fit: () => view.fit(),
  actual: () => view.zoomTo100(),
  zin: () => view.zoomAt(1.25, view.width / 2, view.height / 2),
  zout: () => view.zoomAt(0.8, view.width / 2, view.height / 2),
};
type ActionName = keyof typeof actions;
for (const name of Object.keys(actions) as ActionName[]) {
  el(name).addEventListener('click', () => { actions[name](); render(); });
}
const shortcuts: Record<string, ActionName> = { '0': 'fit', '1': 'actual', '+': 'zin', '=': 'zin', '-': 'zout' };

function toggleClipping(): void {
  if (!view.hasImage) return;
  showClipping = !showClipping;
  el('clipping').setAttribute('aria-pressed', String(showClipping));
  render();
}
el('clipping').addEventListener('click', toggleClipping);
el('before').addEventListener('click', () => compare.toggle('before'));
el('split').addEventListener('click', () => compare.toggle('split'));
const help = el<HTMLDialogElement>('help');
el('helpBtn').addEventListener('click', () => help.showModal());

/* Export the photo at full or reduced size */
const exportDialog = createExportDialog(async (request, onProgress, signal) => {
  if (!renderer) return;
  await settlePasses();
  await Promise.all(loadingPictures.values()); // layer pictures that are still being restored
  const blob = await exportToBlob(renderer, view, request, onProgress, signal);
  download(blob, `${request.name}.${request.format === 'jpeg' ? 'jpg' : 'png'}`);
});
function openExport(): void {
  if (!renderer || !view.hasImage) { say('Open a photo first.'); return; }
  if (cropTool?.active) { say('Finish cropping first (Enter), then export.'); return; }
  exportDialog.open({
    name: `${imageName}-edited`,
    width: view.imageWidth,
    height: view.imageHeight,
    maxEdge: Math.min(Math.max(view.imageWidth, view.imageHeight), renderer.maxTextureSize),
  });
}
el('export').addEventListener('click', openExport);

window.addEventListener('keydown', (e) => {
  // Text and number fields keep their own typing and undo behavior; sliders do not.
  const typing = e.target instanceof HTMLInputElement && e.target.type !== 'range';
  if (typing || e.altKey || document.querySelector('dialog[open]')) return;
  const key = e.key.toLowerCase();
  if (cropTool?.active) {
    // While cropping only these keys work: the rest would edit a photo that is shown turned.
    if (key === 'enter') { e.preventDefault(); cropTool.commit(); }
    else if (key === 'escape') cropTool.cancel();
    else if (key === 'c' && !e.ctrlKey && !e.metaKey) cropTool.commit();
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (key === 'y') { e.preventDefault(); redo(); }
    else if (key === 'e') { e.preventDefault(); openExport(); }
    else if (key === 's') { e.preventDefault(); void saveProject(); }
    return;
  }
  if (key === '\\') compare.toggle('before');
  else if (key === 'y') compare.toggle('split');
  else if (key === 'j') toggleClipping();
  else if (key === 'c') toggleCrop();
  else if (key === 'm') magnifier?.toggle();
  else if (key === 'g') showLibrary(libraryPanel.hidden === true);
  else if ((key === 'arrowleft' || key === 'arrowright') && library.size > 0 && (e.target === document.body || e.target === canvas || (e.target instanceof HTMLElement && libraryPanel.contains(e.target)))) {
    const file = library.neighbor(key === 'arrowleft' ? -1 : 1);
    if (file) { e.preventDefault(); openFile(file); }
  }
  else if (key === 'o') { showMaskOverlay = !showMaskOverlay; refreshSelection(); }
  else if (key === '[' || key === ']') { brush.size = clamp(brush.size * (key === ']' ? 1.18 : 1 / 1.18), 0.002, 0.5); renderMasksPanel(); }
  else if (key === 'e' && maskEditing() && selectedMask()?.kind === 'brush') { brush.erase = !brush.erase; renderMasksPanel(); }
  else if (key === '?') help.showModal();
  else if (shortcuts[key]) { actions[shortcuts[key]](); render(); }
});

/* Loading: file picker, drag and drop, test image */
const fileInput = el<HTMLInputElement>('file');
// RAW files have no common MIME type, so the picker needs their extensions spelled out.
fileInput.accept = ['image/*', '.rawit', ...RAW_EXTENSIONS.map((extension) => `.${extension}`)].join(',');
el('open').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files) void openFiles(Array.from(fileInput.files));
  fileInput.value = '';
});
const folderInput = el<HTMLInputElement>('folderInput');
el('openFolder').addEventListener('click', () => folderInput.click());
folderInput.addEventListener('change', () => {
  if (folderInput.files) void openFiles(Array.from(folderInput.files));
  folderInput.value = '';
});
el('test').addEventListener('click', () => void load(makeTestImage(), 'Test image', TEST_IMAGE_ID));
window.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('over'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) stage.classList.remove('over'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('over');
  if (e.dataTransfer?.files.length) void openFiles(Array.from(e.dataTransfer.files));
});

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  say('WebGL context lost. Reload the page.', 8000);
});

onResize();
onStateChanged();
void refreshPresets();
void restoreSession();

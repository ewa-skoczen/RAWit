import './style.css';
import { buildLocalAdjustments } from './core/local-adjustments';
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
import { SLIDERS, defaultParams, type EditParams, type ParamKey } from './state/edit-params';
import { fitCrop, type Crop } from './state/crop';
import { buildLut, defaultCurve, isDefaultCurve } from './state/curve';
import { defaultHsl, hslUniform, isDefaultHsl } from './state/hsl';
import { defaultState, parseState, serializeState, type EditState } from './state/edit-state';
import { MAX_MASKS, createMask, moveMask, type BrushStroke, type Mask, type MaskKind } from './state/masks';
import { loadEdits, loadSession, saveEdits, saveSession } from './state/persistence';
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

/* Masks: which one is selected, whether its overlay is shown, and the brush the next stroke will use. */
let selectedMaskId: string | null = null;
let showMaskOverlay = true;
const brush: BrushSettings = { size: 0.05, hardness: 0.5, flow: 1, erase: false };
const selectedMask = (): Mask | undefined => state().masks.find((mask) => mask.id === selectedMaskId);
const KIND_LABEL: Record<MaskKind, string> = { brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient' };
const MASK_HIDDEN: ReadonlySet<ParamKey> = new Set<ParamKey>(['vignette']); // a vignette is not local
const NONE_HIDDEN: ReadonlySet<ParamKey> = new Set<ParamKey>();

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
    renderer.draw(view, state().params, compare.split, showClipping);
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
    histogram.draw(renderer.readHistogram(view, state().params));
  });
}

/* Edit state: every change goes through applyState so history, UI and storage stay in sync. */
const labels = new Map(SLIDERS.map((slider) => [slider.key, slider.label] as const));
const panel = createPanel(el('controls'), (key: ParamKey, value: number) => {
  const mask = selectedMask();
  const label = labels.get(key) ?? key;
  // With a mask selected the sliders edit that mask's offsets instead of the global edit.
  if (mask) updateMask(mask.id, (m) => ({ ...m, delta: { ...m.delta, [key]: value } }), `${mask.name}: ${label}`, `${mask.id}:${key}`);
  else applyParams({ ...state().params, [key]: value }, label, key);
});
// With a mask selected the curve and HSL panels edit that mask, like the sliders do.
const curveEditor = createCurveEditor(el('curve'), (curve, label, key) => {
  const mask = selectedMask();
  if (mask) updateMask(mask.id, (m) => ({ ...m, curve }), `${mask.name}: ${label}`, key && `${mask.id}:${key}`);
  else applyState({ ...state(), curve }, label, key);
});
const hslPanel = createHslPanel(el('hsl'), (hsl, label, key) => {
  const mask = selectedMask();
  if (mask) updateMask(mask.id, (m) => ({ ...m, hsl }), `${mask.name}: ${label}`, key && `${mask.id}:${key}`);
  else applyState({ ...state(), hsl }, label, key);
});
const denoisePanel = createDenoisePanel(el('denoise'), (denoise, label, key) => applyState({ ...state(), denoise }, label, key));
const sharpenPanel = createSharpenPanel(el('sharpen'), (sharpen, label, key) => applyState({ ...state(), sharpen }, label, key));
const historyPanel = createHistoryPanel(el('history'), (index) => {
  editHistory.jump(index);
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

/** Brings the mask texture and the shader's local adjustments in line with the edit state. */
function syncMasks(): void {
  if (!renderer) return;
  const { masks } = state();
  for (let channel = 0; channel < MAX_MASKS; channel++) {
    const mask: Mask | undefined = masks[channel];
    const key = mask ? shapeKey(mask) : null;
    if (sameShape(rendered[channel], key)) continue;
    renderer.masks.rebuild(channel, mask);
    rendered[channel] = key;
  }
  const overlay = showMaskOverlay ? masks.findIndex((mask) => mask.id === selectedMaskId) : -1;
  renderer.setLocalAdjustments(buildLocalAdjustments(masks, overlay));
}

/*
 * Noise reduction and sharpening are cached passes over the whole photo (the render graph), so they are not
 * run on every slider step: a change waits until the sliders rest, and the old result stays on screen until
 * the new one is ready. Only the passes that changed are computed again.
 */
const OFF = 'off';
const passKey = (s: EditState): string => {
  const { denoise: d, sharpen: h } = s;
  return `${isNeutralDenoise(d) ? OFF : `${d.luminance}|${d.detail}|${d.color}`}#${isNeutralSharpen(h) ? OFF : `${h.amount}|${h.radius}|${h.masking}`}`;
};
const NO_PASSES = passKey(defaultState());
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
  const { denoise, sharpen } = state();
  const wanted = passKey(state());
  if (wanted === appliedPasses) return;
  setPassStatus('Processing…');
  try {
    if (await renderer.setPasses({ denoise, sharpen })) {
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

/** Brings the tone curve and HSL panels and the shader in line with the edit state. */
function syncLook(): void {
  const { curve, hsl } = state();
  const mask = selectedMask();
  curveEditor.render(mask ? mask.curve : curve);
  hslPanel.render(mask ? mask.hsl : hsl);
  denoisePanel.render(state().denoise);
  sharpenPanel.render(state().sharpen);
  // Noise reduction and sharpening belong to the whole photo.
  el('denoiseGroup').hidden = mask !== undefined;
  el('sharpenGroup').hidden = mask !== undefined;
  renderer?.setCurve(isDefaultCurve(curve) ? null : buildLut(curve));
  renderer?.setHsl(isDefaultHsl(hsl) ? null : hslUniform(hsl));
}

function renderMasksPanel(): void {
  masksPanel.render({ masks: state().masks, selectedId: selectedMask()?.id ?? null, overlay: showMaskOverlay, brush });
}

/** Updates everything that depends on which mask is selected, which is not part of the history. */
function refreshSelection(): void {
  const mask = selectedMask();
  panel.sync(mask ? mask.delta : state().params);
  panel.setHidden(mask ? MASK_HIDDEN : NONE_HIDDEN);
  el('editTitle').textContent = mask ? mask.name : 'Edit';
  el('resetAll').textContent = mask ? 'Reset mask' : 'Reset all';
  canvas.classList.toggle('tool', mask !== undefined);
  if (!mask) el('brushCursor').hidden = true;
  renderMasksPanel();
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
  if (selectedMaskId && !selectedMask()) selectedMaskId = null; // undo, import or deletion removed it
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
  onStateChanged();
}
function applyParams(params: EditParams, label: string, key?: string): void {
  applyState({ ...state(), params }, label, key);
}
function updateMask(id: string, change: (mask: Mask) => Mask, label: string, key?: string): void {
  applyState({ ...state(), masks: state().masks.map((mask) => (mask.id === id ? change(mask) : mask)) }, label, key);
}
function undo(): void { if (!cropTool?.active && editHistory.undo()) onStateChanged(); }
function redo(): void { if (!cropTool?.active && editHistory.redo()) onStateChanged(); }

el('resetAll').addEventListener('click', () => {
  const mask = selectedMask();
  if (mask) updateMask(mask.id, (m) => ({ ...m, delta: defaultParams(), curve: defaultCurve(), hsl: defaultHsl() }), `Reset ${mask.name}`);
  else applyParams(defaultParams(), 'Reset all');
});
el('undo').addEventListener('click', undo);
el('redo').addEventListener('click', redo);

/* Presets */
const presetsPanel = createPresetsPanel(el('presets'), {
  apply: (preset) => applyParams(preset.params, `Preset: ${preset.name}`),
  save: (name) => { void saveCurrentPreset(name); },
  remove: (preset) => { void removePreset(preset.id); },
});
async function refreshPresets(): Promise<void> { presetsPanel.render(await listPresets()); }
async function saveCurrentPreset(name: string): Promise<void> {
  try { await savePreset(name, state().params); await refreshPresets(); say(`Saved preset “${name}”.`); }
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

/* Masks */
function addMask(kind: MaskKind): void {
  const { masks } = state();
  if (masks.length >= MAX_MASKS) { say(`You can use up to ${MAX_MASKS} masks per photo.`); return; }
  const count = masks.filter((mask) => mask.kind === kind).length + 1;
  const geometry = kind === 'linear' ? [0.5, 0.35, 0.5, 0.65] : kind === 'radial' ? [0.5, 0.5, 0.3, 0.3] : [];
  const mask = createMask(kind, `${KIND_LABEL[kind]} ${count}`, geometry);
  selectedMaskId = mask.id;
  applyState({ ...state(), masks: [...masks, mask] }, `Add ${mask.name}`);
}

function removeMask(id: string): void {
  const mask = state().masks.find((m) => m.id === id);
  if (!mask) return;
  applyState({ ...state(), masks: state().masks.filter((m) => m.id !== id) }, `Delete ${mask.name}`);
}

const masksPanel = createMasksPanel(el('masks'), {
  add: addMask,
  select: (id) => { selectedMaskId = id; refreshSelection(); },
  remove: removeMask,
  move: (id, direction) => {
    const mask = state().masks.find((m) => m.id === id);
    const moved = moveMask(state().masks, id, direction);
    if (mask && moved !== state().masks) applyState({ ...state(), masks: [...moved] }, `Move ${mask.name} ${direction < 0 ? 'up' : 'down'}`);
  },
  rename: (id, name) => {
    const mask = state().masks.find((m) => m.id === id);
    if (mask && name !== mask.name) updateMask(id, (m) => ({ ...m, name }), `Rename ${mask.name} to ${name}`);
  },
  update: (id, change) => {
    const mask = state().masks.find((m) => m.id === id);
    if (!mask) return;
    const what = Object.keys(change)[0];
    updateMask(id, (m) => ({ ...m, ...change }), `${mask.name}: ${what}`, `${id}:${what}`);
  },
  clear: (id) => {
    const mask = state().masks.find((m) => m.id === id);
    if (mask) updateMask(id, (m) => ({ ...m, strokes: [] }), `${mask.name}: clear strokes`);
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
      return mask ? { mask, channel: state().masks.indexOf(mask) } : null;
    },
    brush: () => ({ ...brush }),
    onStroke: (channel, stroke) => {
      const mask = state().masks[channel] as Mask | undefined;
      if (!mask) return;
      const next: Mask = { ...mask, strokes: [...mask.strokes, stroke] };
      rendered[channel] = shapeKey(next); // the stroke is already painted, so the channel needs no redraw
      updateMask(mask.id, () => next, `${mask.name}: ${stroke.erase ? 'erase' : 'brush stroke'}`);
    },
    onGradient: (channel, geometry) => {
      const mask = state().masks[channel] as Mask | undefined;
      if (!mask) return;
      const next: Mask = { ...mask, geometry };
      rendered[channel] = shapeKey(next);
      updateMask(mask.id, () => next, `${mask.name}: gradient`);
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
  if (selectedMaskId) { selectedMaskId = null; refreshSelection(); }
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
  selectedMaskId = null;
  const saved = await loadEdits(id);
  if (saved) editHistory.restore(saved);
  else editHistory.reset(defaultState());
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
function openFiles(files: Iterable<File>): void {
  const photos = photosIn(files);
  if (photos.length === 0) { say('No photos found. RAWit opens JPG, PNG, WebP and RAW files.'); return; }
  if (photos.length > 1) { library.setItems(photos); showLibrary(true); }
  openFile(photos[0]);
}
el('libraryBtn').addEventListener('click', () => showLibrary(libraryPanel.hidden === true));
el('libraryClose').addEventListener('click', () => showLibrary(false));

/** The magnifier follows the mouse over the photo. It steps aside while cropping or painting a mask. */
const magnifier = renderer
  ? createMagnifier({ renderer, view, canvas, params: () => state().params, blocked: () => (cropTool?.active ?? false) || selectedMaskId !== null })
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
attachViewportControls(canvas, view, render, () => maskTool);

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
  const blob = await exportToBlob(renderer, view, state().params, request, onProgress, signal);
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
  else if (key === 'escape' && selectedMaskId) { selectedMaskId = null; refreshSelection(); }
  else if (key === '[' || key === ']') { brush.size = clamp(brush.size * (key === ']' ? 1.18 : 1 / 1.18), 0.002, 0.5); renderMasksPanel(); }
  else if (key === 'e' && selectedMask()?.kind === 'brush') { brush.erase = !brush.erase; renderMasksPanel(); }
  else if (key === '?') help.showModal();
  else if (shortcuts[key]) { actions[shortcuts[key]](); render(); }
});

/* Loading: file picker, drag and drop, test image */
const fileInput = el<HTMLInputElement>('file');
// RAW files have no common MIME type, so the picker needs their extensions spelled out.
fileInput.accept = ['image/*', ...RAW_EXTENSIONS.map((extension) => `.${extension}`)].join(',');
el('open').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files) openFiles(Array.from(fileInput.files));
  fileInput.value = '';
});
const folderInput = el<HTMLInputElement>('folderInput');
el('openFolder').addEventListener('click', () => folderInput.click());
folderInput.addEventListener('change', () => {
  if (folderInput.files) openFiles(Array.from(folderInput.files));
  folderInput.value = '';
});
el('test').addEventListener('click', () => void load(makeTestImage(), 'Test image', TEST_IMAGE_ID));
window.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('over'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) stage.classList.remove('over'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('over');
  if (e.dataTransfer?.files.length) openFiles(Array.from(e.dataTransfer.files));
});

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  say('WebGL context lost. Reload the page.', 8000);
});

onResize();
onStateChanged();
void refreshPresets();
void restoreSession();

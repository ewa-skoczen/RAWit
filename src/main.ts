import './style.css';
import { Renderer } from './core/renderer';
import { View } from './core/view';
import { exportToBlob } from './export/export-image';
import { download } from './lib/download';
import { el } from './lib/dom';
import { makeTestImage } from './lib/test-image';
import { extractEmbeddedPreview, findJpegStarts } from './raw/embedded-preview';
import { RAW_EXTENSIONS, isRawFile } from './raw/is-raw';
import { decodeRawAuto, uploadRaw } from './raw/load-raw';
import { EditHistory } from './state/edit-history';
import { SLIDERS, defaultParams, type EditParams, type ParamKey } from './state/edit-params';
import { loadEdits, loadSession, saveEdits, saveSession } from './state/persistence';
import { deletePreset, listPresets, savePreset } from './state/presets';
import { parseEdit, serializeEdit } from './state/serialize';
import { createCompare } from './ui/compare';
import { createExportDialog } from './ui/export-dialog';
import { createHistogramView } from './ui/histogram';
import { createHistoryPanel } from './ui/history-panel';
import { createPanel } from './ui/panel';
import { createPresetsPanel } from './ui/presets';
import { showRawInfo } from './ui/raw-info';
import { attachViewportControls } from './ui/viewport-controls';

const TEST_IMAGE_ID = 'test-image';
const fileId = (file: File): string => `${file.name}:${file.size}:${file.lastModified}`;

const canvas = el<HTMLCanvasElement>('gl');
const stage = el('stage');
const view = new View();
const editHistory = new EditHistory<EditParams>(defaultParams());
let imageId: string | null = null;
let imageName = 'photo';
let showClipping = false;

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
    renderer.draw(view, editHistory.current, compare.split, showClipping);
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
    histogram.draw(renderer.readHistogram(view, editHistory.current));
  });
}

/* Edit state: every change goes through applyParams so history, UI and storage stay in sync. */
const labels = new Map(SLIDERS.map((slider) => [slider.key, slider.label] as const));
const panel = createPanel(el('controls'), (key: ParamKey, value: number) => {
  applyParams({ ...editHistory.current, [key]: value }, labels.get(key) ?? key, key);
});
const historyPanel = createHistoryPanel(el('history'), (index) => {
  editHistory.jump(index);
  onParamsChanged();
});

let saveTimer: number | undefined;
function scheduleSave(): void {
  if (!imageId) return;
  const id = imageId;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { void saveEdits(id, editHistory.snapshot()); }, 400);
}

function onParamsChanged(): void {
  panel.sync(editHistory.current);
  historyPanel.update(editHistory.list, editHistory.position);
  el<HTMLButtonElement>('undo').disabled = !editHistory.canUndo;
  el<HTMLButtonElement>('redo').disabled = !editHistory.canRedo;
  render();
  updateHistogram();
  scheduleSave();
}

function applyParams(next: EditParams, label: string, key?: string): void {
  editHistory.push(label, next, key);
  onParamsChanged();
}
function undo(): void { if (editHistory.undo()) onParamsChanged(); }
function redo(): void { if (editHistory.redo()) onParamsChanged(); }

el('resetAll').addEventListener('click', () => applyParams(defaultParams(), 'Reset all'));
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
  try { await savePreset(name, editHistory.current); await refreshPresets(); say(`Saved preset “${name}”.`); }
  catch { say('Could not save the preset in this browser.'); }
}
async function removePreset(id: string): Promise<void> {
  try { await deletePreset(id); await refreshPresets(); } catch { say('Could not delete the preset.'); }
}

/* Export and import of edits as a small JSON file */
el('exportEdits').addEventListener('click', () => {
  download(new Blob([serializeEdit(editHistory.current)], { type: 'application/json' }), `${imageName}.rawit.json`);
});
const importInput = el<HTMLInputElement>('importFile');
el('importEdits').addEventListener('click', () => importInput.click());
importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (!file) return;
  const params = parseEdit(await file.text());
  if (params) applyParams(params, 'Imported edits');
  else say('That file is not a RAWit edit file.');
});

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
  view.resize(canvas.clientWidth, canvas.clientHeight);
  view.setImage(photo.width, photo.height);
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
  const saved = await loadEdits(id);
  if (saved) editHistory.restore(saved);
  else editHistory.reset(defaultParams());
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
    onParamsChanged();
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
      onParamsChanged();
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
    onParamsChanged();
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

function openFile(file: File): void {
  if (isRawFile(file.name)) void loadRaw(file, fileId(file), true);
  else void load(file, file.name, fileId(file), file);
}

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
attachViewportControls(canvas, view, render);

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
  const blob = await exportToBlob(renderer, view, editHistory.current, request, onProgress, signal);
  download(blob, `${request.name}.${request.format === 'jpeg' ? 'jpg' : 'png'}`);
});
function openExport(): void {
  if (!renderer || !view.hasImage) { say('Open a photo first.'); return; }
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
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (key === 'y') { e.preventDefault(); redo(); }
    else if (key === 'e') { e.preventDefault(); openExport(); }
    return;
  }
  if (key === '\\') compare.toggle('before');
  else if (key === 'y') compare.toggle('split');
  else if (key === 'j') toggleClipping();
  else if (key === '?') help.showModal();
  else if (shortcuts[key]) { actions[shortcuts[key]](); render(); }
});

/* Loading: file picker, drag and drop, test image */
const fileInput = el<HTMLInputElement>('file');
// RAW files have no common MIME type, so the picker needs their extensions spelled out.
fileInput.accept = ['image/*', ...RAW_EXTENSIONS.map((extension) => `.${extension}`)].join(',');
el('open').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) openFile(file);
  fileInput.value = '';
});
el('test').addEventListener('click', () => void load(makeTestImage(), 'Test image', TEST_IMAGE_ID));
window.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('over'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) stage.classList.remove('over'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('over');
  const file = e.dataTransfer?.files[0];
  if (file) openFile(file);
});

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  say('WebGL context lost. Reload the page.', 8000);
});

onResize();
onParamsChanged();
void refreshPresets();
void restoreSession();

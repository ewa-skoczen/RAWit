import './style.css';
import { Renderer } from './core/renderer';
import { View } from './core/view';
import { el } from './lib/dom';
import { makeTestImage } from './lib/test-image';
import { EditHistory } from './state/edit-history';
import { SLIDERS, defaultParams, type EditParams, type ParamKey } from './state/edit-params';
import { loadEdits, loadSession, saveEdits, saveSession } from './state/persistence';
import { deletePreset, listPresets, savePreset } from './state/presets';
import { parseEdit, serializeEdit } from './state/serialize';
import { createCompare } from './ui/compare';
import { createHistogramView } from './ui/histogram';
import { createHistoryPanel } from './ui/history-panel';
import { createPanel } from './ui/panel';
import { createPresetsPanel } from './ui/presets';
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
  const url = URL.createObjectURL(new Blob([serializeEdit(editHistory.current)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${imageName}.rawit.json`;
  link.click();
  URL.revokeObjectURL(url);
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

/**
 * Loads a file or canvas. EXIF orientation is applied, and images above the GPU
 * texture limit are downscaled (full-quality tiling arrives with export in stage 6).
 * Edits are restored by image id, so reopening the same file brings its history back.
 */
async function load(source: ImageBitmapSource, name: string, id: string, blob?: Blob): Promise<void> {
  if (!renderer) return;
  try {
    el('info').textContent = 'Loading…';
    const options: ImageBitmapOptions = { imageOrientation: 'from-image', premultiplyAlpha: 'none' };
    let bitmap = await createImageBitmap(source, options);
    const { width, height } = bitmap;
    const largest = Math.max(width, height);
    if (largest > renderer.maxTextureSize) {
      const scale = renderer.maxTextureSize / largest;
      const small = await createImageBitmap(bitmap, {
        ...options,
        resizeWidth: Math.floor(width * scale),
        resizeHeight: Math.floor(height * scale),
        resizeQuality: 'high',
      });
      bitmap.close();
      bitmap = small;
    }
    const textureWidth = bitmap.width;
    const textureHeight = bitmap.height;
    renderer.setImage(bitmap);
    bitmap.close();

    view.resize(canvas.clientWidth, canvas.clientHeight);
    view.setImage(width, height);
    imageId = id;
    imageName = name.replace(/\.[^.]+$/, '');
    const saved = await loadEdits(id);
    if (saved) editHistory.restore(saved);
    else editHistory.reset(defaultParams());

    el('empty').style.display = 'none';
    el('info').textContent = `${name}, ${width}×${height} px (${((width * height) / 1e6).toFixed(1)} MP)`;
    el('tex').textContent = textureWidth !== width
      ? `Texture ${textureWidth}×${textureHeight} (downscaled to the ${renderer.maxTextureSize} px GPU limit)`
      : `Texture ${textureWidth}×${textureHeight}, GPU limit ${renderer.maxTextureSize} px`;
    if (blob) void saveSession({ id, name, blob, lastModified: blob instanceof File ? blob.lastModified : Date.now() });
    else if (id === TEST_IMAGE_ID) void saveSession({ id, name, blob: null, lastModified: 0 });
    onParamsChanged();
  } catch (error) {
    if (!view.hasImage) el('info').textContent = 'No photo';
    say('Could not decode this file. Browsers can’t read RAW formats, that comes in stage 7.');
    console.error(error);
  }
}
const openFile = (file: File): void => { void load(file, file.name, fileId(file), file); };

/** Brings back the last photo and its edits after a reload. */
async function restoreSession(): Promise<void> {
  const session = await loadSession();
  if (!session) return;
  if (session.blob) {
    const file = new File([session.blob], session.name, { type: session.blob.type, lastModified: session.lastModified });
    await load(file, session.name, session.id);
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

window.addEventListener('keydown', (e) => {
  // Text and number fields keep their own typing and undo behavior; sliders do not.
  const typing = e.target instanceof HTMLInputElement && e.target.type !== 'range';
  if (typing || help.open || e.altKey) return;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (key === 'y') { e.preventDefault(); redo(); }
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

import './style.css';
import { Renderer } from './core/renderer';
import { View } from './core/view';
import { el } from './lib/dom';
import { makeTestImage } from './lib/test-image';
import { defaultParams, type EditParams, type ParamKey } from './state/edit-params';
import { createCompare } from './ui/compare';
import { createHistogramView } from './ui/histogram';
import { createPanel } from './ui/panel';
import { attachViewportControls } from './ui/viewport-controls';

const canvas = el<HTMLCanvasElement>('gl');
const stage = el('stage');
const view = new View();
let params: EditParams = defaultParams();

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
    renderer.draw(view, params, compare.split, showClipping);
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

const histogramCanvas = el<HTMLCanvasElement>('histogram');
const histogram = createHistogramView(histogramCanvas);
new ResizeObserver(() => histogram.redraw()).observe(histogramCanvas);
let showClipping = false;

/** The histogram depends on the image and the edits only, so it is not recomputed on pan or zoom. */
let histogramQueued = false;
function updateHistogram(): void {
  if (!renderer || histogramQueued) return;
  histogramQueued = true;
  requestAnimationFrame(() => {
    histogramQueued = false;
    histogram.draw(renderer.readHistogram(view, params));
  });
}

const panel = createPanel(el('controls'), (key: ParamKey, value: number) => {
  params = { ...params, [key]: value };
  panel.sync(params);
  render();
  updateHistogram();
});
function resetAll(): void {
  params = defaultParams();
  panel.sync(params);
  render();
  updateHistogram();
}
el('resetAll').addEventListener('click', resetAll);
panel.sync(params);

/**
 * Loads a file or canvas. EXIF orientation is applied, and images above the GPU
 * texture limit are downscaled (full-quality tiling arrives with export in stage 6).
 */
async function load(source: ImageBitmapSource, name: string): Promise<void> {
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

    resetAll();
    view.resize(canvas.clientWidth, canvas.clientHeight);
    view.setImage(width, height);
    el('empty').style.display = 'none';
    el('info').textContent = `${name}, ${width}×${height} px (${((width * height) / 1e6).toFixed(1)} MP)`;
    el('tex').textContent = textureWidth !== width
      ? `Texture ${textureWidth}×${textureHeight} (downscaled to the ${renderer.maxTextureSize} px GPU limit)`
      : `Texture ${textureWidth}×${textureHeight}, GPU limit ${renderer.maxTextureSize} px`;
    render();
  } catch (error) {
    if (!view.hasImage) el('info').textContent = 'No photo';
    say('Could not decode this file. Browsers can’t read RAW formats, that comes in stage 7.');
    console.error(error);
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
const help = el<HTMLDialogElement>('help');
el('before').addEventListener('click', () => compare.toggle('before'));
el('split').addEventListener('click', () => compare.toggle('split'));
el('helpBtn').addEventListener('click', () => help.showModal());
window.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement && e.target.type !== 'range';
  if (e.ctrlKey || e.metaKey || e.altKey || typing || help.open) return;
  const key = e.key.toLowerCase();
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
  if (file) void load(file, file.name);
  fileInput.value = '';
});
el('test').addEventListener('click', () => void load(makeTestImage(), 'Test image'));
window.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('over'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) stage.classList.remove('over'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('over');
  const file = e.dataTransfer?.files[0];
  if (file) void load(file, file.name);
});

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  say('WebGL context lost. Reload the page.', 8000);
});

onResize();

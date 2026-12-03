import type { Renderer } from '../core/renderer';
import type { View } from '../core/view';
import { el } from '../lib/dom';
import type { EditParams } from '../state/edit-params';

/** Edge of the magnifier on screen, in CSS pixels. */
const SIZE = 240;
/** Distance between the cursor and the magnifier, so the magnifier never hides what is being inspected. */
const GAP = 28;

export interface MagnifierOptions {
  renderer: Renderer;
  view: View;
  canvas: HTMLCanvasElement;
  params: () => EditParams;
  /** True while something else owns the pointer (cropping, painting a mask). The magnifier stays out of the way. */
  blocked: () => boolean;
}

/**
 * A magnifier that follows the mouse over the photo and shows the pixels under the cursor at 100%, 200%
 * or 400%, with all edits applied. It reads the photo at full resolution whatever the zoom of the preview,
 * which makes it a quick way to judge sharpness. It is drawn by the renderer, not scaled from the screen.
 */
export function createMagnifier(options: MagnifierOptions) {
  const { renderer, view, canvas } = options;
  const stage = el('stage');
  const box = el('magnifier');
  const picture = el<HTMLCanvasElement>('magnifierCanvas');
  const label = el('magnifierLabel');
  const button = el('magnifierBtn');
  const select = el<HTMLSelectElement>('magnifierZoom');
  const context = picture.getContext('2d');

  let on = false;
  let magnification = Number(select.value);
  let pointer: { x: number; y: number } | null = null;
  let queued = false;

  function hide(): void { box.hidden = true; }

  function update(): void {
    queued = false;
    if (!on || !pointer || !view.hasImage || options.blocked() || !context) { hide(); return; }
    const frame = view.screenToFrame(pointer.x, pointer.y);
    if (frame.x < 0 || frame.y < 0 || frame.x > view.imageWidth || frame.y > view.imageHeight) { hide(); return; }

    const dpr = window.devicePixelRatio || 1;
    const size = Math.round(SIZE * dpr);
    const pixels = renderer.readRegion(view, options.params(), frame.x, frame.y, magnification, size);
    if (!pixels) { hide(); return; }
    // Both sides are checked: a new canvas is 300 × 150, so a width of 300 alone does not mean it is ready.
    if (picture.width !== size || picture.height !== size) { picture.width = size; picture.height = size; }
    // readPixels returns the rows bottom to top, an image is stored top to bottom.
    const image = context.createImageData(size, size);
    const stride = size * 4;
    for (let row = 0; row < size; row++) {
      image.data.set(pixels.subarray(row * stride, (row + 1) * stride), (size - 1 - row) * stride);
    }
    context.putImageData(image, 0, 0);
    context.strokeStyle = 'rgba(255,255,255,0.85)';
    context.lineWidth = Math.max(1, dpr);
    const c = size / 2;
    const arm = 7 * dpr;
    context.beginPath();
    context.moveTo(c - arm, c); context.lineTo(c + arm, c);
    context.moveTo(c, c - arm); context.lineTo(c, c + arm);
    context.stroke();

    const room = stage.getBoundingClientRect();
    const x = pointer.x + GAP + SIZE > room.width ? pointer.x - GAP - SIZE : pointer.x + GAP;
    const y = pointer.y + GAP + SIZE > room.height ? pointer.y - GAP - SIZE : pointer.y + GAP;
    box.style.transform = `translate(${Math.max(0, x)}px, ${Math.max(0, y)}px)`;
    box.hidden = false;
  }

  function schedule(): void {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  }

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const rect = canvas.getBoundingClientRect();
    pointer = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (on) schedule();
  });
  canvas.addEventListener('pointerleave', () => { pointer = null; hide(); });

  function setOn(value: boolean): void {
    on = value;
    button.setAttribute('aria-pressed', String(on));
    select.hidden = !on;
    if (on) schedule(); else hide();
  }
  button.addEventListener('click', () => setOn(!on));
  select.addEventListener('change', () => {
    magnification = Number(select.value);
    label.textContent = `${select.value}00%`;
    schedule();
  });
  label.textContent = `${select.value}00%`;
  select.hidden = true;

  return {
    toggle(): void { setOn(!on); },
    /** Draw the magnifier again, for when the photo or the edit changed under a resting cursor. */
    refresh(): void { if (on && pointer) schedule(); },
  };
}

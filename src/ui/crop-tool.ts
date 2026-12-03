import type { View } from '../core/view';
import { el } from '../lib/dom';
import {
  editFrame, fineAngle, fitCrop, fullCrop, isFullFrame, isInside, longEdge, quarterTurn, quarterTurns, rotate,
  withAspect, withFineAngle, type Crop,
} from '../state/crop';

/** Shapes the crop box can be locked to. A token stays valid after the photo is turned, see `turnToken`. */
type Aspect = 'free' | 'original' | '1:1' | '4:5' | '5:4' | '3:2' | '2:3' | '16:9' | '9:16';

export interface CropToolOptions {
  view: View;
  /** Ask for a redraw of the preview. */
  onPreview: () => void;
  /** The tool starts or stops. While it is on, the preview shows the area around the turned photo. */
  onEditing: (on: boolean) => void;
  /** Done was pressed. null means the whole photo, not turned. */
  onDone: (crop: Crop | null) => void;
  onCancel: () => void;
}

export interface CropTool {
  readonly active: boolean;
  start(initial: Crop | null): void;
  commit(): void;
  cancel(): void;
  /** Draws the overlay. Call after every preview draw. */
  redraw(): void;
}

/** The crop box in the coordinates of the frame that shows the turned photo: center and half sizes, in photo pixels. */
interface Rect { x: number; y: number; hw: number; hh: number }
type Drag = { hx: number; hy: number; start: Rect; p0: { x: number; y: number } };

const MIN_SIZE = 24;   // smallest crop box side, in photo pixels
const HIT = 12;        // how close a pointer must be to an edge or corner to grab it, in CSS pixels
const HANDLE = 8;      // drawn size of a handle, in CSS pixels
const CURSORS: Record<string, string> = {
  '-1,-1': 'nwse-resize', '1,1': 'nwse-resize', '1,-1': 'nesw-resize', '-1,1': 'nesw-resize',
  '-1,0': 'ew-resize', '1,0': 'ew-resize', '0,-1': 'ns-resize', '0,1': 'ns-resize', '0,0': 'move',
};

const parseRatio = (aspect: Aspect): number | null => {
  const [a, b] = aspect.split(':').map(Number);
  return a && b ? a / b : null;
};
/** After a 90° turn a 3:2 box becomes 2:3, and so on. */
const turnToken = (aspect: Aspect): Aspect => {
  const [a, b] = aspect.split(':');
  return (b && a ? `${b}:${a}` : aspect) as Aspect;
};

/**
 * Interactive cropping. While it is on, the preview shows the whole photo turned by the straighten
 * angle and this tool draws the crop box over it. All changes are kept in a draft that goes into the
 * edit history only when Done is pressed, so dragging does not fill the history.
 */
export function createCropTool(options: CropToolOptions): CropTool {
  const { view } = options;
  const overlay = el<HTMLCanvasElement>('cropOverlay');
  const bar = el('cropBar');
  const aspectSelect = el<HTMLSelectElement>('cropAspect');
  const angleInput = el<HTMLInputElement>('cropAngle');
  const angleOut = el('cropAngleOut');
  const context = overlay.getContext('2d');

  let active = false;
  let draft: Crop = fullCrop(1, 1);
  let aspect: Aspect = 'free';
  let drag: Drag | null = null;

  const W = (): number => view.sourceWidth;
  const H = (): number => view.sourceHeight;
  const ratio = (): number | null => {
    if (aspect === 'original') return quarterTurns(draft.angle) % 2 === 1 ? H() / W() : W() / H();
    return parseRatio(aspect);
  };

  /* Conversions between the draft and the box on screen. The frame is centered on the photo and turned with it. */
  function rectOf(crop: Crop): Rect {
    const long = longEdge(W(), H());
    const o = rotate(crop.cx * W() - W() / 2, crop.cy * H() - H() / 2, crop.angle);
    return { x: view.imageWidth / 2 + o.x, y: view.imageHeight / 2 + o.y, hw: (crop.w * long) / 2, hh: (crop.h * long) / 2 };
  }
  function cropOf(rect: Rect): Crop {
    const long = longEdge(W(), H());
    const o = rotate(rect.x - view.imageWidth / 2, rect.y - view.imageHeight / 2, -draft.angle);
    return { cx: (W() / 2 + o.x) / W(), cy: (H() / 2 + o.y) / H(), w: (rect.hw * 2) / long, h: (rect.hh * 2) / long, angle: draft.angle };
  }
  const valid = (rect: Rect): boolean => isInside(cropOf(rect), W(), H());
  const lerp = (a: Rect, b: Rect, t: number): Rect => ({
    x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, hw: a.hw + (b.hw - a.hw) * t, hh: a.hh + (b.hh - a.hh) * t,
  });
  /** The part of the way from `from` (valid) to `to` that stays inside the photo. The valid boxes form a convex set, so bisection finds it. */
  function limit(from: Rect, to: Rect): Rect {
    if (valid(to)) return to;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (valid(lerp(from, to, mid))) lo = mid;
      else hi = mid;
    }
    return lerp(from, to, lo);
  }

  function resized(start: Rect, hx: number, hy: number, dx: number, dy: number, lock: number | null): Rect {
    let left = start.x - start.hw;
    let right = start.x + start.hw;
    let top = start.y - start.hh;
    let bottom = start.y + start.hh;
    if (hx < 0) left += dx; else if (hx > 0) right += dx;
    if (hy < 0) top += dy; else if (hy > 0) bottom += dy;
    let w = Math.max(MIN_SIZE, right - left);
    let h = Math.max(MIN_SIZE, bottom - top);
    if (lock) {
      if (hx !== 0 && hy !== 0) { if (w / lock > h) h = w / lock; else w = h * lock; }
      else if (hx !== 0) h = w / lock;
      else w = h * lock;
      if (w < MIN_SIZE) { w = MIN_SIZE; h = w / lock; }
      if (h < MIN_SIZE) { h = MIN_SIZE; w = h * lock; }
    }
    // The edge opposite to the dragged one stays where it was. An edge handle keeps the other axis centered.
    const x = hx < 0 ? start.x + start.hw - w / 2 : hx > 0 ? start.x - start.hw + w / 2 : start.x;
    const y = hy < 0 ? start.y + start.hh - h / 2 : hy > 0 ? start.y - start.hh + h / 2 : start.y;
    return { x, y, hw: w / 2, hh: h / 2 };
  }

  /** Updates the preview frame to the turned photo and the controls to the draft. */
  function applyDraft(): void {
    view.setFrame(editFrame(draft.angle, W(), H()));
    const fine = fineAngle(draft.angle);
    angleInput.value = String(fine);
    angleOut.textContent = `${fine.toFixed(1)}°`;
    aspectSelect.value = aspect;
    options.onPreview();
  }

  function setAspect(next: Aspect): void {
    aspect = next;
    const r = ratio();
    if (r) draft = withAspect(draft, r, W(), H());
    applyDraft();
  }

  /* Overlay drawing */
  function screenRect(rect: Rect): { l: number; t: number; r: number; b: number } {
    const a = view.frameToScreen(rect.x - rect.hw, rect.y - rect.hh);
    const b = view.frameToScreen(rect.x + rect.hw, rect.y + rect.hh);
    return { l: a.x, t: a.y, r: b.x, b: b.y };
  }

  function redraw(): void {
    if (!active || !context) return;
    const dpr = window.devicePixelRatio || 1;
    const width = overlay.clientWidth;
    const height = overlay.clientHeight;
    if (overlay.width !== Math.round(width * dpr) || overlay.height !== Math.round(height * dpr)) {
      overlay.width = Math.round(width * dpr);
      overlay.height = Math.round(height * dpr);
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    const { l, t, r, b } = screenRect(rectOf(draft));

    context.fillStyle = 'rgba(0,0,0,0.55)';
    context.fillRect(0, 0, width, t);
    context.fillRect(0, b, width, height - b);
    context.fillRect(0, t, l, b - t);
    context.fillRect(r, t, width - r, b - t);

    context.lineWidth = 1;
    context.strokeStyle = 'rgba(255,255,255,0.35)';
    context.beginPath();
    for (const f of [1 / 3, 2 / 3]) {
      context.moveTo(l + (r - l) * f, t); context.lineTo(l + (r - l) * f, b);
      context.moveTo(l, t + (b - t) * f); context.lineTo(r, t + (b - t) * f);
    }
    context.stroke();

    context.strokeStyle = '#fff';
    context.strokeRect(Math.round(l) + 0.5, Math.round(t) + 0.5, Math.round(r - l), Math.round(b - t));

    context.fillStyle = '#fff';
    context.strokeStyle = 'rgba(0,0,0,0.6)';
    for (const hy of [-1, 0, 1]) {
      for (const hx of [-1, 0, 1]) {
        if (hx === 0 && hy === 0) continue;
        const x = hx < 0 ? l : hx > 0 ? r : (l + r) / 2;
        const y = hy < 0 ? t : hy > 0 ? b : (t + b) / 2;
        context.fillRect(x - HANDLE / 2, y - HANDLE / 2, HANDLE, HANDLE);
        context.strokeRect(x - HANDLE / 2 + 0.5, y - HANDLE / 2 + 0.5, HANDLE - 1, HANDLE - 1);
      }
    }
  }

  /* Pointer interaction */
  const localPoint = (e: PointerEvent): { x: number; y: number } => {
    const box = overlay.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };

  function hitTest(p: { x: number; y: number }): { hx: number; hy: number } | null {
    const { l, t, r, b } = screenRect(rectOf(draft));
    const nearX = (x: number): boolean => Math.abs(p.x - x) <= HIT;
    const nearY = (y: number): boolean => Math.abs(p.y - y) <= HIT;
    const hx = nearX(l) ? -1 : nearX(r) ? 1 : 0;
    const hy = nearY(t) ? -1 : nearY(b) ? 1 : 0;
    const withinX = p.x > l - HIT && p.x < r + HIT;
    const withinY = p.y > t - HIT && p.y < b + HIT;
    if (hx !== 0 && hy !== 0) return { hx, hy };
    if (hx !== 0 && withinY) return { hx, hy: 0 };
    if (hy !== 0 && withinX) return { hx: 0, hy };
    if (p.x > l && p.x < r && p.y > t && p.y < b) return { hx: 0, hy: 0 };
    return null;
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (!active || e.button !== 0) return;
    const p = localPoint(e);
    const hit = hitTest(p);
    if (!hit) return;
    overlay.setPointerCapture(e.pointerId);
    const frame = view.screenToFrame(p.x, p.y);
    drag = { hx: hit.hx, hy: hit.hy, start: rectOf(draft), p0: frame };
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!active) return;
    const p = localPoint(e);
    if (!drag) {
      const hit = hitTest(p);
      overlay.style.cursor = hit ? CURSORS[`${hit.hx},${hit.hy}`] : 'default';
      return;
    }
    const frame = view.screenToFrame(p.x, p.y);
    const dx = frame.x - drag.p0.x;
    const dy = frame.y - drag.p0.y;
    const { hx, hy, start } = drag;
    const target: Rect = hx === 0 && hy === 0
      ? { ...start, x: start.x + dx, y: start.y + dy }
      : resized(start, hx, hy, dx, dy, ratio());
    draft = cropOf(limit(start, target));
    options.onPreview();
  });

  const release = (e: PointerEvent): void => {
    if (!drag) return;
    drag = null;
    if (overlay.hasPointerCapture(e.pointerId)) overlay.releasePointerCapture(e.pointerId);
  };
  overlay.addEventListener('pointerup', release);
  overlay.addEventListener('pointercancel', release);

  /* The bar can be dragged by its grip, for photos whose top handles it would cover. */
  const grip = el('cropGrip');
  const stage = el('stage');
  let barDrag: { dx: number; dy: number } | null = null;
  grip.addEventListener('pointerdown', (e) => {
    const box = bar.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();
    // Switch from the centered layout to explicit coordinates, keeping the bar where it is.
    bar.style.transform = 'none';
    bar.style.left = `${box.left - stageBox.left}px`;
    bar.style.top = `${box.top - stageBox.top}px`;
    barDrag = { dx: e.clientX - box.left, dy: e.clientY - box.top };
    grip.setPointerCapture(e.pointerId);
    bar.classList.add('moving');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!barDrag) return;
    const stageBox = stage.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - stageBox.left - barDrag.dx), Math.max(0, stageBox.width - bar.offsetWidth));
    const y = Math.min(Math.max(0, e.clientY - stageBox.top - barDrag.dy), Math.max(0, stageBox.height - bar.offsetHeight));
    bar.style.left = `${x}px`;
    bar.style.top = `${y}px`;
  });
  const endBarDrag = (): void => { barDrag = null; bar.classList.remove('moving'); };
  grip.addEventListener('pointerup', endBarDrag);
  grip.addEventListener('pointercancel', endBarDrag);

  /* Bar controls */
  aspectSelect.addEventListener('change', () => setAspect(aspectSelect.value as Aspect));

  angleInput.addEventListener('input', () => {
    draft = fitCrop(withFineAngle(draft, Number(angleInput.value)), W(), H());
    applyDraft();
  });
  angleInput.addEventListener('dblclick', () => {
    draft = fitCrop(withFineAngle(draft, 0), W(), H());
    applyDraft();
  });

  const turn = (direction: 1 | -1): void => {
    draft = quarterTurn(draft, direction);
    aspect = turnToken(aspect);
    applyDraft();
  };
  el('cropTurnLeft').addEventListener('click', () => turn(-1));
  el('cropTurnRight').addEventListener('click', () => turn(1));
  el('cropReset').addEventListener('click', () => {
    aspect = 'free';
    draft = fullCrop(W(), H());
    applyDraft();
  });
  el('cropDone').addEventListener('click', () => tool.commit());
  el('cropCancel').addEventListener('click', () => tool.cancel());

  function stop(): void {
    active = false;
    drag = null;
    bar.hidden = true;
    overlay.hidden = true;
    options.onEditing(false);
  }

  const tool: CropTool = {
    get active() { return active; },

    start(initial) {
      if (!view.hasImage) return;
      draft = initial ? fitCrop(initial, W(), H()) : fullCrop(W(), H());
      aspect = 'free';
      active = true;
      bar.hidden = false;
      overlay.hidden = false;
      options.onEditing(true);
      applyDraft();
    },

    commit() {
      if (!active) return;
      const result = isFullFrame(draft, W(), H()) ? null : draft;
      stop();
      options.onDone(result);
    },

    cancel() {
      if (!active) return;
      stop();
      options.onCancel();
    },

    redraw,
  };
  return tool;
}

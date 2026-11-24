import type { View } from '../core/view';

interface Point { x: number; y: number }
interface Gesture extends Point { distance: number }

/** Pan (mouse or one finger), pinch zoom (two fingers), wheel zoom and double-click toggle. */
export function attachViewportControls(canvas: HTMLCanvasElement, view: View, onChange: () => void): void {
  const pointers = new Map<number, Point>();
  let last: Gesture | null = null;

  const localPoint = (e: MouseEvent): Point => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /** Center and finger distance of the active pointers (distance is 0 for one pointer). */
  const currentGesture = (): Gesture => {
    const [a, b] = [...pointers.values()];
    if (!b) return { x: a.x, y: a.y, distance: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, localPoint(e));
    last = currentGesture();
    canvas.classList.add('drag');
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, localPoint(e));
    const now = currentGesture();
    if (last && now.distance && last.distance) view.zoomAt(now.distance / last.distance, now.x, now.y);
    if (last) view.pan(now.x - last.x, now.y - last.y);
    last = now;
    onChange();
  });

  const release = (e: PointerEvent): void => {
    pointers.delete(e.pointerId);
    last = pointers.size ? currentGesture() : null;
    if (!pointers.size) canvas.classList.remove('drag');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const lineHeight = e.deltaMode === 1 ? 16 : 1;
    const speed = e.ctrlKey ? 0.01 : 0.0015; // pinch on a trackpad arrives as ctrl + wheel
    const p = localPoint(e);
    view.zoomAt(Math.exp(-e.deltaY * lineHeight * speed), p.x, p.y);
    onChange();
  }, { passive: false });

  canvas.addEventListener('dblclick', (e) => {
    const p = localPoint(e);
    if (view.mode === 'fit') view.zoomTo100(p.x, p.y);
    else view.fit();
    onChange();
  });
}

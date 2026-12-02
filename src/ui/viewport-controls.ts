import type { View } from '../core/view';

interface Point { x: number; y: number }
interface Gesture extends Point { distance: number }

export interface ToolPoint extends Point {
  /** Pen pressure from 0 to 1. Mouse and touch report 1. */
  pressure: number;
}

/**
 * A tool that takes over a single-pointer drag on the photo (painting a mask, for example).
 * Two fingers, or Space held down, still pan and zoom.
 */
export interface CanvasTool {
  /** Whether the tool wants the pointer right now. */
  active(): boolean;
  down(point: ToolPoint): void;
  move(points: ToolPoint[]): void;
  up(): void;
  hover(point: ToolPoint): void;
  leave(): void;
}

/** Pan (mouse or one finger), pinch zoom (two fingers), wheel zoom and double-click toggle. */
export function attachViewportControls(
  canvas: HTMLCanvasElement,
  view: View,
  onChange: () => void,
  getTool: () => CanvasTool | null = () => null,
): void {
  const pointers = new Map<number, Point>();
  let last: Gesture | null = null;
  let toolDrag = false;
  let spaceHeld = false;

  const activeTool = (): CanvasTool | null => {
    const tool = getTool();
    return tool && tool.active() ? tool : null;
  };

  const localPoint = (e: MouseEvent): Point => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const toolPoint = (e: PointerEvent): ToolPoint => ({
    ...localPoint(e),
    pressure: e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 1,
  });

  /** Center and finger distance of the active pointers (distance is 0 for one pointer). */
  const currentGesture = (): Gesture => {
    const [a, b] = [...pointers.values()];
    if (!b) return { x: a.x, y: a.y, distance: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  // Space switches a tool off while it is held, so the photo can be panned mid-stroke-session.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && (e.target === canvas || e.target === document.body)) {
      spaceHeld = true;
      e.preventDefault();
    }
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceHeld = false; });
  window.addEventListener('blur', () => { spaceHeld = false; });

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true }); // keeps keyboard shortcuts (and Space) away from buttons
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, localPoint(e));
    const tool = activeTool();
    if (tool && !spaceHeld && e.button === 0 && pointers.size === 1) {
      toolDrag = true;
      tool.down(toolPoint(e));
      return;
    }
    if (toolDrag) { getTool()?.up(); toolDrag = false; } // a second finger turns the gesture into pan and zoom
    last = currentGesture();
    canvas.classList.add('drag');
  });

  canvas.addEventListener('pointermove', (e) => {
    const tool = activeTool();
    if (!pointers.has(e.pointerId)) { tool?.hover(toolPoint(e)); return; }
    pointers.set(e.pointerId, localPoint(e));
    if (toolDrag && tool) {
      const events = e.getCoalescedEvents();
      tool.move((events.length ? events : [e]).map(toolPoint));
      tool.hover(toolPoint(e));
      return;
    }
    const now = currentGesture();
    if (last && now.distance && last.distance) view.zoomAt(now.distance / last.distance, now.x, now.y);
    if (last) view.pan(now.x - last.x, now.y - last.y);
    last = now;
    onChange();
  });

  const release = (e: PointerEvent): void => {
    if (toolDrag) { getTool()?.up(); toolDrag = false; }
    pointers.delete(e.pointerId);
    last = pointers.size ? currentGesture() : null;
    if (!pointers.size) canvas.classList.remove('drag');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => getTool()?.leave());

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const lineHeight = e.deltaMode === 1 ? 16 : 1;
    const speed = e.ctrlKey ? 0.01 : 0.0015; // pinch on a trackpad arrives as ctrl + wheel
    const p = localPoint(e);
    view.zoomAt(Math.exp(-e.deltaY * lineHeight * speed), p.x, p.y);
    onChange();
  }, { passive: false });

  canvas.addEventListener('dblclick', (e) => {
    if (activeTool()) return; // a tool is using the pointer, double clicks would zoom in the middle of painting
    const p = localPoint(e);
    if (view.mode === 'fit') view.zoomTo100(p.x, p.y);
    else view.fit();
    onChange();
  });
}

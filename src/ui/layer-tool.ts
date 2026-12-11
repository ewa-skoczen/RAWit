import type { View } from '../core/view';
import { clamp } from '../lib/math';
import { SCALE_RANGE, type Layer } from '../state/layers';
import type { CanvasTool, ToolPoint } from './viewport-controls';

export type Placement = Pick<Layer, 'cx' | 'cy' | 'scale' | 'angle'>;

export interface LayerToolOptions {
  view: View;
  canvas: HTMLCanvasElement;
  /** The layer being placed: a picture layer other than the photo. Null while the tool has nothing to move. */
  selected: () => Layer | null;
  /** The placement changed while dragging, and `what` names the gesture for the history. */
  onChange: (placement: Placement, what: 'Move' | 'Scale' | 'Rotate') => void;
}

const wrap = (degrees: number): number => ((((degrees + 180) % 360) + 360) % 360) - 180;

/**
 * Moves a picture layer by dragging on the photo. Shift while dragging scales it around its center, and Alt
 * rotates it. Everything is measured in photo space, so it works the same with a cropped or turned photo.
 */
export function createLayerTool(options: LayerToolOptions): CanvasTool {
  const { view, canvas } = options;
  let shift = false;
  let alt = false;
  let drag: { start: Layer; x: number; y: number } | null = null;

  const track = (e: KeyboardEvent): void => { shift = e.shiftKey; alt = e.altKey; };
  window.addEventListener('keydown', track);
  window.addEventListener('keyup', track);
  window.addEventListener('blur', () => { shift = false; alt = false; });

  /** The pointer in photo pixels. */
  const photoPoint = (point: ToolPoint): { x: number; y: number } => {
    const n = view.toNormalized(point.x, point.y);
    return { x: n.x * view.sourceWidth, y: n.y * view.sourceHeight };
  };

  return {
    active: () => options.selected() !== null,

    down(point) {
      const layer = options.selected();
      if (!layer) return;
      drag = { start: layer, ...photoPoint(point) };
    },

    move(points) {
      const point = points[points.length - 1];
      if (!drag || !point) return;
      const { start } = drag;
      const now = photoPoint(point);
      const w = view.sourceWidth;
      const h = view.sourceHeight;
      const cx = start.cx * w;
      const cy = start.cy * h;
      if (shift) {
        const before = Math.hypot(drag.x - cx, drag.y - cy);
        const after = Math.hypot(now.x - cx, now.y - cy);
        if (before < 1) return;
        options.onChange({ cx: start.cx, cy: start.cy, angle: start.angle, scale: clamp(start.scale * (after / before), SCALE_RANGE.min, SCALE_RANGE.max) }, 'Scale');
      } else if (alt) {
        const turn = Math.atan2(now.y - cy, now.x - cx) - Math.atan2(drag.y - cy, drag.x - cx);
        options.onChange({ cx: start.cx, cy: start.cy, scale: start.scale, angle: wrap(start.angle + (turn * 180) / Math.PI) }, 'Rotate');
      } else {
        options.onChange({ cx: start.cx + (now.x - drag.x) / w, cy: start.cy + (now.y - drag.y) / h, scale: start.scale, angle: start.angle }, 'Move');
      }
    },

    up() { drag = null; },
    hover() { canvas.style.cursor = shift || alt ? 'crosshair' : 'move'; },
    leave() { canvas.style.cursor = ''; },
  };
}

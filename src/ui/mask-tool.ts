import { StrokePainter, type MaskAtlas } from '../core/mask-atlas';
import type { View } from '../core/view';
import { el } from '../lib/dom';
import { clamp } from '../lib/math';
import type { BrushStroke, Mask } from '../state/masks';
import type { CanvasTool, ToolPoint } from './viewport-controls';

export interface BrushSettings {
  /** Diameter as a fraction of the image's long edge. */
  size: number;
  hardness: number;
  flow: number;
  erase: boolean;
}

export interface MaskToolOptions {
  view: View;
  atlas: MaskAtlas;
  selected: () => { mask: Mask; channel: number } | null;
  brush: () => BrushSettings;
  /** A finished stroke. The pixels are already in the atlas, so only the edit state needs to learn about it. */
  onStroke: (channel: number, stroke: BrushStroke) => void;
  /** A gradient was drawn or redrawn. Same as above, the atlas already shows it. */
  onGradient: (channel: number, geometry: number[]) => void;
  /** Ask for a redraw of the preview. */
  onPreview: () => void;
}

const MIN_GRADIENT = 0.003; // normalized length below which a drag is treated as a click

/** Paints with the brush, or draws and redraws the selected gradient mask by dragging on the photo. */
export function createMaskTool(options: MaskToolOptions): CanvasTool {
  const { view, atlas } = options;
  const cursor = el('brushCursor');

  let channel = -1;
  let stroke: BrushStroke | null = null;
  let painter: StrokePainter | null = null;
  let gradient: { kind: 'linear' | 'radial'; start: { x: number; y: number }; feather: number } | null = null;
  let geometry: number[] | null = null;

  function addBrushPoint(point: ToolPoint): void {
    if (!stroke || !painter) return;
    const { x, y } = view.toNormalized(point.x, point.y);
    const nx = clamp(x, -0.5, 1.5);
    const ny = clamp(y, -0.5, 1.5);
    painter.add(nx, ny, point.pressure);
    stroke.points.push(nx, ny, point.pressure);
    options.onPreview();
  }

  function updateGradient(point: ToolPoint): void {
    if (!gradient) return;
    const end = view.toNormalized(point.x, point.y);
    let next: number[];
    let valid: boolean;
    if (gradient.kind === 'linear') {
      next = [gradient.start.x, gradient.start.y, end.x, end.y];
      valid = Math.hypot(end.x - gradient.start.x, end.y - gradient.start.y) > MIN_GRADIENT;
    } else {
      // Masks belong to the photo, not to the crop, so sizes are measured in photo pixels.
      const radius = Math.hypot((end.x - gradient.start.x) * view.sourceWidth, (end.y - gradient.start.y) * view.sourceHeight);
      next = [gradient.start.x, gradient.start.y, radius / view.sourceWidth, radius / view.sourceHeight];
      valid = radius / view.sourceWidth > MIN_GRADIENT;
    }
    if (!valid) return;
    geometry = next;
    atlas.bakeGradient(channel, gradient.kind, next, gradient.feather);
    options.onPreview();
  }

  return {
    active: () => options.selected() !== null,

    down(point) {
      const selection = options.selected();
      if (!selection) return;
      channel = selection.channel;
      if (selection.mask.kind === 'brush') {
        const brush = options.brush();
        stroke = { erase: brush.erase, size: brush.size, hardness: brush.hardness, flow: brush.flow, points: [] };
        painter = new StrokePainter(atlas, channel, stroke);
        addBrushPoint(point);
      } else {
        gradient = { kind: selection.mask.kind, start: view.toNormalized(point.x, point.y), feather: selection.mask.feather / 100 };
        geometry = null;
      }
    },

    move(points) {
      for (const point of points) {
        if (stroke) addBrushPoint(point);
        else updateGradient(point);
      }
    },

    up() {
      if (stroke && stroke.points.length > 0) options.onStroke(channel, stroke);
      else if (gradient && geometry) options.onGradient(channel, geometry);
      stroke = null;
      painter = null;
      gradient = null;
      geometry = null;
    },

    hover(point) {
      const selection = options.selected();
      if (!selection || selection.mask.kind !== 'brush') { cursor.hidden = true; return; }
      const diameter = Math.max(4, options.brush().size * Math.max(view.sourceWidth, view.sourceHeight) * view.zoom);
      cursor.hidden = false;
      cursor.style.width = `${diameter}px`;
      cursor.style.height = `${diameter}px`;
      cursor.style.transform = `translate(${point.x - diameter / 2}px, ${point.y - diameter / 2}px)`;
    },

    leave() { cursor.hidden = true; },
  };
}

import { clamp } from '../lib/math';

export type ViewMode = 'fit' | 'free';

/**
 * Viewport math, independent of WebGL.
 * zoom = CSS pixels per image pixel; (cx, cy) = the image point at the preview center.
 */
export class View {
  zoom = 1;
  cx = 0;
  cy = 0;
  width = 1;
  height = 1;
  imageWidth = 0;
  imageHeight = 0;
  mode: ViewMode = 'fit';

  get dpr(): number { return window.devicePixelRatio || 1; }
  get hasImage(): boolean { return this.imageWidth > 0; }
  get percent(): number { return Math.round(this.zoom * this.dpr * 100); }

  setImage(width: number, height: number): void {
    this.imageWidth = width;
    this.imageHeight = height;
    this.fit();
  }

  /** Called when the preview element changes size. Keeps "fit" mode fitted. */
  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    if (this.hasImage && this.mode === 'fit') this.fit();
  }

  fit(): void {
    this.zoom = this.fitZoom();
    this.cx = this.imageWidth / 2;
    this.cy = this.imageHeight / 2;
    this.mode = 'fit';
  }

  /** Zoom while keeping the image point under (mx, my) fixed on screen. */
  zoomAt(factor: number, mx: number, my: number): void {
    if (!this.hasImage) return;
    const next = clamp(this.zoom * factor, this.minZoom(), this.maxZoom());
    const px = this.cx + (mx - this.width / 2) / this.zoom;
    const py = this.cy + (my - this.height / 2) / this.zoom;
    this.zoom = next;
    this.cx = px - (mx - this.width / 2) / next;
    this.cy = py - (my - this.height / 2) / next;
    this.clampCenter();
    this.mode = 'free';
  }

  /** "100%" means one image pixel per physical screen pixel. */
  zoomTo100(mx = this.width / 2, my = this.height / 2): void {
    this.zoomAt(1 / this.dpr / this.zoom, mx, my);
  }

  pan(dx: number, dy: number): void {
    if (!this.hasImage) return;
    this.cx -= dx / this.zoom;
    this.cy -= dy / this.zoom;
    this.clampCenter();
    this.mode = 'free';
  }

  /** Converts a point in the preview (CSS pixels) to image coordinates, 0 to 1 across each axis. */
  toNormalized(x: number, y: number): { x: number; y: number } {
    return {
      x: (this.cx + (x - this.width / 2) / this.zoom) / this.imageWidth,
      y: (this.cy + (y - this.height / 2) / this.zoom) / this.imageHeight,
    };
  }

  private fitZoom(): number {
    const pad = 24;
    const fit = Math.min((this.width - pad * 2) / this.imageWidth, (this.height - pad * 2) / this.imageHeight);
    return Math.max(0.001, fit);
  }
  private minZoom(): number { return Math.min(this.fitZoom(), 1 / this.dpr) * 0.5; }
  private maxZoom(): number { return 16; }
  private clampCenter(): void {
    this.cx = clamp(this.cx, 0, this.imageWidth);
    this.cy = clamp(this.cy, 0, this.imageHeight);
  }
}

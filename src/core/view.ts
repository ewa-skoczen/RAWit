import { clamp } from '../lib/math';
import { frameSize, frameToSource, type Crop } from '../state/crop';

export type ViewMode = 'fit' | 'free';

/**
 * Viewport math, independent of WebGL.
 * zoom = CSS pixels per frame pixel; (cx, cy) = the frame point at the preview center.
 * The frame is what is shown: the whole photo, or the cropped and straightened part of it.
 * imageWidth and imageHeight are the size of the frame, sourceWidth and sourceHeight the size of the photo.
 */
export class View {
  zoom = 1;
  cx = 0;
  cy = 0;
  width = 1;
  height = 1;
  imageWidth = 0;
  imageHeight = 0;
  sourceWidth = 0;
  sourceHeight = 0;
  /** The crop that defines the frame, null for the whole photo. */
  frame: Crop | null = null;
  mode: ViewMode = 'fit';

  get dpr(): number { return window.devicePixelRatio || 1; }
  get hasImage(): boolean { return this.imageWidth > 0; }
  get percent(): number { return Math.round(this.zoom * this.dpr * 100); }

  /** A new photo: the frame is the whole photo until a crop is set. */
  setImage(width: number, height: number): void {
    this.sourceWidth = width;
    this.sourceHeight = height;
    this.frame = null;
    this.updateFrameSize();
    this.fit();
  }

  /** Shows a cropped part of the photo, or the whole photo for null, and fits it to the preview. */
  setFrame(frame: Crop | null): void {
    this.frame = frame;
    this.updateFrameSize();
    if (this.hasImage) this.fit();
  }

  /** What the vertex shader needs to find the photo behind each point of the frame. */
  cropUniforms(): { srcW: number; srcH: number; cx: number; cy: number; cos: number; sin: number } {
    const f = this.frame;
    const radians = f ? (f.angle * Math.PI) / 180 : 0;
    return {
      srcW: this.sourceWidth, srcH: this.sourceHeight,
      cx: f ? f.cx : 0.5, cy: f ? f.cy : 0.5,
      cos: Math.cos(radians), sin: -Math.sin(radians), // the frame is turned against the photo, hence the minus
    };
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

  /** Converts a point in the preview (CSS pixels) to photo coordinates, 0 to 1 across each axis, whatever the crop. */
  toNormalized(x: number, y: number): { x: number; y: number } {
    const fx = (this.cx + (x - this.width / 2) / this.zoom) / this.imageWidth;
    const fy = (this.cy + (y - this.height / 2) / this.zoom) / this.imageHeight;
    return frameToSource(this.frame, this.sourceWidth, this.sourceHeight, this.imageWidth, this.imageHeight, fx, fy);
  }

  /** Converts a point of the frame, in frame pixels, to the preview (CSS pixels). */
  frameToScreen(x: number, y: number): { x: number; y: number } {
    return { x: (x - this.cx) * this.zoom + this.width / 2, y: (y - this.cy) * this.zoom + this.height / 2 };
  }

  /** The inverse of `frameToScreen`. */
  screenToFrame(x: number, y: number): { x: number; y: number } {
    return { x: this.cx + (x - this.width / 2) / this.zoom, y: this.cy + (y - this.height / 2) / this.zoom };
  }

  private updateFrameSize(): void {
    const size = frameSize(this.frame, this.sourceWidth, this.sourceHeight);
    this.imageWidth = this.sourceWidth > 0 ? Math.max(1, Math.round(size.width)) : 0;
    this.imageHeight = this.sourceHeight > 0 ? Math.max(1, Math.round(size.height)) : 0;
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

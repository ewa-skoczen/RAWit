import type { Histogram } from '../core/histogram';

const CLIP_VISIBLE = 0.001; // corner indicators light up above 0.1% of pixels

/** Draws a histogram into a 2D canvas. Call `draw` with new data and `redraw` after a resize. */
export function createHistogramView(canvas: HTMLCanvasElement) {
  let last: Histogram | null = null;

  function plot(g: CanvasRenderingContext2D, bins: Uint32Array, w: number, h: number, peak: number, fill: string): void {
    g.beginPath();
    g.moveTo(0, h);
    for (let i = 0; i < 256; i++) {
      // Square root keeps small details visible next to tall peaks.
      const y = h - Math.sqrt(Math.min(1, bins[i] / peak)) * h * 0.94;
      g.lineTo((i / 255) * w, y);
    }
    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  }

  function corner(g: CanvasRenderingContext2D, x: number, size: number, dir: 1 | -1, color: string): void {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + dir * size, 0);
    g.lineTo(x, size);
    g.closePath();
    g.fillStyle = color;
    g.fill();
  }

  function redraw(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, w, h);

    g.strokeStyle = 'rgba(255,255,255,.08)';
    g.lineWidth = dpr;
    for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo((w * i) / 4, 0); g.lineTo((w * i) / 4, h); g.stroke(); }
    if (!last) return;

    // Scale by the tallest bin that is not 0 or 255, so clipping spikes do not flatten the rest.
    let peak = 1;
    for (const bins of [last.r, last.g, last.b, last.luma]) {
      for (let i = 1; i < 255; i++) peak = Math.max(peak, bins[i]);
    }
    plot(g, last.luma, w, h, peak, 'rgba(200,200,200,.22)');
    g.globalCompositeOperation = 'lighter'; // overlapping channels add up, like in Lightroom
    plot(g, last.r, w, h, peak, 'rgba(255,60,60,.55)');
    plot(g, last.g, w, h, peak, 'rgba(60,220,90,.55)');
    plot(g, last.b, w, h, peak, 'rgba(70,130,255,.55)');
    g.globalCompositeOperation = 'source-over';

    const size = 10 * dpr;
    corner(g, 0, size, 1, last.shadowClip > CLIP_VISIBLE ? '#4a7dff' : 'rgba(255,255,255,.25)');
    corner(g, w, size, -1, last.highlightClip > CLIP_VISIBLE ? '#ff4a4a' : 'rgba(255,255,255,.25)');
  }

  return {
    draw(histogram: Histogram | null): void { last = histogram; redraw(); },
    redraw,
  };
}

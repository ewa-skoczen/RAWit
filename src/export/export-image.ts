import type { Renderer } from '../core/renderer';
import type { View } from '../core/view';
import type { EditParams } from '../state/edit-params';
import { exportSize, type ExportFormat } from './export-size';

export interface ExportSettings {
  format: ExportFormat;
  /** JPEG quality from 0 to 1. Ignored for PNG. */
  quality: number;
  longEdge: number;
}

/**
 * Renders the edit at export size on the GPU (in bands, so memory stays small and the page
 * stays responsive), assembles the bands on a 2D canvas and encodes the result.
 * Metadata (EXIF, ICC profile) is not carried over, and transparency is flattened onto white.
 */
export async function exportToBlob(
  renderer: Renderer,
  view: View,
  params: EditParams,
  settings: ExportSettings,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const { width, height } = exportSize(view.imageWidth, view.imageHeight, settings.longEdge);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('2D canvas is not available.');

  const stride = width * 4;
  let band: ImageData | null = null;

  await renderer.exportImage(view, params, width, height, {
    signal,
    onProgress,
    onBand(pixels, y, rows) {
      if (!band || band.height < rows) band = new ImageData(width, rows);
      // readPixels returns rows bottom to top, an image is stored top to bottom.
      for (let row = 0; row < rows; row++) {
        band.data.set(pixels.subarray(row * stride, (row + 1) * stride), (rows - 1 - row) * stride);
      }
      context.putImageData(band, 0, y, 0, 0, width, rows);
    },
  });

  signal.throwIfAborted();
  const mime = settings.format === 'png' ? 'image/png' : 'image/jpeg';
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the image.'))),
      mime,
      settings.quality,
    );
  });
}

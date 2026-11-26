export type ExportFormat = 'jpeg' | 'png';

/**
 * Output size for a given long edge. The aspect ratio is kept and the image is never upscaled,
 * because the extra pixels would not contain any real detail.
 */
export function exportSize(width: number, height: number, longEdge: number): { width: number; height: number } {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

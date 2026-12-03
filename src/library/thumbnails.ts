import { findJpegStarts } from '../raw/embedded-preview';
import { isRawFile } from '../raw/is-raw';

/** How much of the start of a RAW file is searched for embedded JPEGs. Previews sit near the start. */
const RAW_HEAD_BYTES = 4 * 1024 * 1024;
const MAX_CANDIDATES = 6;
/** The smallest embedded JPEG that is still sharp enough for a thumbnail. */
const MIN_SOURCE_EDGE = 256;

/**
 * Chooses which embedded image to shrink into a thumbnail: the smallest one that is big enough, because
 * it decodes fastest, or the largest one when none is big enough. Returns an index, or -1 for no images.
 */
export function pickSource(longEdges: readonly number[], minEdge = MIN_SOURCE_EDGE): number {
  let best = -1;
  longEdges.forEach((edge, i) => {
    if (best === -1) { best = i; return; }
    const current = longEdges[best];
    const bigEnough = edge >= minEdge;
    const currentBigEnough = current >= minEdge;
    if (bigEnough && !currentBigEnough) best = i;
    else if (bigEnough && currentBigEnough && edge < current) best = i;
    else if (!bigEnough && !currentBigEnough && edge > current) best = i;
  });
  return best;
}

/** Scales a bitmap so its long edge is `edge` (never up) and closes the original. */
async function shrink(bitmap: ImageBitmap, edge: number): Promise<ImageBitmap> {
  const long = Math.max(bitmap.width, bitmap.height);
  if (long <= edge) return bitmap;
  const scale = edge / long;
  const small = await createImageBitmap(bitmap, {
    resizeWidth: Math.max(1, Math.round(bitmap.width * scale)),
    resizeHeight: Math.max(1, Math.round(bitmap.height * scale)),
    resizeQuality: 'medium',
  });
  bitmap.close();
  return small;
}

async function rawThumbnail(file: File, edge: number): Promise<ImageBitmap | null> {
  const head = new Uint8Array(await file.slice(0, RAW_HEAD_BYTES).arrayBuffer());
  const starts = findJpegStarts(head, MAX_CANDIDATES);
  const decoded = (await Promise.all(starts.map((start) =>
    createImageBitmap(file.slice(start, Math.min(file.size, start + RAW_HEAD_BYTES), 'image/jpeg'), { imageOrientation: 'from-image' })
      .catch(() => null),
  ))).filter((bitmap): bitmap is ImageBitmap => bitmap !== null);
  const chosen = pickSource(decoded.map((bitmap) => Math.max(bitmap.width, bitmap.height)));
  decoded.forEach((bitmap, i) => { if (i !== chosen) bitmap.close(); });
  return chosen === -1 ? null : shrink(decoded[chosen], edge);
}

/**
 * A small picture of a photo, or null when none can be made. RAW files use the JPEG preview inside them,
 * which is far faster than decoding the sensor data. The caller owns the bitmap and should close it.
 */
export async function createThumbnail(file: File, edge: number): Promise<ImageBitmap | null> {
  try {
    if (isRawFile(file.name)) return await rawThumbnail(file, edge);
    return await shrink(await createImageBitmap(file, { imageOrientation: 'from-image' }), edge);
  } catch {
    return null;
  }
}

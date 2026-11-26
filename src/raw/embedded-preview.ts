const MAX_CANDIDATES = 8;
/** Embedded thumbnails are tiny. Anything below this is not worth showing as a preview. */
const MIN_LONG_EDGE = 800;

/**
 * Finds where JPEG streams start (the bytes FF D8 FF). Most RAW files carry one or more
 * embedded JPEGs: a tiny thumbnail and often a large preview. Lossless-JPEG sensor data can
 * also match, which is harmless because decoding those candidates simply fails.
 */
export function findJpegStarts(bytes: Uint8Array, limit = 16): number[] {
  const starts: number[] = [];
  let index = bytes.indexOf(0xff);
  while (index !== -1 && index < bytes.length - 2 && starts.length < limit) {
    if (bytes[index + 1] === 0xd8 && bytes[index + 2] === 0xff) starts.push(index);
    index = bytes.indexOf(0xff, index + 1);
  }
  return starts;
}

/**
 * Decodes the embedded JPEG candidates and returns the largest one, or null when there is no
 * usable preview. A JPEG decoder stops at the end-of-image marker, so a candidate can simply
 * run to the end of the file.
 */
export async function extractEmbeddedPreview(file: Blob, starts: readonly number[]): Promise<ImageBitmap | null> {
  const attempts = starts.slice(0, MAX_CANDIDATES).map((start) =>
    createImageBitmap(file.slice(start, file.size, 'image/jpeg'), { imageOrientation: 'from-image' }).catch(() => null),
  );
  const decoded = (await Promise.all(attempts)).filter((bitmap): bitmap is ImageBitmap => bitmap !== null);
  decoded.sort((a, b) => b.width * b.height - a.width * a.height);
  const [best, ...others] = decoded;
  for (const bitmap of others) bitmap.close();
  if (!best) return null;
  if (Math.max(best.width, best.height) < MIN_LONG_EDGE) {
    best.close();
    return null;
  }
  return best;
}

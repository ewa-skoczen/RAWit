import { kvDelete, kvGet, kvKeys, kvSet } from '../state/storage';

/* Pictures of image layers are kept in IndexedDB next to the edits, so a reload brings the layers back.
 * Storage is a convenience, never a requirement: every function here swallows storage errors. */

/** Layer pictures are scaled down to this long edge. A 4096 px picture takes about 64 MB of GPU memory. */
export const MAX_LAYER_EDGE = 4096;

/** A RAW file kept for a layer is stored with this type, so a reload knows it must be decoded again instead of shown as a picture. */
export const RAW_LAYER_TYPE = 'application/x-rawit-raw';
export const asRawLayerBlob = (file: Blob): Blob => new Blob([file], { type: RAW_LAYER_TYPE });

const key = (photoId: string, imageId: string): string => `${photoId}::${imageId}`;

/** Decodes a picture for a layer: EXIF orientation applied, straight alpha, and scaled down when it is large. */
export async function decodeLayerImage(source: Blob, maxEdge: number): Promise<{ bitmap: ImageBitmap; width: number; height: number }> {
  const options: ImageBitmapOptions = { imageOrientation: 'from-image', premultiplyAlpha: 'none' };
  const bitmap = await createImageBitmap(source, options);
  const longest = Math.max(bitmap.width, bitmap.height);
  const limit = Math.min(maxEdge, MAX_LAYER_EDGE);
  if (longest <= limit) return { bitmap, width: bitmap.width, height: bitmap.height };
  const scale = limit / longest;
  const small = await createImageBitmap(bitmap, {
    ...options, resizeWidth: Math.max(1, Math.floor(bitmap.width * scale)), resizeHeight: Math.max(1, Math.floor(bitmap.height * scale)), resizeQuality: 'high',
  });
  bitmap.close();
  return { bitmap: small, width: small.width, height: small.height };
}

export async function saveLayerImage(photoId: string, imageId: string, blob: Blob): Promise<void> {
  try { await kvSet('layerImages', key(photoId, imageId), blob); } catch { /* quota or private mode */ }
}

export async function loadLayerImage(photoId: string, imageId: string): Promise<Blob | null> {
  try { return (await kvGet<Blob>('layerImages', key(photoId, imageId))) ?? null; } catch { return null; }
}

/** Deletes this photo's stored pictures that are not in `keep`, such as layers that no history entry uses any more. */
export async function pruneLayerImages(photoId: string, keep: ReadonlySet<string>): Promise<void> {
  try {
    const prefix = `${photoId}::`;
    for (const stored of await kvKeys('layerImages')) {
      if (typeof stored === 'string' && stored.startsWith(prefix) && !keep.has(stored.slice(prefix.length))) {
        await kvDelete('layerImages', stored);
      }
    }
  } catch { /* nothing to clean up */ }
}

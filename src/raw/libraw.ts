import LibRaw from 'libraw-wasm';
import { buildMosaic, type RawMosaic } from './mosaic';
import { extractInfo, normalizeImage, type RawInfo, type RawPixels } from './normalize';

/**
 * From stage 7 on, LibRaw do the heavy lifting: demosaicing, camera white balance and the camera color
 * matrix. The output is linear (no gamma curve) 16-bit RGB in sRGB primaries, so the shader can
 * apply its own display curve. Stage 8 replaces this with RAWit's own pipeline.
 */
const SETTINGS: Record<string, unknown> = {
  useCameraWb: true, // white balance recorded by the camera
  outputColor: 1,    // sRGB primaries
  outputBps: 16,
  gamm: [1, 1],      // linear output
  userQual: 3,       // AHD demosaicing
  noAutoBright: true, // keep the highlight headroom: the shader handles brightness and the roll-off
};

export interface DecodedRaw extends RawPixels {
  info: RawInfo;
  /** Seconds spent decoding. */
  seconds: number;
}

/** Decodes a RAW file. LibRaw runs in its own worker, so the page stays responsive. */
export async function decodeRaw(bytes: Uint8Array): Promise<DecodedRaw> {
  const started = performance.now();
  const raw = new LibRaw();
  await raw.open(bytes, SETTINGS);

  let meta: unknown = {};
  try {
    meta = await raw.metadata(true);
  } catch (error) {
    console.warn('[RAWit] Could not read RAW metadata.', error);
  }

  const decoded = await raw.imageData();
  console.debug('[RAWit] LibRaw metadata', meta);
  console.debug('[RAWit] LibRaw image response', decoded);

  return { ...normalizeImage(decoded, meta), info: extractInfo(meta), seconds: (performance.now() - started) / 1000 };
}

export interface MosaicDecode {
  mosaic: RawMosaic;
  info: RawInfo;
  /** Seconds spent decoding. */
  seconds: number;
}

/** Short description of a decoder response for the console, without dumping megabytes of pixels. */
function describe(value: unknown): unknown {
  if (value instanceof Uint8Array || value instanceof Uint16Array) return `${value.constructor.name}(${value.length})`;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, describe(entry)]));
}

/**
 * Reads the unprocessed sensor mosaic and the metadata RAWit's own pipeline needs (levels, color
 * filter pattern, white balance, color matrix). Throws when the file cannot use that pipeline.
 */
export async function decodeRawMosaic(bytes: Uint8Array): Promise<MosaicDecode> {
  const started = performance.now();
  const raw = new LibRaw();
  await raw.open(bytes, SETTINGS);
  const meta = await raw.metadata(true);
  const response = await raw.rawImageData();
  console.debug('[RAWit] LibRaw raw image response', describe(response));
  return { mosaic: buildMosaic(response, meta), info: extractInfo(meta), seconds: (performance.now() - started) / 1000 };
}

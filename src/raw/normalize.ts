/**
 * Turns whatever the LibRaw wrapper returns into a predictable shape. The wrapper's response is only
 * partly documented, so this reads it defensively and fails with a clear message when it cannot.
 */
export interface RawPixels {
  data: Uint8Array | Uint16Array;
  width: number;
  height: number;
  /** Samples per pixel: 3 for RGB. */
  channels: number;
  /** Largest sample value: 65535 for 16-bit data, 255 for 8-bit data. */
  maxValue: number;
}

export interface RawInfo {
  camera?: string;
  lens?: string;
  iso?: string;
  shutter?: string;
  aperture?: string;
  focalLength?: string;
}

type Rec = Record<string, unknown>;
export const isRecord = (value: unknown): value is Rec => typeof value === 'object' && value !== null;
export const isPixelArray = (value: unknown): value is Uint8Array | Uint16Array =>
  value instanceof Uint8Array || value instanceof Uint16Array;

function pickNumber(sources: readonly Rec[], keys: readonly string[]): number | undefined {
  for (const source of sources) {
    for (const key of keys) {
      const value = source[key];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    }
  }
  return undefined;
}

export function normalizeImage(decoded: unknown, meta: unknown): RawPixels {
  const record: Rec = isRecord(decoded) && !isPixelArray(decoded) ? decoded : {};
  const data = isPixelArray(decoded) ? decoded : record.data;
  if (!isPixelArray(data)) throw new Error('The RAW decoder returned no pixel data.');

  const sources = [record, isRecord(meta) ? meta : {}];
  const width = pickNumber(sources, ['width', 'iwidth', 'output_width']);
  const height = pickNumber(sources, ['height', 'iheight', 'output_height']);
  if (!width || !height) {
    throw new Error(`Could not read the decoded image size (decoder response keys: ${Object.keys(record).join(', ') || 'none'}).`);
  }

  // 16-bit samples can arrive as raw bytes. Reinterpret them as 16-bit values.
  const pixels = width * height;
  const bits = pickNumber([record], ['bits', 'bps', 'outputBps']);
  let samples: Uint8Array | Uint16Array = data;
  if (data instanceof Uint8Array && data.byteLength % 2 === 0
    && (bits === 16 || data.length === pixels * 6 || data.length === pixels * 8)) {
    samples = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
  }

  const channels = Math.round(samples.length / pixels);
  if (![1, 3, 4].includes(channels) || samples.length !== pixels * channels) {
    throw new Error(`The decoded pixel count (${samples.length}) does not match ${width}×${height}.`);
  }
  return { data: samples, width, height, channels, maxValue: samples instanceof Uint16Array ? 65535 : 255 };
}

/** Looks for a key in an object and, a few levels down, in nested objects. */
export function findValue(source: unknown, keys: readonly string[], depth = 2): unknown {
  if (!isRecord(source)) return undefined;
  for (const key of keys) if (key in source && source[key] !== null && source[key] !== '') return source[key];
  if (depth === 0) return undefined;
  for (const value of Object.values(source)) {
    const found = findValue(value, keys, depth - 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

const asText = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const asNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);

export function formatShutter(seconds: number | undefined): string | undefined {
  if (!seconds) return undefined;
  return seconds >= 1 ? `${+seconds.toFixed(1)} s` : `1/${Math.round(1 / seconds)} s`;
}

/** Picks the shooting details a photographer wants to see. Missing fields are simply left out. */
export function extractInfo(meta: unknown): RawInfo {
  const make = asText(findValue(meta, ['camera_make', 'make', 'Make']));
  const model = asText(findValue(meta, ['camera_model', 'model', 'Model', 'normalized_model']));
  const camera = make && model && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : (model ?? make);
  const lens = asText(findValue(meta, ['Lens', 'lens_name', 'LensName']));
  const iso = asNumber(findValue(meta, ['iso_speed', 'iso', 'ISO', 'isoSpeed']));
  const aperture = asNumber(findValue(meta, ['aperture', 'fNumber', 'f_number']));
  const focal = asNumber(findValue(meta, ['focal_len', 'focalLength', 'focal_length']));
  const shutter = formatShutter(asNumber(findValue(meta, ['shutter', 'shutterSpeed', 'shutter_speed', 'exposureTime'])));

  const info: RawInfo = {};
  if (camera) info.camera = camera;
  if (lens) info.lens = lens;
  if (iso) info.iso = `ISO ${Math.round(iso)}`;
  if (shutter) info.shutter = shutter;
  if (aperture) info.aperture = `f/${+aperture.toFixed(1)}`;
  if (focal) info.focalLength = `${Math.round(focal)} mm`;
  return info;
}

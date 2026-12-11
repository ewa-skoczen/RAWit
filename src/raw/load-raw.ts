import type { Renderer } from '../core/renderer';
import { decodeRaw, decodeRawMosaic, type DecodedRaw, type MosaicDecode } from './libraw';
import type { RawInfo } from './normalize';

/**
 * RAW files take one of two routes. The own route hands the sensor mosaic to RAWit's shaders. The
 * LibRaw route uses LibRaw's finished image, and it is the fallback for files the own route cannot
 * handle (X-Trans sensors, missing color data) and for GPUs without float render targets.
 * Opening the page with ?raw=libraw forces the fallback, which is handy for comparing the two.
 */
export type RawDecode =
  | { kind: 'mosaic'; decoded: MosaicDecode; bytes: Uint8Array }
  | { kind: 'processed'; decoded: DecodedRaw };

export interface RawResult {
  width: number;
  height: number;
  info: RawInfo;
  seconds: number;
  pipeline: 'RAWit' | 'LibRaw';
}

export async function decodeRawAuto(bytes: Uint8Array): Promise<RawDecode> {
  if (new URLSearchParams(window.location.search).get('raw') !== 'libraw') {
    try {
      // The decoder may take ownership of the buffer it gets, so it receives a copy and the original stays for a fallback.
      return { kind: 'mosaic', decoded: await decodeRawMosaic(bytes.slice()), bytes };
    } catch (error) {
      console.warn('[RAWit] The own RAW pipeline is not available for this file, using LibRaw.', error);
    }
  }
  return { kind: 'processed', decoded: await decodeRaw(bytes) };
}

/** Puts the decoded RAW on the GPU, as the photo, or as the picture of an image layer when `target` is given. Falls back to LibRaw's image if the RAW shaders cannot run. */
export async function uploadRaw(renderer: Renderer, decode: RawDecode, target?: string): Promise<RawResult> {
  if (decode.kind === 'mosaic') {
    try {
      const size = await renderer.setMosaicImage(decode.decoded.mosaic, target);
      return { ...size, info: decode.decoded.info, seconds: decode.decoded.seconds, pipeline: 'RAWit' };
    } catch (error) {
      console.warn('[RAWit] The RAW shaders could not run, using LibRaw.', error);
      const image = await decodeRaw(decode.bytes);
      await renderer.setLinearImage(image, target);
      return { width: image.width, height: image.height, info: image.info, seconds: image.seconds, pipeline: 'LibRaw' };
    }
  }
  const image = decode.decoded;
  await renderer.setLinearImage(image, target);
  return { width: image.width, height: image.height, info: image.info, seconds: image.seconds, pipeline: 'LibRaw' };
}

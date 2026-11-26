/** Minimal typings for the parts of libraw-wasm that RAWit uses. */
declare module 'libraw-wasm' {
  export default class LibRaw {
    open(buffer: Uint8Array, settings?: Record<string, unknown>): Promise<void>;
    metadata(fullOutput?: boolean): Promise<unknown>;
    imageData(): Promise<unknown>;
    rawImageData(): Promise<unknown>;
  }
}

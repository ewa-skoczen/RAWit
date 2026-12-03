import type { EditParams } from '../state/edit-params';
import { computeHistogram, type Histogram } from './histogram';
import type { RawMosaic } from '../raw/mosaic';
import { emptyLocalAdjustments, type LocalAdjustments } from './local-adjustments';
import { MaskAtlas } from './mask-atlas';
import { MAX_MASKS } from '../state/masks';
import { LUT_SIZE } from '../state/curve';
import { HSL_BANDS } from '../state/hsl';
import { DenoisePass } from './denoise';
import { isNeutralDenoise, type Denoise } from '../state/denoise';
import { FRONT_FRAG, FRONT_VERT } from './raw-frontend';
import { FRAG, VERT } from './shaders';
import type { View } from './view';

const UNIFORM_NAMES = [
  'uImg', 'uCenter', 'uZoom', 'uView', 'uTex',
  'uExposure', 'uContrast', 'uSaturation', 'uTemperature', 'uVignette', 'uTint', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks', 'uSplitX', 'uClip', 'uBackground', 'uLinearInput',
  'uMasks', 'uMaskAmount', 'uMaskInvert', 'uMaskDelta', 'uMaskOverlay',
  'uSrc', 'uCropCenter', 'uRot', 'uOutside',
  'uCurve', 'uCurveOn', 'uHslTex', 'uHslOn', 'uMaskCurveOn', 'uMaskHslOn',
] as const;
type UniformName = (typeof UNIFORM_NAMES)[number];

/** Rows of the curve and HSL tables: the whole photo and every mask. */
const LUT_ROWS = 1 + MAX_MASKS;

/** Longest side of the small offscreen render used to compute the histogram. */
const HISTOGRAM_SIZE = 256;

const PREVIEW_BACKGROUND: readonly [number, number, number] = [0.11, 0.11, 0.11];
/** Exported images are opaque: transparent areas are flattened onto white. */
const EXPORT_BACKGROUND: readonly [number, number, number] = [1, 1, 1];
/** Roughly how many pixels one export band holds. It bounds GPU and CPU memory use. */
const BAND_PIXELS = 4_000_000;
/** Pixels converted and uploaded per step when sending RAW data to the GPU. */
const UPLOAD_BAND_PIXELS = 1_000_000;

/** Linear RGB samples, such as decoded RAW data. */
export interface LinearImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
  channels: number;
  maxValue: number;
}

export interface ExportBandOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** Receives RGBA pixels of rows y to y + rows. Rows are bottom to top, as WebGL returns them. */
  onBand: (pixels: Uint8Array, y: number, rows: number) => void;
}

interface RenderTarget {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
  pixels: Uint8Array;
}

/** Owns all WebGL2 state: context, shader program, the image texture and the histogram target. */
export class Renderer {
  readonly maxTextureSize: number;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject | null;
  private readonly uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
  private texture: WebGLTexture | null = null;
  /** The photo after noise reduction, same size as `texture`. Null when noise reduction is off or not ready. */
  private denoised: WebGLTexture | null = null;
  private textureWidth = 0;
  private textureHeight = 0;
  /** Counts image changes and noise reduction requests, so an older pass knows to stop. */
  private denoiseJob = 0;
  private denoisePass: DenoisePass | null = null;
  /** True when the current texture holds linear light (RAW) instead of sRGB-encoded values. */
  private linearInput = false;
  /** While true the preview draws the area around a turned photo dark (used while cropping). */
  showOutside = false;
  private readonly floatMipmaps: boolean;
  /** The masks of the current photo. Painting into it is how brush strokes reach the GPU. */
  readonly masks: MaskAtlas;
  private local: LocalAdjustments = emptyLocalAdjustments();
  private frontEnd: { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> } | null = null;
  private target: RenderTarget | null = null;
  private magnifierTarget: RenderTarget | null = null;
  /**
   * Tone curves and HSL changes live in two small textures with one row for the whole photo (row 0) and
   * one per mask (rows 1 to 8). They are kept here too, so a row can change without the others.
   */
  private readonly curveTexture: WebGLTexture | null;
  private readonly hslTexture: WebGLTexture | null;
  private readonly curveData = new Uint8Array(LUT_ROWS * LUT_SIZE * 4);
  private readonly hslData = new Float32Array(LUT_ROWS * HSL_BANDS.length * 4);
  private curveOn = false;
  private hslOn = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.program = this.createProgram(VERT, FRAG);
    for (const name of UNIFORM_NAMES) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.vao = gl.createVertexArray();
    // Float color buffers let us generate mipmaps for 16-bit float textures (RAW data).
    this.floatMipmaps = gl.getExtension('EXT_color_buffer_float') !== null || gl.getExtension('EXT_color_buffer_half_float') !== null;
    this.masks = new MaskAtlas(gl);
    this.curveTexture = this.createLookupTexture(gl.RGBA8, LUT_SIZE, gl.LINEAR);
    this.hslTexture = this.createLookupTexture(gl.RGBA32F, HSL_BANDS.length, gl.NEAREST); // read with texelFetch, so no filtering
    this.uploadLooks();
  }

  private createLookupTexture(format: number, width: number, filter: number): WebGLTexture | null {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, LUT_ROWS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Sends both lookup tables to the GPU. They are small, so the whole table goes at once. */
  private uploadLooks(): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_SIZE, LUT_ROWS, gl.RGBA, gl.UNSIGNED_BYTE, this.curveData);
    gl.bindTexture(gl.TEXTURE_2D, this.hslTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HSL_BANDS.length, LUT_ROWS, gl.RGBA, gl.FLOAT, this.hslData);
    if (this.texture) gl.bindTexture(gl.TEXTURE_2D, this.denoised ?? this.texture);
  }

  /** Sets the tone curve from a lookup table (see `buildLut`), or null for no curve. */
  setCurve(lut: Uint8Array | null): void {
    this.curveOn = lut !== null;
    if (lut) this.curveData.set(lut, 0);
    this.uploadLooks();
  }

  /** Sets the HSL changes of the whole photo (see `hslUniform`: three values per color range), or null for none. */
  setHsl(values: Float32Array | null): void {
    this.hslOn = values !== null;
    if (values) for (let i = 0; i < HSL_BANDS.length; i++) this.hslData.set(values.subarray(i * 3, i * 3 + 3), i * 4);
    this.uploadLooks();
  }

  /** Forgets the noise-reduced copy and stops a pass that is still running. */
  private dropDenoised(): void {
    this.denoiseJob++;
    if (this.denoised) this.gl.deleteTexture(this.denoised);
    this.denoised = null;
  }

  /**
   * Applies noise reduction to the photo. The result is cached: the develop shader reads it instead of the
   * original until the settings change again or another photo is opened. Resolves to true when the result is
   * in use, and to false when the pass was replaced by a newer request or the photo changed. While it runs
   * the previous result stays on screen.
   */
  async setDenoise(settings: Denoise): Promise<boolean> {
    const { gl } = this;
    const job = ++this.denoiseJob;
    const source = this.texture;
    if (!source) return false;
    if (isNeutralDenoise(settings)) {
      if (this.denoised) gl.deleteTexture(this.denoised);
      this.denoised = null;
      return true;
    }
    if (this.linearInput && !this.floatMipmaps) throw new Error('This GPU cannot render the noise reduction of RAW data.');
    this.denoisePass ??= new DenoisePass(gl, this.vao, (vertex, fragment) => this.createProgram(vertex, fragment));
    const result = await this.denoisePass.run(
      source, this.textureWidth, this.textureHeight, this.linearInput, settings, () => job !== this.denoiseJob,
    );
    if (!result) return false;
    if (job !== this.denoiseJob) { gl.deleteTexture(result); return false; }
    if (this.denoised) gl.deleteTexture(this.denoised);
    this.denoised = result;
    return true;
  }

  /** True while the photo is shown through a noise reduction result. */
  get isDenoised(): boolean { return this.denoised !== null; }

  setImage(bitmap: ImageBitmap): void {
    const gl = this.gl;
    this.dropDenoised();
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = gl.createTexture();
    this.textureWidth = bitmap.width;
    this.textureHeight = bitmap.height;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.linearInput = false;
  }

  /**
   * Uploads linear RGB pixels (RAW data) as a 16-bit float texture, a band at a time so the page can
   * breathe. The new texture replaces the current one only when the upload is complete.
   */
  async setLinearImage(image: LinearImage): Promise<void> {
    const { gl } = this;
    const { data, width, height, channels, maxValue } = image;
    if (width > this.maxTextureSize || height > this.maxTextureSize) {
      throw new Error(`The image (${width}×${height}) is larger than this GPU supports (${this.maxTextureSize} px).`);
    }
    const texture = gl.createTexture();
    if (!texture) throw new Error('Could not create a texture.');
    const levels = this.floatMipmaps ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, width, height);

    const bandRows = Math.max(1, Math.floor(UPLOAD_BAND_PIXELS / width));
    const band = new Float32Array(width * Math.min(bandRows, height) * 4);
    const scale = 1 / maxValue;
    for (let y = 0; y < height; y += bandRows) {
      const rows = Math.min(bandRows, height - y);
      let source = y * width * channels;
      let target = 0;
      for (let i = 0; i < rows * width; i++, source += channels) {
        const red = data[source] * scale;
        band[target++] = red;
        band[target++] = channels > 1 ? data[source + 1] * scale : red;
        band[target++] = channels > 2 ? data[source + 2] * scale : red;
        band[target++] = 1;
      }
      gl.bindTexture(gl.TEXTURE_2D, texture); // other code may have bound something else while we yielded
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, width, rows, gl.RGBA, gl.FLOAT, band);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (levels > 1) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.dropDenoised();
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = texture;
    this.textureWidth = width;
    this.textureHeight = height;
    this.linearInput = true;
  }

  /**
   * RAWit's own RAW front end. Uploads the sensor mosaic and runs a shader pass over it: black level,
   * demosaicing, as-shot white balance, camera matrix and orientation. The result is linear sRGB in a
   * 16-bit float texture, the same kind of data setLinearImage takes, so the develop shader is unchanged.
   * Throws when the GPU cannot do this, and the caller then falls back to LibRaw's image.
   */
  async setMosaicImage(mosaic: RawMosaic): Promise<{ width: number; height: number }> {
    const { gl } = this;
    if (!this.floatMipmaps) throw new Error('This GPU cannot render to 16-bit float textures.');
    const turned = mosaic.flip === 5 || mosaic.flip === 6;
    const width = turned ? mosaic.height : mosaic.width;
    const height = turned ? mosaic.width : mosaic.height;
    if (Math.max(width, height, mosaic.rawWidth, mosaic.rawHeight) > this.maxTextureSize) {
      throw new Error(`The sensor data is larger than this GPU supports (${this.maxTextureSize} px).`);
    }

    if (!this.frontEnd) {
      const program = this.createProgram(FRONT_VERT, FRONT_FRAG);
      const uniforms: Record<string, WebGLUniformLocation | null> = {};
      for (const name of ['uRaw', 'uOrigin', 'uSize', 'uBlack', 'uScale', 'uCfa', 'uWb', 'uMatrix', 'uFlip']) {
        uniforms[name] = gl.getUniformLocation(program, name);
      }
      this.frontEnd = { program, uniforms };
    }
    const { program, uniforms: u } = this.frontEnd;

    const source = gl.createTexture();
    const output = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    let kept = false;
    try {
      if (!source || !output || !framebuffer) throw new Error('Could not create the textures for the RAW pass.');

      // The mosaic is an integer texture, read exactly with texelFetch, so no filtering is possible or wanted.
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, mosaic.rawWidth, mosaic.rawHeight, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, mosaic.data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
      gl.bindTexture(gl.TEXTURE_2D, output);
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('The RAW render target is not supported on this GPU.');
      }

      gl.viewport(0, 0, width, height);
      gl.useProgram(program);
      gl.bindVertexArray(this.vao);
      gl.bindTexture(gl.TEXTURE_2D, source); // the output must not be bound for reading while it is rendered to
      gl.uniform1i(u.uRaw, 0);
      gl.uniform2i(u.uOrigin, mosaic.left, mosaic.top);
      gl.uniform2i(u.uSize, mosaic.width, mosaic.height);
      gl.uniform1f(u.uBlack, mosaic.black);
      gl.uniform1f(u.uScale, 1 / (mosaic.white - mosaic.black));
      gl.uniform4i(u.uCfa, ...mosaic.cfa);
      gl.uniform3f(u.uWb, ...mosaic.whiteBalance);
      const m = mosaic.matrix; // GLSL matrices are column-major, the matrix here is row-major
      gl.uniformMatrix3fv(u.uMatrix, false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
      gl.uniform1i(u.uFlip, mosaic.flip);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      gl.bindTexture(gl.TEXTURE_2D, output);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.dropDenoised();
      if (this.texture) gl.deleteTexture(this.texture);
      this.texture = output;
      this.textureWidth = width;
      this.textureHeight = height;
      this.linearInput = true;
      kept = true;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      if (source) gl.deleteTexture(source); // the mosaic is not needed any more once the pass is queued
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (output && !kept) gl.deleteTexture(output);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return { width, height };
  }

  /** Sets the mask opacities and parameter offsets the develop shader applies. */
  setLocalAdjustments(local: LocalAdjustments): void {
    this.local = local;
    this.curveData.set(local.curves, LUT_SIZE * 4);          // rows 1 to 8 belong to the masks
    this.hslData.set(local.hsl, HSL_BANDS.length * 4);
    this.uploadLooks();
  }

  /** Matches the drawing buffer to the element size and the screen pixel density. */
  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
  }

  /**
   * Draws the preview. `split`: -1 draws only the edit, 0 to 1 shows the original on that
   * fraction of the width. `clip` paints clipped highlights red and clipped shadows blue.
   */
  draw(view: View, params: EditParams, split = -1, clip = false): void {
    const { gl } = this;
    gl.clearColor(0.11, 0.11, 0.11, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.texture || !view.hasImage) return;
    this.prepare(params, split < 0 ? -1 : split * this.canvas.width, clip, PREVIEW_BACKGROUND, true);
    this.setView(view, view.cx, view.cy, view.zoom, view.width, view.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * Renders the whole edited image into a small offscreen target and builds a histogram from it.
   * It depends only on the image and the edits, so call it when those change, not on pan or zoom.
   */
  readHistogram(view: View, params: EditParams): Histogram | null {
    if (!this.texture || !view.hasImage) return null;
    const { gl } = this;
    const scale = HISTOGRAM_SIZE / Math.max(view.imageWidth, view.imageHeight);
    const width = Math.max(1, Math.round(view.imageWidth * scale));
    const height = Math.max(1, Math.round(view.imageHeight * scale));
    const target = this.ensureTarget(width, height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, width, height);
    this.prepare(params, -1, false);
    this.setView(view, view.imageWidth / 2, view.imageHeight / 2, width / view.imageWidth, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, target.pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    return computeHistogram(target.pixels);
  }

  /**
   * Renders a square piece of the frame around (fx, fy), in frame pixels, magnified `zoom` times (1 is one
   * photo pixel per screen pixel), and returns its pixels, rows bottom to top. Above 100% the pixels are
   * shown as hard squares instead of being smoothed, because the magnifier is for judging sharpness. The
   * result includes all edits and the crop, but not the mask overlay. The buffer is reused by the next call.
   */
  readRegion(view: View, params: EditParams, fx: number, fy: number, zoom: number, size: number): Uint8Array | null {
    if (!this.texture || !view.hasImage) return null;
    const { gl } = this;
    if (!this.magnifierTarget || this.magnifierTarget.width !== size) {
      if (this.magnifierTarget) this.deleteTarget(this.magnifierTarget);
      this.magnifierTarget = this.createTarget(size, size);
    }
    const target = this.magnifierTarget;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, size, size);
    this.prepare(params, -1, false, PREVIEW_BACKGROUND, false);
    gl.bindTexture(gl.TEXTURE_2D, this.denoised ?? this.texture);
    if (zoom > 1) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // Whole-pixel centers keep the photo's pixels aligned with the screen's at 100%.
    this.setView(view, Math.round(fx), Math.round(fy), zoom, size, size);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, target.pixels);
    if (zoom > 1) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    return target.pixels;
  }

  /**
   * Renders the edited image at width × height in horizontal bands and hands each band to
   * `onBand`. Between bands it yields to the browser, so the page stays responsive and a
   * progress bar can update. Throws an AbortError when the signal is aborted.
   */
  async exportImage(view: View, params: EditParams, width: number, height: number, options: ExportBandOptions): Promise<void> {
    if (!this.texture || !view.hasImage) throw new Error('There is no image to export.');
    const { gl } = this;
    const bandRows = Math.max(1, Math.min(height, Math.floor(BAND_PIXELS / width)));
    const target = this.createTarget(width, bandRows);
    const scale = width / view.imageWidth; // output pixels per image pixel
    try {
      for (let y = 0; y < height; y += bandRows) {
        options.signal?.throwIfAborted();
        const rows = Math.min(bandRows, height - y);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        gl.viewport(0, 0, width, rows);
        this.prepare(params, -1, false, EXPORT_BACKGROUND);
        // Center the "camera" on this band so output rows y to y + rows fill the target exactly.
        this.setView(view, view.imageWidth / 2, (y + rows / 2) / scale, scale, width, rows);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.readPixels(0, 0, width, rows, gl.RGBA, gl.UNSIGNED_BYTE, target.pixels);
        options.onBand(target.pixels, y, rows);
        options.onProgress?.((y + rows) / height);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.deleteTarget(target);
    }
  }

  /** Binds the program, the image texture and the edit uniforms shared by every draw. */
  private prepare(params: EditParams, splitX: number, clip: boolean, background = PREVIEW_BACKGROUND, overlay = false): void {
    const { gl, uniforms: u } = this;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindTexture(gl.TEXTURE_2D, this.denoised ?? this.texture);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1f(u.uExposure, params.exposure);
    gl.uniform1f(u.uContrast, params.contrast / 100);
    gl.uniform1f(u.uSaturation, params.saturation / 100);
    gl.uniform1f(u.uTemperature, params.temperature / 100);
    gl.uniform1f(u.uVignette, params.vignette / 100);
    gl.uniform1f(u.uTint, params.tint / 100);
    gl.uniform1f(u.uHighlights, params.highlights / 100);
    gl.uniform1f(u.uShadows, params.shadows / 100);
    gl.uniform1f(u.uWhites, params.whites / 100);
    gl.uniform1f(u.uBlacks, params.blacks / 100);
    gl.uniform1f(u.uSplitX, splitX);
    gl.uniform1f(u.uClip, clip ? 1 : 0);
    gl.uniform3f(u.uBackground, background[0], background[1], background[2]);
    gl.uniform1f(u.uLinearInput, this.linearInput ? 1 : 0);

    // Masks live on texture unit 1. The overlay is a preview aid, so it is left out of exports and histograms.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks.texture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uMasks, 1);
    gl.uniform4fv(u.uMaskAmount, this.local.amount);
    gl.uniform4fv(u.uMaskInvert, this.local.invert);
    gl.uniform1fv(u.uMaskDelta, this.local.deltas);
    gl.uniform1i(u.uMaskOverlay, overlay ? this.local.overlay : -1);
    gl.uniform1f(u.uOutside, overlay && this.showOutside ? 1 : 0);

    // Tone curves on unit 2 and HSL changes on unit 3, for the whole photo and for each mask.
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.hslTexture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uCurve, 2);
    gl.uniform1i(u.uHslTex, 3);
    gl.uniform1f(u.uCurveOn, this.curveOn ? 1 : 0);
    gl.uniform1f(u.uHslOn, this.hslOn ? 1 : 0);
    gl.uniform4fv(u.uMaskCurveOn, this.local.curveOn);
    gl.uniform4fv(u.uMaskHslOn, this.local.hslOn);
  }

  /** Sets where the frame sits on the target. The crop of `view` decides which part of the photo the frame shows. */
  private setView(view: View, cx: number, cy: number, zoom: number, viewW: number, viewH: number): void {
    const { gl, uniforms: u } = this;
    const crop = view.cropUniforms();
    gl.uniform2f(u.uSrc, crop.srcW, crop.srcH);
    gl.uniform2f(u.uCropCenter, crop.cx, crop.cy);
    gl.uniform2f(u.uRot, crop.cos, crop.sin);
    gl.uniform2f(u.uImg, view.imageWidth, view.imageHeight);
    gl.uniform2f(u.uCenter, cx, cy);
    gl.uniform1f(u.uZoom, zoom);
    gl.uniform2f(u.uView, viewW, viewH);
  }

  private ensureTarget(width: number, height: number): RenderTarget {
    if (this.target && this.target.width === width && this.target.height === height) return this.target;
    if (this.target) this.deleteTarget(this.target);
    this.target = this.createTarget(width, height);
    return this.target;
  }

  /** An offscreen framebuffer with a CPU-side buffer for reading its pixels back. */
  private createTarget(width: number, height: number): RenderTarget {
    const { gl } = this;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) throw new Error('Could not create an offscreen render target.');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { framebuffer, texture, width, height, pixels: new Uint8Array(width * height * 4) };
  }

  private deleteTarget(target: RenderTarget): void {
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.texture);
  }

  private compile(type: number, source: string): WebGLShader {
    const { gl } = this;
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Could not create shader.');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compile error.');
    return shader;
  }

  private createProgram(vertex: string, fragment: string): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create program.');
    gl.attachShader(program, this.compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, this.compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Program link error.');
    return program;
  }
}

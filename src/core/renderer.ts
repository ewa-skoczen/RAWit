import { computeHistogram, type Histogram } from './histogram';
import type { RawMosaic } from '../raw/mosaic';
import { MaskAtlas } from './mask-atlas';
import { LUT_SIZE, buildLut, isDefaultCurve } from '../state/curve';
import { HSL_BANDS, hslUniform, isDefaultHsl } from '../state/hsl';
import { defaultParams } from '../state/edit-params';
import { isNeutralDenoise } from '../state/denoise';
import { isNeutralSharpen } from '../state/sharpen';
import { denoiseStage } from './denoise';
import { RenderGraph } from './render-graph';
import { sharpenStage } from './sharpen';
import { FINISH_FRAG, LAYER_FRAG, LAYER_UNIFORMS } from './layer-shader';
import { blendIndex } from '../state/blend';
import { BASE_IMAGE, MAX_LAYERS, defaultLayerEdit, hasPicture, isBaseLayer, showsPhoto, type Layer } from '../state/layers';
import { FRONT_FRAG, FRONT_VERT } from './raw-frontend';
import { FRAG, VERT } from './shaders';
import type { View } from './view';

const UNIFORM_NAMES = [
  'uImg', 'uCenter', 'uZoom', 'uView', 'uTex',
  'uExposure', 'uContrast', 'uSaturation', 'uTemperature', 'uVignette', 'uTint', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks', 'uSplitX', 'uClip', 'uBackground', 'uLinearInput',
  'uSrc', 'uCropCenter', 'uRot', 'uOutside', 'uPlace', 'uPlaceRot',
  'uCurve', 'uCurveOn', 'uHslTex', 'uHslOn', 'uRow', 'uFlatten', 'uScreenSource',
] as const;
type UniformName = (typeof UNIFORM_NAMES)[number];

/** Rows of the curve and HSL tables: one per layer. */
const LUT_ROWS = MAX_LAYERS;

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

/** A picture on the GPU: the photo or the picture of an image layer. `linear` is true for RAW data, which is linear light. */
interface Source {
  texture: WebGLTexture;
  width: number;
  height: number;
  linear: boolean;
}

/** Owns all WebGL2 state: context, shader program, the image texture and the histogram target. */
export class Renderer {
  readonly maxTextureSize: number;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject | null;
  private readonly uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
  private texture: WebGLTexture | null = null;
  private textureWidth = 0;
  private textureHeight = 0;
  /** True when the current texture holds linear light (RAW) instead of sRGB-encoded values. */
  private linearInput = false;
  /** Pictures of added image layers, by picture id. They stay until the photo changes, so undo can bring a layer back. */
  private readonly pictures = new Map<string, Source>();
  /** The passes before the develop shader (noise reduction, sharpening) of each layer that has a picture, by layer id. */
  private readonly graphs = new Map<string, { graph: RenderGraph; source: WebGLTexture | null }>();
  private passJob = 0;
  /** The layer stack that is drawn, from the bottom layer to the top one. */
  private layers: readonly Layer[] = [];
  /** Which layer's mask is shown as a red overlay in the preview, or -1. */
  private overlaySlot = -1;
  private layerProgram: WebGLProgram | null = null;
  private layerUniforms: Record<string, WebGLUniformLocation | null> = {};
  private finishProgram: WebGLProgram | null = null;
  private finishUniforms: Record<string, WebGLUniformLocation | null> = {};
  /** Targets the layers are drawn on: the result so far (two, swapped), and the layer being drawn. */
  private scratch: RenderTarget[] = [];
  /** While true the preview draws the area around a turned photo dark (used while cropping). */
  showOutside = false;
  private readonly floatMipmaps: boolean;
  /** The masks of the current photo, one per layer. Painting into it is how brush strokes reach the GPU. */
  readonly masks: MaskAtlas;
  private frontEnd: { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> } | null = null;
  private target: RenderTarget | null = null;
  private magnifierTarget: RenderTarget | null = null;
  /** Tone curves and HSL changes live in two small textures with one row per layer. They are kept here too. */
  private readonly curveTexture: WebGLTexture | null;
  private readonly hslTexture: WebGLTexture | null;
  private readonly curveData = new Uint8Array(LUT_ROWS * LUT_SIZE * 4);
  private readonly hslData = new Float32Array(LUT_ROWS * HSL_BANDS.length * 4);
  private readonly curveOn: boolean[] = Array.from({ length: LUT_ROWS }, () => false);
  private readonly hslOn: boolean[] = Array.from({ length: LUT_ROWS }, () => false);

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
  }

  /**
   * Sets the layer stack, from the bottom layer to the top one, and sends the curve and HSL table of every
   * layer to the GPU. Layers whose picture is not loaded yet are skipped when drawing.
   */
  setLayers(layers: readonly Layer[]): void {
    this.layers = layers;
    for (let row = 0; row < LUT_ROWS; row++) {
      const edit = layers[row]?.edit;
      this.curveOn[row] = edit !== undefined && !isDefaultCurve(edit.curve);
      this.hslOn[row] = edit !== undefined && !isDefaultHsl(edit.hsl);
      if (edit && this.curveOn[row]) this.curveData.set(buildLut(edit.curve), row * LUT_SIZE * 4);
      if (edit && this.hslOn[row]) {
        const values = hslUniform(edit.hsl);
        for (let band = 0; band < HSL_BANDS.length; band++) {
          this.hslData.set(values.subarray(band * 3, band * 3 + 3), (row * HSL_BANDS.length + band) * 4);
        }
      }
    }
    this.uploadLooks();
  }

  /** Shows the mask of the layer at this place in the stack as a red overlay in the preview. -1 shows none. */
  setMaskOverlay(layerIndex: number): void { this.overlaySlot = layerIndex; }

  /** The picture an image layer shows: the photo, or a picture that was added. Null while it is not loaded. */
  private sourceOf(layer: Layer): Source | null {
    if (layer.kind !== 'image' || !layer.imageId) return null;
    if (layer.imageId === BASE_IMAGE) {
      return this.texture ? { texture: this.texture, width: this.textureWidth, height: this.textureHeight, linear: this.linearInput } : null;
    }
    return this.pictures.get(layer.imageId) ?? null;
  }

  /** The texture the develop shader reads for an image layer: the result of its last pass, or the picture itself. */
  private inputOf(layer: Layer, source: Source): WebGLTexture {
    const entry = this.graphs.get(layer.id);
    return (entry && entry.source === source.texture ? entry.graph.output : null) ?? source.texture;
  }

  /** Forgets every cached pass result. The photo changed, so they belong to a picture that is gone. */
  private resetPasses(): void {
    this.passJob++;
    for (const entry of this.graphs.values()) entry.graph.setSource(null);
    this.graphs.clear();
  }

  /**
   * Brings the passes before the develop shader (noise reduction and sharpening) of every layer that has a
   * picture in line with its settings. Each pass keeps its result, so only what changed is computed again.
   * Resolves to true when the new results are in use, and to false when the request was replaced by a newer
   * one or the photo changed. While it runs, the previous results stay on screen.
   */
  async setLayerPasses(layers: readonly Layer[]): Promise<boolean> {
    const job = ++this.passJob;
    const wanted = new Set<string>();
    for (const layer of layers) {
      const source = hasPicture(layer) ? this.sourceOf(layer) : null;
      if (!source) continue;
      const { denoise, sharpen } = layer.edit;
      if (source.linear && !this.floatMipmaps && !(isNeutralDenoise(denoise) && isNeutralSharpen(sharpen))) {
        throw new Error('This GPU cannot run noise reduction or sharpening on RAW data.');
      }
      wanted.add(layer.id);
      let entry = this.graphs.get(layer.id);
      if (!entry) {
        entry = { graph: new RenderGraph(this.gl, this.vao, [denoiseStage, sharpenStage], (vertex, fragment) => this.createProgram(vertex, fragment)), source: null };
        this.graphs.set(layer.id, entry);
      }
      if (entry.source !== source.texture) {
        entry.graph.setSource({ texture: source.texture, width: source.width, height: source.height, linear: source.linear });
        entry.source = source.texture;
      }
      const done = await entry.graph.configure({ denoise, sharpen });
      if (!done || job !== this.passJob) return false;
    }
    for (const [id, entry] of this.graphs) {
      if (wanted.has(id)) continue;
      entry.graph.setSource(null); // the layer is gone
      this.graphs.delete(id);
    }
    return true;
  }

  /**
   * Gives an image layer its picture. Calling it again with the same id replaces the picture. The caller
   * keeps the picture small enough for the GPU (see `maxTextureSize`).
   */
  setLayerImage(imageId: string, bitmap: ImageBitmap): void {
    const { gl } = this;
    const texture = gl.createTexture();
    if (!texture) throw new Error('Could not create a texture for the layer.');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const old = this.pictures.get(imageId);
    if (old) gl.deleteTexture(old.texture);
    this.pictures.set(imageId, { texture, width: bitmap.width, height: bitmap.height, linear: false });
  }

  hasLayerImage(imageId: string): boolean { return this.pictures.has(imageId); }

  /** Frees the pictures that are not in `keep`. */
  releaseLayerImages(keep: ReadonlySet<string>): void {
    for (const [id, picture] of this.pictures) {
      if (keep.has(id)) continue;
      this.gl.deleteTexture(picture.texture);
      this.pictures.delete(id);
    }
  }

  /** Makes a finished texture the photo, or (with `target`) the picture of an image layer. */
  private commitTexture(texture: WebGLTexture, width: number, height: number, linear: boolean, target?: string): void {
    const { gl } = this;
    if (target !== undefined) {
      const old = this.pictures.get(target);
      if (old) gl.deleteTexture(old.texture);
      this.pictures.set(target, { texture, width, height, linear });
      return;
    }
    this.resetPasses(); // the old results belong to the photo that is replaced
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = texture;
    this.textureWidth = width;
    this.textureHeight = height;
    this.linearInput = linear;
  }

  setImage(bitmap: ImageBitmap): void {
    const gl = this.gl;
    this.resetPasses(); // the old results belong to the photo that is replaced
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
   * breathe. The new texture replaces the current one only when the upload is complete. With `target` (a
   * picture id) the result becomes the picture of an image layer, and the photo is left alone.
   */
  async setLinearImage(image: LinearImage, target?: string): Promise<void> {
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
    this.commitTexture(texture, width, height, true, target);
  }

  /**
   * RAWit's own RAW front end. Uploads the sensor mosaic and runs a shader pass over it: black level,
   * demosaicing, as-shot white balance, camera matrix and orientation. The result is linear sRGB in a
   * 16-bit float texture, the same kind of data setLinearImage takes, so the develop shader is unchanged.
   * Throws when the GPU cannot do this, and the caller then falls back to LibRaw's image.
   */
  async setMosaicImage(mosaic: RawMosaic, target?: string): Promise<{ width: number; height: number }> {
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
      this.commitTexture(output, width, height, true, target);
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
  draw(view: View, split = -1, clip = false): void {
    const { gl } = this;
    gl.clearColor(0.11, 0.11, 0.11, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.texture || !view.hasImage) return;
    this.renderScene(
      view, null, this.canvas.width, this.canvas.height, [view.cx, view.cy, view.zoom, view.width, view.height],
      split < 0 ? -1 : split * this.canvas.width, clip, PREVIEW_BACKGROUND, true,
    );
  }

  /**
   * Renders the whole edited image into a small offscreen target and builds a histogram from it.
   * It depends only on the image and the edits, so call it when those change, not on pan or zoom.
   */
  readHistogram(view: View): Histogram | null {
    if (!this.texture || !view.hasImage) return null;
    const { gl } = this;
    const scale = HISTOGRAM_SIZE / Math.max(view.imageWidth, view.imageHeight);
    const width = Math.max(1, Math.round(view.imageWidth * scale));
    const height = Math.max(1, Math.round(view.imageHeight * scale));
    const target = this.ensureTarget(width, height);

    this.renderScene(
      view, target.framebuffer, width, height, [view.imageWidth / 2, view.imageHeight / 2, width / view.imageWidth, width, height],
      -1, false, PREVIEW_BACKGROUND, false,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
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
  readRegion(view: View, fx: number, fy: number, zoom: number, size: number): Uint8Array | null {
    if (!this.texture || !view.hasImage) return null;
    const { gl } = this;
    if (!this.magnifierTarget || this.magnifierTarget.width !== size) {
      if (this.magnifierTarget) this.deleteTarget(this.magnifierTarget);
      this.magnifierTarget = this.createTarget(size, size);
    }
    const target = this.magnifierTarget;
    // Whole-pixel centers keep the photo's pixels aligned with the screen's at 100%.
    this.renderScene(
      view, target.framebuffer, size, size, [Math.round(fx), Math.round(fy), zoom, size, size],
      -1, false, PREVIEW_BACKGROUND, false, zoom > 1,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, target.pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    return target.pixels;
  }

  /**
   * Renders the edited image at width × height in horizontal bands and hands each band to
   * `onBand`. Between bands it yields to the browser, so the page stays responsive and a
   * progress bar can update. Throws an AbortError when the signal is aborted.
   */
  async exportImage(view: View, width: number, height: number, options: ExportBandOptions): Promise<void> {
    if (!this.texture || !view.hasImage) throw new Error('There is no image to export.');
    const { gl } = this;
    const bandRows = Math.max(1, Math.min(height, Math.floor(BAND_PIXELS / width)));
    const target = this.createTarget(width, bandRows);
    const scale = width / view.imageWidth; // output pixels per image pixel
    try {
      for (let y = 0; y < height; y += bandRows) {
        options.signal?.throwIfAborted();
        const rows = Math.min(bandRows, height - y);
        // Center the "camera" on this band so output rows y to y + rows fill the target exactly.
        this.renderScene(
          view, target.framebuffer, width, rows, [view.imageWidth / 2, (y + rows / 2) / scale, scale, width, rows],
          -1, false, EXPORT_BACKGROUND, false,
        );
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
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

  private scratchTargets(width: number, height: number): [RenderTarget, RenderTarget, RenderTarget] {
    if (this.scratch.length === 3 && this.scratch[0].width === width && this.scratch[0].height === height) {
      return [this.scratch[0], this.scratch[1], this.scratch[2]];
    }
    for (const target of this.scratch) this.deleteTarget(target);
    // Half floats keep the picture smooth when several adjustment layers work on it one after the other.
    this.scratch = [0, 1, 2].map(() => this.createTarget(width, height, false, this.floatMipmaps));
    return [this.scratch[0], this.scratch[1], this.scratch[2]];
  }

  /** The layers that take part in drawing: visible, not fully transparent, and (for a picture) loaded. */
  private drawable(): Array<{ layer: Layer; index: number; source: Source | null }> {
    const list: Array<{ layer: Layer; index: number; source: Source | null }> = [];
    this.layers.forEach((layer, index) => {
      if (!layer.visible || layer.opacity <= 0) return;
      if (layer.kind === 'adjustment') {
        const { params, curve, hsl } = layer.edit;
        const neutral = isDefaultCurve(curve) && isDefaultHsl(hsl) && JSON.stringify(params) === JSON.stringify(defaultParams());
        if (!neutral) list.push({ layer, index, source: null });
        return;
      }
      const source = this.sourceOf(layer);
      if (source) list.push({ layer, index, source });
    });
    return list;
  }

  /**
   * Draws the edited photo, with all its layers, into `destination` (null is the canvas). `camera` is what
   * `setView` takes.
   *
   * A photo with one plain layer is developed straight into the destination. With more layers every layer is
   * developed into a scratch target (an adjustment layer reads the result so far as its picture), then drawn
   * over the result so far with its mask, opacity and blend mode. The last layer goes straight to the
   * destination, unless the overlay or the clipping warning needs one more step.
   */
  private renderScene(
    view: View, destination: WebGLFramebuffer | null, width: number, height: number,
    camera: readonly [number, number, number, number, number],
    splitX: number, clip: boolean, background: readonly [number, number, number], preview: boolean,
    nearest = false,
  ): void {
    const { gl } = this;
    const entries = this.drawable();
    const develop = (
      entry: { layer: Layer; index: number; source: Source | null }, framebuffer: WebGLFramebuffer | null,
      below: WebGLTexture | null, flatten: boolean, withClip: boolean, neutral = false,
    ): void => {
      const { layer, index, source } = entry;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, width, height);
      const texture = below ?? (source ? (neutral ? source.texture : this.inputOf(layer, source)) : null);
      if (!texture) return;
      this.prepare(neutral ? { ...layer, edit: defaultLayerEdit() } : layer, index, texture, source?.linear ?? false, below !== null, flatten, splitX, withClip, background, preview && showsPhoto(layer) && this.showOutside, neutral);
      if (nearest) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.setView(view, ...camera);
      this.setPlacement(view, layer);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (nearest) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    };

    if (entries.length === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, destination);
      gl.viewport(0, 0, width, height);
      gl.clearColor(background[0], background[1], background[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    const plain = (layer: Layer): boolean => showsPhoto(layer) && layer.opacity >= 100 && !layer.mask && layer.blend === 'normal';
    const overlayLayer = preview && this.overlaySlot >= 0 ? this.layers[this.overlaySlot] : undefined;
    const needFinish = clip || (overlayLayer?.mask != null);
    // The overlay is drawn in an extra step, so it needs the general path even for a stack that is only the plain photo.
    if (entries.length === 1 && plain(entries[0].layer) && overlayLayer?.mask == null) { develop(entries[0], destination, null, true, clip); return; }

    const [a, b, d] = this.scratchTargets(width, height);
    let below = a;
    let start = 0;
    if (plain(entries[0].layer)) {
      develop(entries[0], a.framebuffer, null, true, false); // the first layer goes straight on the background
      start = 1;
    } else if (isBaseLayer(entries[0].layer)) {
      // The photo layer has a mask, opacity or blend mode. Under it lies the photo as it was opened, so a mask
      // limits where its edit shows, like in Lightroom, instead of hiding the photo.
      develop(entries[0], a.framebuffer, null, true, false, true);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, a.framebuffer);
      gl.viewport(0, 0, width, height);
      gl.clearColor(background[0], background[1], background[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    for (let k = start; k < entries.length; k++) {
      const entry = entries[k];
      const last = k === entries.length - 1;
      develop(entry, d.framebuffer, entry.layer.kind === 'adjustment' ? below.texture : null, false, false);
      const spare = below === a ? b : a;
      const out = last ? (needFinish ? spare : null) : spare;
      this.drawLayer(view, entry, below.texture, d.texture, out ? out.framebuffer : destination, width, height, camera, splitX);
      if (out) below = out;
    }
    if (needFinish) this.drawFinish(view, below.texture, destination, width, height, camera, clip, overlayLayer);
  }

  /** Tells the develop shader where an added picture sits on the photo. A layer that shows the photo itself has no placement. */
  private setPlacement(view: View, layer: Layer): void {
    const { gl, uniforms: u } = this;
    if (layer.kind !== 'image' || showsPhoto(layer)) {
      gl.uniform4f(u.uPlace, 0, 0, 0, 0);
      return;
    }
    const crop = view.cropUniforms();
    const width = layer.scale * Math.max(crop.srcW, crop.srcH);
    const turn = (layer.angle * Math.PI) / 180;
    gl.uniform4f(u.uPlace, layer.cx * crop.srcW, layer.cy * crop.srcH, width, width / layer.aspect);
    gl.uniform2f(u.uPlaceRot, Math.cos(turn), Math.sin(turn));
  }

  /** Draws a developed layer over `base` with its mask, opacity and blend mode. */
  private drawLayer(
    view: View, entry: { layer: Layer; index: number }, base: WebGLTexture, developed: WebGLTexture,
    destination: WebGLFramebuffer | null, width: number, height: number,
    camera: readonly [number, number, number, number, number], splitX: number,
  ): void {
    const { gl } = this;
    const { layer, index } = entry;
    if (!this.layerProgram) {
      this.layerProgram = this.createProgram(VERT, LAYER_FRAG);
      for (const name of LAYER_UNIFORMS) this.layerUniforms[name] = gl.getUniformLocation(this.layerProgram, name);
    }
    const u = this.layerUniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.layerProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, base);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, developed);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks.texture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uBase, 5);
    gl.uniform1i(u.uDev, 4);
    gl.uniform1i(u.uMasks, 1);
    this.setView(view, ...camera, u);
    gl.uniform4f(u.uPlace, 0, 0, 0, 0);
    gl.uniform1i(u.uMaskSlot, layer.mask ? index : -1);
    gl.uniform1f(u.uMaskAmount, layer.mask ? layer.mask.amount / 100 : 1);
    gl.uniform1f(u.uMaskInvert, layer.mask?.invert ? 1 : 0);
    gl.uniform1f(u.uOpacity, layer.opacity / 100);
    gl.uniform1i(u.uBlend, blendIndex(layer.blend));
    gl.uniform1f(u.uCutToPhoto, layer.kind === 'image' && !showsPhoto(layer) ? 1 : 0);
    gl.uniform1f(u.uSplitX, splitX);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Draws the mask overlay and the clipping warning over a finished picture. */
  private drawFinish(
    view: View, finished: WebGLTexture, destination: WebGLFramebuffer | null, width: number, height: number,
    camera: readonly [number, number, number, number, number], clip: boolean, overlayLayer: Layer | undefined,
  ): void {
    const { gl } = this;
    if (!this.finishProgram) {
      this.finishProgram = this.createProgram(VERT, FINISH_FRAG);
      for (const name of LAYER_UNIFORMS) this.finishUniforms[name] = gl.getUniformLocation(this.finishProgram, name);
    }
    const u = this.finishUniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.finishProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, finished);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks.texture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uBase, 5);
    gl.uniform1i(u.uMasks, 1);
    this.setView(view, ...camera, u);
    gl.uniform4f(u.uPlace, 0, 0, 0, 0);
    gl.uniform1i(u.uMaskSlot, overlayLayer?.mask ? this.overlaySlot : -1);
    gl.uniform1f(u.uMaskAmount, overlayLayer?.mask ? overlayLayer.mask.amount / 100 : 1);
    gl.uniform1f(u.uMaskInvert, overlayLayer?.mask?.invert ? 1 : 0);
    gl.uniform1f(u.uClip, clip ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Binds the program, the picture and the edit uniforms of one layer. */
  private prepare(
    layer: Layer, row: number, texture: WebGLTexture, linear: boolean, screenSource: boolean, flatten: boolean,
    splitX: number, clip: boolean, background: readonly [number, number, number], outside: boolean, neutral = false,
  ): void {
    const { gl, uniforms: u } = this;
    const params = layer.edit.params;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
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
    gl.uniform1f(u.uLinearInput, linear ? 1 : 0);
    gl.uniform1f(u.uOutside, outside ? 1 : 0);
    gl.uniform1f(u.uFlatten, flatten ? 1 : 0);
    gl.uniform1f(u.uScreenSource, screenSource ? 1 : 0);

    // Tone curves on unit 2 and HSL changes on unit 3, one row per layer.
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.hslTexture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uCurve, 2);
    gl.uniform1i(u.uHslTex, 3);
    gl.uniform1i(u.uRow, row);
    gl.uniform1f(u.uCurveOn, !neutral && this.curveOn[row] ? 1 : 0);
    gl.uniform1f(u.uHslOn, !neutral && this.hslOn[row] ? 1 : 0);
  }

  /** Sets where the frame sits on the target. The crop of `view` decides which part of the photo the frame shows. */
  private setView(
    view: View, cx: number, cy: number, zoom: number, viewW: number, viewH: number,
    u: Readonly<Record<string, WebGLUniformLocation | null>> = this.uniforms,
  ): void {
    const { gl } = this;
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
  private createTarget(width: number, height: number, withPixels = true, half = false): RenderTarget {
    const { gl } = this;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) throw new Error('Could not create an offscreen render target.');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { framebuffer, texture, width, height, pixels: withPixels ? new Uint8Array(width * height * 4) : new Uint8Array(0) };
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

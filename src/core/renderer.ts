import type { EditParams } from '../state/edit-params';
import { computeHistogram, type Histogram } from './histogram';
import { FRAG, VERT } from './shaders';
import type { View } from './view';

const UNIFORM_NAMES = [
  'uImg', 'uCenter', 'uZoom', 'uView', 'uTex',
  'uExposure', 'uContrast', 'uSaturation', 'uTemperature', 'uVignette', 'uSplitX', 'uClip',
] as const;
type UniformName = (typeof UNIFORM_NAMES)[number];

/** Longest side of the small offscreen render used to compute the histogram. */
const HISTOGRAM_SIZE = 256;

interface HistogramTarget {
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
  private target: HistogramTarget | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.program = this.createProgram(VERT, FRAG);
    for (const name of UNIFORM_NAMES) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.vao = gl.createVertexArray();
  }

  setImage(bitmap: ImageBitmap): void {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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
    this.prepare(params, split < 0 ? -1 : split * this.canvas.width, clip);
    this.setView(view.imageWidth, view.imageHeight, view.cx, view.cy, view.zoom, view.width, view.height);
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
    this.setView(view.imageWidth, view.imageHeight, view.imageWidth / 2, view.imageHeight / 2, width / view.imageWidth, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, target.pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    return computeHistogram(target.pixels);
  }

  /** Binds the program, the image texture and the edit uniforms shared by every draw. */
  private prepare(params: EditParams, splitX: number, clip: boolean): void {
    const { gl, uniforms: u } = this;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1f(u.uExposure, params.exposure);
    gl.uniform1f(u.uContrast, params.contrast / 100);
    gl.uniform1f(u.uSaturation, params.saturation / 100);
    gl.uniform1f(u.uTemperature, params.temperature / 100);
    gl.uniform1f(u.uVignette, params.vignette / 100);
    gl.uniform1f(u.uSplitX, splitX);
    gl.uniform1f(u.uClip, clip ? 1 : 0);
  }

  private setView(imgW: number, imgH: number, cx: number, cy: number, zoom: number, viewW: number, viewH: number): void {
    const { gl, uniforms: u } = this;
    gl.uniform2f(u.uImg, imgW, imgH);
    gl.uniform2f(u.uCenter, cx, cy);
    gl.uniform1f(u.uZoom, zoom);
    gl.uniform2f(u.uView, viewW, viewH);
  }

  private ensureTarget(width: number, height: number): HistogramTarget {
    if (this.target && this.target.width === width && this.target.height === height) return this.target;
    const { gl } = this;
    if (this.target) {
      gl.deleteFramebuffer(this.target.framebuffer);
      gl.deleteTexture(this.target.texture);
    }
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) throw new Error('Could not create the histogram render target.');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.target = { framebuffer, texture, width, height, pixels: new Uint8Array(width * height * 4) };
    return this.target;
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

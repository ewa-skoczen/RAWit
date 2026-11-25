import type { EditParams } from '../state/edit-params';
import { FRAG, VERT } from './shaders';
import type { View } from './view';

const UNIFORM_NAMES = [
  'uImg', 'uCenter', 'uZoom', 'uView', 'uTex',
  'uExposure', 'uContrast', 'uSaturation', 'uTemperature', 'uVignette', 'uSplitX',
] as const;
type UniformName = (typeof UNIFORM_NAMES)[number];

/** Owns all WebGL2 state: context, shader program and the image texture. */
export class Renderer {
  readonly maxTextureSize: number;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject | null;
  private readonly uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
  private texture: WebGLTexture | null = null;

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

  /** `split`: -1 draws only the edit, 0 to 1 shows the original on that fraction of the width. */
  draw(view: View, params: EditParams, split = -1): void {
    const { gl, uniforms: u } = this;
    gl.clearColor(0.11, 0.11, 0.11, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.texture || !view.hasImage) return;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.uTex, 0);
    gl.uniform2f(u.uImg, view.imageWidth, view.imageHeight);
    gl.uniform2f(u.uCenter, view.cx, view.cy);
    gl.uniform1f(u.uZoom, view.zoom);
    gl.uniform2f(u.uView, view.width, view.height);
    gl.uniform1f(u.uExposure, params.exposure);
    gl.uniform1f(u.uContrast, params.contrast / 100);
    gl.uniform1f(u.uSaturation, params.saturation / 100);
    gl.uniform1f(u.uTemperature, params.temperature / 100);
    gl.uniform1f(u.uVignette, params.vignette / 100);
    gl.uniform1f(u.uSplitX, split < 0 ? -1 : split * this.canvas.width);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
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

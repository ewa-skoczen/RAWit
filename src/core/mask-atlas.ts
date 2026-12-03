import { MAX_MASKS, type BrushStroke, type Mask } from '../state/masks';
import { FRONT_VERT } from './raw-frontend';
import { StampWalker } from './stamp-walker';

/** Masks are stored at most this large, whatever the photo's size. They are sampled with smoothing. */
const MAX_SIZE = 3072;
/** Four masks fit in one RGBA layer. */
const LAYERS = Math.ceil(MAX_MASKS / 4);

/** One soft round stamp per instance: x, y, radius (mask pixels) and flow. */
const STAMP_VERT = /* glsl */ `#version 300 es
in vec4 aStamp;
uniform vec2 uSize;
out vec2 vLocal;
out float vFlow;
void main(){
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vLocal = corner;
  vFlow = aStamp.w;
  vec2 position = aStamp.xy + corner * aStamp.z;
  gl_Position = vec4(position / uSize * 2.0 - 1.0, 0.0, 1.0);
}`;

const STAMP_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform float uHardness;
in vec2 vLocal;
in float vFlow;
out vec4 o;
void main(){
  float d = length(vLocal);
  if (d > 1.0) discard;
  o = vec4(1.0, 1.0, 1.0, vFlow * (1.0 - smoothstep(min(uHardness, 0.999), 1.0, d)));
}`;

const GRADIENT_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform int uKind;        // 0 linear, 1 radial
uniform vec4 uGeometry;   // in mask pixels
uniform float uFeather;
out vec4 o;
void main(){
  vec2 p = gl_FragCoord.xy; // mask pixels, y counted from the top row like the image
  float v;
  if (uKind == 0) {
    vec2 a = uGeometry.xy;
    vec2 ab = uGeometry.zw - a;
    float t = dot(p - a, ab) / max(dot(ab, ab), 1e-6); // 0 at the start point, 1 at the end point
    v = 1.0 - smoothstep(0.0, 1.0, t);
  } else {
    float d = length((p - uGeometry.xy) / max(uGeometry.zw, vec2(1.0))); // 1 on the ellipse edge
    v = 1.0 - smoothstep(min(1.0 - uFeather, 0.999), 1.0, d);
  }
  o = vec4(v);
}`;

interface Program { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> }

/** Paints one stroke into the atlas as pointer events arrive. */
export class StrokePainter {
  private readonly walker: StampWalker;

  constructor(private readonly atlas: MaskAtlas, private readonly channel: number, private readonly brush: BrushStroke) {
    this.walker = new StampWalker(atlas.width, atlas.height, brush);
  }

  add(nx: number, ny: number, pressure = 1): void {
    const stamps = this.walker.add(nx, ny, pressure);
    if (stamps.length) this.atlas.drawStamps(this.channel, this.brush, stamps);
  }
}

/**
 * Holds all masks of a photo in an RGBA8 texture array: four masks per layer, one per channel (red, green, blue, alpha).
 * Brush strokes are drawn with instanced stamps, gradients are computed per pixel. Both are
 * rendered on the GPU, and the strokes themselves stay in the edit state as plain data.
 */
export class MaskAtlas {
  width = 1;
  height = 1;
  private tex: WebGLTexture;
  private framebuffer: WebGLFramebuffer | null = null;
  private sized = false;
  private stamp: Program | null = null;
  private gradient: Program | null = null;
  private stampVao: WebGLVertexArrayObject | null = null;
  private stampBuffer: WebGLBuffer | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const texture = gl.createTexture();
    if (!texture) throw new Error('Could not create the mask texture.');
    this.tex = texture;
    this.allocate(1, 1);
  }

  get texture(): WebGLTexture { return this.tex; }

  /** Sizes the atlas for a photo. Returns true when it changed, which also clears every mask. */
  resize(imageWidth: number, imageHeight: number): boolean {
    const scale = Math.min(1, MAX_SIZE / Math.max(imageWidth, imageHeight));
    const width = Math.max(1, Math.round(imageWidth * scale));
    const height = Math.max(1, Math.round(imageHeight * scale));
    if (this.sized && width === this.width && height === this.height) return false;
    this.allocate(width, height);
    this.sized = true;
    return true;
  }

  /** Empties a channel and draws a mask into it from its data. */
  rebuild(channel: number, mask: Mask | undefined): void {
    this.clearChannel(channel);
    if (!mask) return;
    if (mask.kind === 'brush') {
      for (const stroke of mask.strokes) {
        const walker = new StampWalker(this.width, this.height, stroke);
        const stamps: number[] = [];
        for (let i = 0; i + 2 < stroke.points.length; i += 3) {
          stamps.push(...walker.add(stroke.points[i], stroke.points[i + 1], stroke.points[i + 2]));
        }
        if (stamps.length) this.drawStamps(channel, stroke, stamps);
      }
    } else {
      this.bakeGradient(channel, mask.kind, mask.geometry, mask.feather / 100);
    }
  }

  clearChannel(channel: number): void {
    const { gl } = this;
    const saved = this.begin(channel);
    this.maskChannel(channel);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.end(saved);
  }

  drawStamps(channel: number, brush: BrushStroke, stamps: number[]): void {
    const { gl } = this;
    const stamp = this.stampProgram();
    const data = new Float32Array(stamps);
    const saved = this.begin(channel);
    gl.useProgram(stamp.program);
    gl.uniform2f(stamp.uniforms.uSize, this.width, this.height);
    gl.uniform1f(stamp.uniforms.uHardness, brush.hardness);
    this.maskChannel(channel);
    gl.enable(gl.BLEND);
    if (brush.erase) gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.stampVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.length / 4);
    gl.bindVertexArray(null);
    this.end(saved);
  }

  /** Writes a gradient into a channel. Geometry is normalized, see the Mask type. */
  bakeGradient(channel: number, kind: 'linear' | 'radial', geometry: number[], feather: number): void {
    if (geometry.length < 4) { this.clearChannel(channel); return; }
    const { gl } = this;
    const gradient = this.gradientProgram();
    const [a, b, c, d] = geometry;
    const saved = this.begin(channel);
    gl.useProgram(gradient.program);
    gl.uniform1i(gradient.uniforms.uKind, kind === 'linear' ? 0 : 1);
    gl.uniform4f(gradient.uniforms.uGeometry, a * this.width, b * this.height, c * this.width, d * this.height);
    gl.uniform1f(gradient.uniforms.uFeather, feather);
    this.maskChannel(channel);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.end(saved);
  }

  private allocate(width: number, height: number): void {
    const { gl } = this;
    this.width = width;
    this.height = height;
    gl.activeTexture(gl.TEXTURE1); // unit 1 is where the develop shader reads the masks
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, width, height, LAYERS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    this.framebuffer ??= gl.createFramebuffer();
  }

  /** Only the color channel of the mask being drawn is written. Channels 0 to 3 are layer 0, 4 to 7 are layer 1. */
  private maskChannel(channel: number): void {
    const c = channel & 3;
    this.gl.colorMask(c === 0, c === 1, c === 2, c === 3);
  }

  /** Renders into the layer that holds this mask. Returns the viewport to restore afterwards. */
  private begin(channel: number): Int32Array {
    const { gl } = this;
    const saved = gl.getParameter(gl.VIEWPORT) as Int32Array;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, 0, channel >> 2);
    gl.viewport(0, 0, this.width, this.height);
    return saved;
  }

  private end(saved: Int32Array): void {
    const { gl } = this;
    gl.colorMask(true, true, true, true);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(saved[0], saved[1], saved[2], saved[3]);
  }

  private compile(vertex: string, fragment: string, uniforms: string[]): Program {
    const { gl } = this;
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create a program.');
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Could not create a shader.');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compile error.');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Program link error.');
    return { program, uniforms: Object.fromEntries(uniforms.map((name) => [name, gl.getUniformLocation(program, name)])) };
  }

  private stampProgram(): Program {
    if (this.stamp) return this.stamp;
    const { gl } = this;
    this.stamp = this.compile(STAMP_VERT, STAMP_FRAG, ['uSize', 'uHardness']);
    this.stampVao = gl.createVertexArray();
    this.stampBuffer = gl.createBuffer();
    const location = gl.getAttribLocation(this.stamp.program, 'aStamp');
    gl.bindVertexArray(this.stampVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(location, 1);
    gl.bindVertexArray(null);
    return this.stamp;
  }

  private gradientProgram(): Program {
    this.gradient ??= this.compile(FRONT_VERT, GRADIENT_FRAG, ['uKind', 'uGeometry', 'uFeather']);
    return this.gradient;
  }
}

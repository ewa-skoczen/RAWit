import type { Denoise } from '../state/denoise';

/** One triangle that covers the target, so no vertex buffer is needed. */
export const DENOISE_VERT = /* glsl */ `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Noise reduction, one pass over the photo before it is developed. It works in an sRGB-like encoding, where
 * noise has about the same size in shadows and highlights (RAW data is encoded first and decoded after).
 *  - Luminance: a bilateral filter over 7 × 7 pixels. A neighbor counts less the farther it is and the more it
 *    differs in color, so smooth areas are averaged and edges are kept. "Detail" puts back the part of the
 *    change that is too large to be noise (texture and edges), and leaves the small part (grain) smoothed.
 *  - Color: the same idea on the two chroma channels, over 17 × 17 pixels sampled every second pixel, guided
 *    by brightness so color does not bleed across edges.
 */
export const DENOISE_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform ivec2 uSize;
uniform float uLinear;   // 1 when the source holds linear light (RAW data)
uniform float uLuma;     // 0 to 1
uniform float uChroma;   // 0 to 1
uniform float uDetail;   // 0 to 1
out vec4 o;

vec3 toLinear(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

vec4 fetchRaw(ivec2 p){ return texelFetch(uSrc, clamp(p, ivec2(0), uSize - 1), 0); }
vec3 fetchP(ivec2 p){
  vec3 c = fetchRaw(p).rgb;
  return uLinear > 0.5 ? toSrgb(max(c, 0.0)) : c;
}

// Brightness and two color differences, which is what noise reduction wants to treat separately.
vec3 toYcc(vec3 c){ float y = dot(c, vec3(0.299, 0.587, 0.114)); return vec3(y, c.b - y, c.r - y); }
vec3 fromYcc(vec3 t){
  float r = t.z + t.x;
  float b = t.y + t.x;
  return vec3(r, (t.x - 0.299 * r - 0.114 * b) / 0.587, b);
}

void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 source = fetchRaw(p);
  vec3 c0 = toYcc(uLinear > 0.5 ? toSrgb(max(source.rgb, 0.0)) : source.rgb);
  float luma = c0.x;
  vec2 chroma = c0.yz;

  if (uLuma > 0.0) {
    float sigmaR = mix(0.015, 0.12, uLuma);
    float sigmaS = mix(1.0, 2.2, uLuma);
    float sum = 0.0;
    float total = 0.0;
    for (int dy = -3; dy <= 3; dy++) {
      for (int dx = -3; dx <= 3; dx++) {
        vec3 q = toYcc(fetchP(p + ivec2(dx, dy)));
        vec3 d = q - c0;
        float w = exp(-float(dx * dx + dy * dy) / (2.0 * sigmaS * sigmaS))
                * exp(-(d.x * d.x + 0.5 * (d.y * d.y + d.z * d.z)) / (2.0 * sigmaR * sigmaR));
        sum += w * q.x;
        total += w;
      }
    }
    luma = sum / total;
    float residual = c0.x - luma;                                    // what the smoothing removed
    luma += residual * uDetail * mix(0.2, 1.0, smoothstep(sigmaR, 3.0 * sigmaR, abs(residual)));
  }

  if (uChroma > 0.0) {
    float sigmaS = mix(2.0, 6.0, uChroma);
    float sigmaC = mix(0.03, 0.25, uChroma);
    float sigmaY = mix(0.05, 0.2, uChroma);
    vec2 sum = vec2(0.0);
    float total = 0.0;
    for (int dy = -4; dy <= 4; dy++) {
      for (int dx = -4; dx <= 4; dx++) {
        ivec2 offset = ivec2(dx, dy) * 2;
        vec3 q = toYcc(fetchP(p + offset));
        vec2 dc = q.yz - c0.yz;
        float dY = q.x - c0.x;
        float w = exp(-float(offset.x * offset.x + offset.y * offset.y) / (2.0 * sigmaS * sigmaS))
                * exp(-dY * dY / (2.0 * sigmaY * sigmaY))
                * exp(-dot(dc, dc) / (2.0 * sigmaC * sigmaC));
        sum += w * q.yz;
        total += w;
      }
    }
    chroma = sum / total;
  }

  vec3 rgb = fromYcc(vec3(luma, chroma));
  o = vec4(uLinear > 0.5 ? toLinear(max(rgb, 0.0)) : clamp(rgb, 0.0, 1.0), source.a);
}`;

/** Roughly how many pixels one band of the pass covers. Bands keep every draw short and the page responsive. */
const BAND_PIXELS = 600_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs the noise reduction over a texture and returns a new texture of the same size (RGBA8 for 8-bit
 * photos, RGBA16F for linear RAW data), with mipmaps. The pass is drawn in bands with a pause between
 * them, so it never freezes the page, and it stops early when `cancelled()` turns true.
 */
export class DenoisePass {
  private program: WebGLProgram | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly vao: WebGLVertexArrayObject | null,
    private readonly createProgram: (vertex: string, fragment: string) => WebGLProgram,
  ) {}

  async run(
    source: WebGLTexture, width: number, height: number, linear: boolean, settings: Denoise, cancelled: () => boolean,
  ): Promise<WebGLTexture | null> {
    const { gl } = this;
    if (!this.program) {
      this.program = this.createProgram(DENOISE_VERT, DENOISE_FRAG);
      for (const name of ['uSrc', 'uSize', 'uLinear', 'uLuma', 'uChroma', 'uDetail']) {
        this.uniforms[name] = gl.getUniformLocation(this.program, name);
      }
    }
    const u = this.uniforms;

    const output = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    let kept = false;
    try {
      if (!output || !framebuffer) throw new Error('Could not create the textures for noise reduction.');
      const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
      gl.bindTexture(gl.TEXTURE_2D, output);
      gl.texStorage2D(gl.TEXTURE_2D, levels, linear ? gl.RGBA16F : gl.RGBA8, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('This GPU cannot render the noise reduction target.');
      }

      gl.viewport(0, 0, width, height);
      gl.useProgram(this.program);
      gl.bindVertexArray(this.vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source); // the output is not bound for reading while it is drawn to
      gl.uniform1i(u.uSrc, 0);
      gl.uniform2i(u.uSize, width, height);
      gl.uniform1f(u.uLinear, linear ? 1 : 0);
      gl.uniform1f(u.uLuma, settings.luminance / 100);
      gl.uniform1f(u.uChroma, settings.color / 100);
      gl.uniform1f(u.uDetail, settings.detail / 100);
      gl.enable(gl.SCISSOR_TEST);

      const rows = Math.max(1, Math.floor(BAND_PIXELS / width));
      for (let y = 0; y < height; y += rows) {
        if (cancelled()) return null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer); // other code runs while the pass pauses between bands
        gl.viewport(0, 0, width, height);
        gl.useProgram(this.program);
        gl.bindVertexArray(this.vao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, y, width, Math.min(rows, height - y));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        await sleep(0);
      }

      // Wait for the GPU without blocking the page, so the first frame with the result does not stall.
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      while (fence) {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED || status === gl.WAIT_FAILED) break;
        if (cancelled()) { gl.deleteSync(fence); return null; }
        await sleep(8);
      }
      if (fence) gl.deleteSync(fence);
      if (cancelled()) return null;

      gl.bindTexture(gl.TEXTURE_2D, output);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      kept = true;
      return output;
    } finally {
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.gl.canvas.width, this.gl.canvas.height);
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (output && !kept) gl.deleteTexture(output);
    }
  }
}

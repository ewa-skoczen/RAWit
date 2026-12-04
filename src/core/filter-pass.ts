/** One triangle that covers the target, so no vertex buffer is needed. */
export const FULLSCREEN_VERT = /* glsl */ `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** The picture a pass reads. `linear` is true for linear-light RAW data (RGBA16F), false for sRGB-encoded 8-bit data. */
export interface PassInput {
  texture: WebGLTexture;
  width: number;
  height: number;
  linear: boolean;
}

/** Roughly how many pixels one band of a pass covers. Bands keep every draw short and the page responsive. */
const BAND_PIXELS = 600_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs a fragment shader over a whole picture and returns a new texture of the same size and kind (RGBA8 or
 * RGBA16F) with mipmaps. The shader reads `uSrc` (texture unit 0), `uSize` (ivec2) and `uLinear` (float),
 * which are set here, plus whatever `setUniforms` sets. The pass is drawn in bands with a pause between them,
 * so it never freezes the page, and it stops early (returning null) when `cancelled()` turns true.
 */
export async function runFilterPass(
  gl: WebGL2RenderingContext,
  vao: WebGLVertexArrayObject | null,
  program: WebGLProgram,
  input: PassInput,
  setUniforms: (program: WebGLProgram) => void,
  cancelled: () => boolean,
): Promise<WebGLTexture | null> {
  const { width, height, linear } = input;
  const output = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let kept = false;
  try {
    if (!output || !framebuffer) throw new Error('Could not create the textures for a filter pass.');
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    gl.bindTexture(gl.TEXTURE_2D, output);
    gl.texStorage2D(gl.TEXTURE_2D, levels, linear ? gl.RGBA16F : gl.RGBA8, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('This GPU cannot render the target of a filter pass.');
    }

    const rows = Math.max(1, Math.floor(BAND_PIXELS / width));
    for (let y = 0; y < height; y += rows) {
      if (cancelled()) return null;
      // Other code runs while the pass pauses between bands, so everything is bound again for each band.
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, width, height);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, input.texture); // the output is not bound for reading while it is drawn to
      gl.uniform1i(gl.getUniformLocation(program, 'uSrc'), 0);
      gl.uniform2i(gl.getUniformLocation(program, 'uSize'), width, height);
      gl.uniform1f(gl.getUniformLocation(program, 'uLinear'), linear ? 1 : 0);
      setUniforms(program);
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
    const canvas = gl.canvas as HTMLCanvasElement;
    gl.viewport(0, 0, canvas.width, canvas.height);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    if (output && !kept) gl.deleteTexture(output);
  }
}

/** GLSL shared by the filter shaders: conversion between linear light and an sRGB-like encoding, and brightness plus two color differences. */
export const FILTER_GLSL = /* glsl */ `
vec3 toLinear(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec4 fetchRaw(ivec2 p){ return texelFetch(uSrc, clamp(p, ivec2(0), uSize - 1), 0); }
vec3 fetchP(ivec2 p){
  vec3 c = fetchRaw(p).rgb;
  return uLinear > 0.5 ? toSrgb(max(c, 0.0)) : c;
}
vec3 toYcc(vec3 c){ float y = dot(c, vec3(0.299, 0.587, 0.114)); return vec3(y, c.b - y, c.r - y); }
vec3 fromYcc(vec3 t){
  float r = t.z + t.x;
  float b = t.y + t.x;
  return vec3(r, (t.x - 0.299 * r - 0.114 * b) / 0.587, b);
}
vec4 storeP(vec3 rgb, float a){
  return vec4(uLinear > 0.5 ? toLinear(max(rgb, 0.0)) : clamp(rgb, 0.0, 1.0), a);
}
`;

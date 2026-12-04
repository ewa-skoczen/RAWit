import { defineStage, type AnyStage } from './render-graph';
import { FILTER_GLSL } from './filter-pass';
import { isNeutralDenoise, type Denoise } from '../state/denoise';

/**
 * Noise reduction, one pass over the photo before it is developed. It works in an sRGB-like encoding, where
 * noise has about the same size in shadows and highlights (RAW data is encoded first and decoded after).
 *  - Luminance: a bilateral filter over 7 × 7 pixels. A neighbor counts less the farther it is and the more it
 *    differs in color, so smooth areas are averaged and edges are kept. "Detail" puts back part of what the
 *    smoothing removed: all of what is too large to be noise (texture, edges), and a fifth of the small part
 *    (grain), so a detailed result keeps a little natural grain instead of looking plastic.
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

${FILTER_GLSL}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 source = fetchRaw(p);
  vec3 c0 = toYcc(fetchP(p));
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

  o = storeP(fromYcc(vec3(luma, chroma)), source.a);
}`;

/** The noise reduction stage of the render graph. */
export const denoiseStage: AnyStage = defineStage<Denoise>({
  id: 'denoise',
  fragment: DENOISE_FRAG,
  isNeutral: isNeutralDenoise,
  key: (d) => `${d.luminance}|${d.detail}|${d.color}`,
  uniforms(gl, program, d) {
    gl.uniform1f(gl.getUniformLocation(program, 'uLuma'), d.luminance / 100);
    gl.uniform1f(gl.getUniformLocation(program, 'uChroma'), d.color / 100);
    gl.uniform1f(gl.getUniformLocation(program, 'uDetail'), d.detail / 100);
  },
});

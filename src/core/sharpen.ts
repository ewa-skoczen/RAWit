import { defineStage, type AnyStage } from './render-graph';
import { FILTER_GLSL } from './filter-pass';
import { isNeutralSharpen, type Sharpen } from '../state/sharpen';

/**
 * Sharpening by unsharp mask, on brightness only (so colors do not get fringes), in an sRGB-like encoding.
 * The photo is blurred with a Gaussian of the chosen radius over 13 × 13 pixels, and the difference between
 * the photo and the blur is added back, times the amount. Masking measures how much the brightness changes
 * around the pixel and fades the sharpening out in flat areas, so grain in smooth skies and skin is not
 * sharpened along with the edges. The result is limited so sharpening never overshoots to black or white
 * further than a little.
 */
export const SHARPEN_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform ivec2 uSize;
uniform float uLinear;   // 1 when the source holds linear light (RAW data)
uniform float uAmount;   // 0 to 1.5
uniform float uRadius;   // pixels, 0.5 to 3
uniform float uMasking;  // 0 to 1
out vec4 o;

${FILTER_GLSL}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 source = fetchRaw(p);
  vec3 c0 = toYcc(fetchP(p));
  float sigma = max(uRadius, 0.5);
  float sum = 0.0;
  float total = 0.0;
  float low = c0.x;
  float high = c0.x;
  for (int dy = -6; dy <= 6; dy++) {
    for (int dx = -6; dx <= 6; dx++) {
      float r2 = float(dx * dx + dy * dy);
      if (r2 > 36.0) continue;
      float w = exp(-r2 / (2.0 * sigma * sigma));
      float y = toYcc(fetchP(p + ivec2(dx, dy))).x;
      sum += w * y;
      total += w;
      if (abs(dx) <= 1 && abs(dy) <= 1) { low = min(low, y); high = max(high, y); }
    }
  }
  float blur = sum / total;
  float edge = high - low;                                   // brightness change in the 3 × 3 neighborhood
  float mask = mix(1.0, smoothstep(0.02 + 0.2 * uMasking, 0.12 + 0.4 * uMasking, edge), uMasking); // a higher setting also protects stronger noise
  float y = c0.x + (c0.x - blur) * uAmount * 2.0 * mask;
  y = clamp(y, low - 0.1, high + 0.1);                       // no strong halos
  o = storeP(fromYcc(vec3(y, c0.yz)), source.a);
}`;

/** The sharpening stage of the render graph. */
export const sharpenStage: AnyStage = defineStage<Sharpen>({
  id: 'sharpen',
  fragment: SHARPEN_FRAG,
  isNeutral: isNeutralSharpen,
  key: (s) => `${s.amount}|${s.radius}|${s.masking}`,
  uniforms(gl, program, s) {
    gl.uniform1f(gl.getUniformLocation(program, 'uAmount'), s.amount / 100);
    gl.uniform1f(gl.getUniformLocation(program, 'uRadius'), s.radius);
    gl.uniform1f(gl.getUniformLocation(program, 'uMasking'), s.masking / 100);
  },
});

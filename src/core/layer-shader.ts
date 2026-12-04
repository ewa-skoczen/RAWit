/**
 * Puts one developed layer over what is below it. The vertex shader is the develop one (`VERT`), so `vUv` is the
 * position on the photo, 0 to 1, which is also where the mask texture is read. The layer arrives already
 * developed (its own edit applied, its picture placed), as straight alpha. The result is the blend of the two
 * with the chosen mode, weighted by the layer's opacity, its alpha and its mask. The blend formulas are the
 * ones in `state/blend.ts`, which also has a CPU version that a test compares with.
 */
export const LAYER_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2D uBase;       // what is below: the layers drawn so far (unit 5, same size as the target)
uniform sampler2D uDev;        // this layer, developed, straight alpha (unit 4, same size as the target)
uniform sampler2DArray uMasks; // two texture layers, four masks each, one per channel (unit 1)
uniform int uMaskSlot;         // which mask belongs to this layer, -1 for none
uniform float uMaskAmount;     // 0 to 1
uniform float uMaskInvert;     // 1 when the mask is inverted
uniform float uOpacity;        // 0 to 1
uniform int uBlend;            // position in BLEND_MODES (state/blend.ts)
uniform float uCutToPhoto;     // 1 keeps the layer inside the photo (a placed picture), 0 lets it fill the frame
uniform float uSplitX;         // device pixels left of this x show the original, so no layer is drawn there. -1 draws everywhere
in vec2 vUv; in vec2 vTex; in vec2 vFrame; out vec4 o;

float lum(vec3 c){ return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c){
  float l = lum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  if (n < 0.0) c = l + (c - l) * l / (l - n);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}
vec3 setLum(vec3 c, float l){ return clipColor(c + (l - lum(c))); }

vec3 hardLight(vec3 b, vec3 s){
  return mix(b * 2.0 * s, b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0), step(0.5, s));
}
vec3 softLight(vec3 b, vec3 s){
  vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
  vec3 dark = b - (1.0 - 2.0 * s) * b * (1.0 - b);
  vec3 light = b + (2.0 * s - 1.0) * (d - b);
  return mix(dark, light, step(0.5, s));
}

vec3 blend(int mode, vec3 b, vec3 s){
  if (mode == 1) return b * s;
  if (mode == 2) return b + s - b * s;
  if (mode == 3) return hardLight(s, b);
  if (mode == 4) return softLight(b, s);
  if (mode == 5) return hardLight(b, s);
  if (mode == 6) return min(b, s);
  if (mode == 7) return max(b, s);
  if (mode == 8) return abs(b - s);
  if (mode == 9) return setLum(s, lum(b));
  if (mode == 10) return setLum(b, lum(s));
  return s;
}

void main(){
  vec4 base = texelFetch(uBase, ivec2(gl_FragCoord.xy), 0);
  vec4 dev = texelFetch(uDev, ivec2(gl_FragCoord.xy), 0);
  float weight = 1.0;
  if (uMaskSlot >= 0) {
    float value = texture(uMasks, vec3(vUv, float(uMaskSlot >> 2)))[uMaskSlot & 3];
    weight = (uMaskInvert > 0.5 ? 1.0 - value : value) * uMaskAmount;
  }
  bool inside = gl_FragCoord.x >= uSplitX
             && (uCutToPhoto < 0.5 || (all(greaterThanEqual(vUv, vec2(0.0))) && all(lessThanEqual(vUv, vec2(1.0)))));
  float alpha = inside ? dev.a * uOpacity * weight : 0.0;
  o = vec4(mix(base.rgb, blend(uBlend, base.rgb, dev.rgb), alpha), 1.0);
}`;

/**
 * The last step of a preview, when something is drawn on top of the result: the overlay that shows where the
 * selected layer's mask applies, and the clipping warning.
 */
export const FINISH_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2D uBase;       // the finished picture (unit 5)
uniform sampler2DArray uMasks; // (unit 1)
uniform int uMaskSlot;         // mask to show as a red overlay, -1 for none
uniform float uMaskAmount;
uniform float uMaskInvert;
uniform float uClip;           // 1 paints clipped highlights red and clipped shadows blue
in vec2 vUv; in vec2 vTex; in vec2 vFrame; out vec4 o;
void main(){
  vec3 shown = texelFetch(uBase, ivec2(gl_FragCoord.xy), 0).rgb;
  if (uClip > 0.5) {                                               // thresholds match core/histogram.ts
    float m = max(shown.r, max(shown.g, shown.b));
    if (m >= 0.995) shown = vec3(1.0, 0.1, 0.1);
    else if (m <= 0.005) shown = vec3(0.1, 0.3, 1.0);
  }
  if (uMaskSlot >= 0) {                                            // red tint where the selected mask applies
    float value = texture(uMasks, vec3(vUv, float(uMaskSlot >> 2)))[uMaskSlot & 3];
    shown = mix(shown, vec3(1.0, 0.1, 0.1), 0.55 * (uMaskInvert > 0.5 ? 1.0 - value : value));
  }
  o = vec4(shown, 1.0);
}`;

export const LAYER_UNIFORMS = [
  'uImg', 'uCenter', 'uZoom', 'uView', 'uSrc', 'uCropCenter', 'uRot', 'uPlace', 'uPlaceRot',
  'uBase', 'uDev', 'uMasks', 'uMaskSlot', 'uMaskAmount', 'uMaskInvert', 'uOpacity', 'uBlend', 'uCutToPhoto', 'uSplitX', 'uClip',
] as const;

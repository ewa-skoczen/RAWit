/** Draws the image as a quad. Corners come from gl_VertexID, so no vertex buffer is needed. */
export const VERT = /* glsl */ `#version 300 es
uniform vec2 uImg; uniform vec2 uCenter; uniform float uZoom; uniform vec2 uView;
out vec2 vUv;
void main(){
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vUv = c;
  vec2 screen = (c * uImg - uCenter) * uZoom + uView * 0.5;
  vec2 clip = screen / uView * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

/**
 * Order of operations matters (see docs/pipeline.md). Light-based edits run in
 * linear space, where doubling the light really means +1 EV. Contrast and
 * saturation run after the sRGB encode because they are perceptual adjustments.
 */
export const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uExposure, uContrast, uSaturation, uTemperature, uVignette;
uniform float uSplitX; // device pixels left of this x show the original, -1 shows only the edit
uniform float uClip;   // 1 paints clipped highlights red and clipped shadows blue
uniform vec3 uBackground; // what transparent pixels are flattened onto
uniform float uLinearInput; // 1 when the texture already holds linear light (RAW data)
in vec2 vUv; out vec4 o;

vec3 toLinear(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

void main(){
  vec4 t = texture(uTex, vUv);
  bool linear = uLinearInput > 0.5;
  vec3 c = linear ? t.rgb : toLinear(t.rgb);
  vec3 original = linear ? toSrgb(clamp(t.rgb, 0.0, 1.0)) : t.rgb;

  c *= exp2(uExposure);                                                // exposure in EV stops
  c *= vec3(1.0 + 0.3 * uTemperature, 1.0, 1.0 - 0.3 * uTemperature);  // simple warm/cool gain
  float d = length((vUv - 0.5) * 2.0);                                 // 0 in the center, about 1.41 in corners
  c *= max(0.0, 1.0 + 0.9 * uVignette * smoothstep(0.4, 1.4, d));      // negative darkens the edges

  vec3 s = toSrgb(clamp(c, 0.0, 1.0));
  s = (s - 0.5) * (1.0 + uContrast) + 0.5;                             // contrast around mid-gray
  float luma = dot(s, vec3(0.2126, 0.7152, 0.0722));
  s = mix(vec3(luma), s, 1.0 + uSaturation);                           // saturation as distance from gray

  vec3 shown = gl_FragCoord.x < uSplitX ? original : clamp(s, 0.0, 1.0);   // before/after comparison
  if (uClip > 0.5) {                                                    // thresholds match core/histogram.ts
    float m = max(shown.r, max(shown.g, shown.b));
    if (m >= 0.995) shown = vec3(1.0, 0.1, 0.1);
    else if (m <= 0.005) shown = vec3(0.1, 0.3, 1.0);
  }
  o = vec4(mix(uBackground, shown, t.a), 1.0);                          // transparent PNGs show the stage color
}`;

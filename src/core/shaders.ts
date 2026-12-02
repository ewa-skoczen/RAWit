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
 * The develop pipeline (see docs/pipeline.md for the order and the reasoning).
 * Light-based edits run in linear space, where doubling the light really means +1 EV.
 * RAW data (uLinearInput) also gets a base look, because sensor data is flat and dark by itself.
 * The RAW_* constants are tuned by eye: change them to taste.
 */
export const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTex;
uniform sampler2D uMasks;     // one local mask per channel
uniform float uExposure, uContrast, uSaturation, uTemperature, uTint, uVignette;
uniform float uHighlights, uShadows, uWhites, uBlacks;
uniform float uSplitX;       // device pixels left of this x show the original, -1 shows only the edit
uniform float uClip;         // 1 paints clipped highlights red and clipped shadows blue
uniform vec3 uBackground;    // what transparent pixels are flattened onto
uniform float uLinearInput;  // 1 when the texture already holds linear light (RAW data)
uniform vec4 uMaskAmount;    // opacity of each mask
uniform vec4 uMaskInvert;    // 1 where a mask is inverted
uniform float uMaskDelta[40]; // parameter offsets per mask, in the order of PARAM_ORDER (core/local-adjustments.ts)
uniform int uMaskOverlay;    // mask to show as a red overlay, -1 for none
in vec2 vUv; out vec4 o;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
const float RAW_BASELINE_EV = 0.5;   // lifts sensor-linear data to a normal brightness
const float RAW_KNEE = 0.6;          // highlights above this ease toward white instead of clipping
const float RAW_S_CURVE = 0.3;       // strength of the base contrast curve (0 = none)
const float RAW_SATURATION = 1.08;   // slight color boost, as camera JPEGs have

vec3 toLinear(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

// Identity below the knee, then an exponential roll-off toward 1.0 with the same slope at the knee.
vec3 shoulder(vec3 x, float knee){
  vec3 t = max(x - knee, 0.0) / (1.0 - knee);
  return min(x, vec3(knee)) + (1.0 - knee) * (1.0 - exp(-t));
}

vec3 develop(vec3 c, bool raw, vec2 uv,
             float ev, float temp, float tint, float vig,
             float hl, float sh, float wh, float bl, float con, float sat){
  // White balance as channel gains in linear light, normalized so brightness stays put.
  vec3 gain = exp2(vec3(0.5 * temp, -0.25 * tint, -0.5 * temp));
  c *= gain / dot(gain, LUMA);

  c *= exp2(ev + (raw ? RAW_BASELINE_EV : 0.0));
  float d = length((uv - 0.5) * 2.0);                              // 0 in the center, about 1.41 in corners
  c *= max(0.0, 1.0 + 0.9 * vig * smoothstep(0.4, 1.4, d));        // negative darkens the edges

  // Pulling highlights down lowers the knee, which brings RAW values above 1.0 back into range.
  float knee = RAW_KNEE - 0.35 * max(-hl, 0.0);
  vec3 s = toSrgb(clamp(raw ? shoulder(c, knee) : c, 0.0, 1.0));

  if (raw) {
    s = mix(s, s * s * (3.0 - 2.0 * s), RAW_S_CURVE);              // gentle S-curve
    s = mix(vec3(dot(s, LUMA)), s, RAW_SATURATION);
  }

  // Tone sliders, each limited to its own part of the tonal range by a mask on brightness.
  float y = dot(s, LUMA);
  float blacksMask = 1.0 - smoothstep(0.0, 0.25, y);
  float shadowsMask = smoothstep(0.0, 0.15, y) * (1.0 - smoothstep(0.30, 0.65, y));
  float highlightsMask = smoothstep(0.40, 0.85, y);
  float whitesMask = smoothstep(0.75, 1.0, y);
  s += vec3(0.25 * bl * blacksMask + 0.35 * sh * shadowsMask + 0.35 * hl * highlightsMask + 0.25 * wh * whitesMask);

  s = (s - 0.5) * (1.0 + con) + 0.5;                               // contrast around mid-gray
  s = mix(vec3(dot(s, LUMA)), s, 1.0 + sat);                       // saturation as distance from gray
  return clamp(s, 0.0, 1.0);
}

void main(){
  vec4 t = texture(uTex, vUv);
  bool raw = uLinearInput > 0.5;
  vec3 lin = raw ? t.rgb : toLinear(t.rgb);

  // Local adjustments: each mask adds its own parameter offsets, weighted by the mask value at this pixel.
  vec4 maskValue = texture(uMasks, vUv);
  vec4 weight = mix(maskValue, 1.0 - maskValue, uMaskInvert) * uMaskAmount;
  float p[10] = float[10](uExposure, uContrast, uHighlights, uShadows, uWhites, uBlacks, uTemperature, uTint, uSaturation, uVignette);
  for (int i = 0; i < 4; i++) {
    for (int k = 0; k < 10; k++) p[k] += weight[i] * uMaskDelta[i * 10 + k];
  }

  vec3 shown;
  if (gl_FragCoord.x < uSplitX) {                                  // the "before" side of the comparison
    shown = raw ? develop(lin, true, vUv, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0) : t.rgb;
  } else {
    shown = develop(lin, raw, vUv, p[0], p[6], p[7], p[9], p[2], p[3], p[4], p[5], p[1], p[8]);
  }

  if (uClip > 0.5) {                                               // thresholds match core/histogram.ts
    float m = max(shown.r, max(shown.g, shown.b));
    if (m >= 0.995) shown = vec3(1.0, 0.1, 0.1);
    else if (m <= 0.005) shown = vec3(0.1, 0.3, 1.0);
  }
  if (uMaskOverlay >= 0) {                                         // red tint where the selected mask applies
    float inside = uMaskInvert[uMaskOverlay] > 0.5 ? 1.0 - maskValue[uMaskOverlay] : maskValue[uMaskOverlay];
    shown = mix(shown, vec3(1.0, 0.1, 0.1), 0.55 * inside);
  }
  o = vec4(mix(uBackground, shown, t.a), 1.0);                     // transparent PNGs show the background
}`;

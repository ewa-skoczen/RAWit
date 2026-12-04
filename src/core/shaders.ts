/** Draws the image as a quad. Corners come from gl_VertexID, so no vertex buffer is needed. */
export const VERT = /* glsl */ `#version 300 es
uniform vec2 uImg; uniform vec2 uCenter; uniform float uZoom; uniform vec2 uView;
uniform vec2 uSrc;         // size of the photo in pixels
uniform vec2 uCropCenter;  // center of the frame on the photo, 0 to 1
uniform vec2 uRot;         // cos and sin of the turn from the frame to the photo
uniform vec4 uPlace;       // a placed picture: xy is its center and zw its size in photo pixels. zw = 0 for no placement
uniform vec2 uPlaceRot;    // cos and sin of the angle the placed picture is turned clockwise
out vec2 vUv;     // position on the photo, 0 to 1
out vec2 vTex;    // where the layer's picture is sampled, 0 to 1. The same as vUv unless the picture is placed
out vec2 vFrame;  // position in the frame, 0 to 1 (a vignette follows the crop)
void main(){
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vec2 p = (c - 0.5) * uImg;   // frame pixels from the center of the frame
  vUv = uCropCenter + vec2(uRot.x * p.x - uRot.y * p.y, uRot.y * p.x + uRot.x * p.y) / uSrc;
  vFrame = c;
  vTex = vUv;
  if (uPlace.z > 0.0) {
    // Undo the picture's turn (clockwise on screen, the y axis points down), then scale to the picture's 0 to 1.
    vec2 pp = vUv * uSrc - uPlace.xy;
    vTex = vec2(uPlaceRot.x * pp.x + uPlaceRot.y * pp.y, -uPlaceRot.y * pp.x + uPlaceRot.x * pp.y) / uPlace.zw + 0.5;
  }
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
uniform float uExposure, uContrast, uSaturation, uTemperature, uTint, uVignette;
uniform float uHighlights, uShadows, uWhites, uBlacks;
uniform float uSplitX;       // device pixels left of this x show the original, -1 shows only the edit
uniform float uClip;         // 1 paints clipped highlights red and clipped shadows blue
uniform vec3 uBackground;    // what transparent pixels are flattened onto
uniform float uLinearInput;  // 1 when the texture already holds linear light (RAW data)
uniform int uRow;            // the row of the curve and HSL tables that belongs to this layer
uniform float uFlatten;      // 1 flattens transparent pixels onto uBackground, 0 keeps the alpha for the layer pass
uniform float uScreenSource; // 1 reads the picture below from the target's own pixels (an adjustment layer), 0 samples the photo
uniform float uOutside;      // 1 while cropping: the area around the turned photo is drawn dark
uniform sampler2D uCurve;    // tone curve lookup tables: 256 texels wide, one color channel each. One row per layer
uniform sampler2D uHslTex;   // HSL changes: 8 texels (one per color range) wide, hue, saturation, luminance (-1 to 1). Same rows
uniform float uCurveOn;      // 0 skips the curve of this layer
uniform float uHslOn;        // 0 skips the HSL step of this layer
in vec2 vUv; in vec2 vTex; in vec2 vFrame; out vec4 o;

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

// Everything up to the RAW base look: white balance gains, exposure and vignette.
vec3 base(vec3 c, bool raw, vec2 uv, float ev, float temp, float tint, float vig, float hl){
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
  return s;
}

// The tonal adjustments. They do not commute (lifting shadows then adding contrast is not the same as the
// reverse), so they always run in this order.
vec3 tone(vec3 s, float hl, float sh, float wh, float bl, float con, float sat){
  // Each slider is limited to its own part of the tonal range by a mask on brightness.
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

// ---- HSL: the eight color ranges (CPU twin: applyHsl in state/hsl.ts, keep them in step) ----
const float HSL_CENTER[9] = float[9](0.0, 0.0833333, 0.1666667, 0.3333333, 0.5, 0.6666667, 0.75, 0.8333333, 1.0);
const float HUE_SHIFT = 0.0833333;   // +1 on a hue slider moves colors by 30 degrees
const float LUM_STRENGTH = 0.5;      // +1 or -1 on a luminance slider moves lightness half way to white or black
const float GRAY_THRESHOLD = 0.2;    // less saturated pixels are mostly left alone, their hue is noise

vec3 rgb2hsl(vec3 c){
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float l = (mx + mn) * 0.5;
  float d = mx - mn;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float s = d / (1.0 - abs(2.0 * l - 1.0));
  float h;
  if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
  else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, s, l);
}

vec3 hsl2rgb(vec3 c){
  vec3 k = clamp(abs(mod(c.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return c.z + c.y * (1.0 - abs(2.0 * c.z - 1.0)) * (k - 0.5);
}

// The change at a hue is a blend of the two nearest color ranges, so there are no steps between them.
vec3 hslAdjust(vec3 c, int row){
  vec3 hsl = rgb2hsl(c);
  int i = 7;
  for (int j = 0; j < 8; j++) {
    if (hsl.x >= HSL_CENTER[j] && hsl.x < HSL_CENTER[j + 1]) { i = j; break; }
  }
  float t = smoothstep(0.0, 1.0, (hsl.x - HSL_CENTER[i]) / (HSL_CENTER[i + 1] - HSL_CENTER[i]));
  vec3 adj = mix(texelFetch(uHslTex, ivec2(i, row), 0).xyz, texelFetch(uHslTex, ivec2((i + 1) & 7, row), 0).xyz, t);
  float k = smoothstep(0.0, GRAY_THRESHOLD, hsl.y);
  float h = fract(hsl.x + adj.x * HUE_SHIFT * k);
  float s = clamp(hsl.y * (1.0 + adj.y * k), 0.0, 1.0);
  float l = hsl.z + ((adj.z > 0.0 ? 1.0 : 0.0) - hsl.z) * abs(adj.z) * LUM_STRENGTH * k;
  return clamp(hsl2rgb(vec3(h, s, l)), 0.0, 1.0);
}

const float LUT_ROWS = 8.0;   // one row per layer (MAX_LAYERS in state/layers.ts)

vec3 curve(vec3 c, int row){
  vec3 x = c * (255.0 / 256.0) + 0.5 / 256.0;                      // aim at texel centers
  float y = (float(row) + 0.5) / LUT_ROWS;                         // the middle of a row, so rows never blend
  return vec3(texture(uCurve, vec2(x.r, y)).r, texture(uCurve, vec2(x.g, y)).g, texture(uCurve, vec2(x.b, y)).b);
}

void main(){
  if (uOutside > 0.5 && (vUv.x < 0.0 || vUv.y < 0.0 || vUv.x > 1.0 || vUv.y > 1.0)) { o = vec4(0.11, 0.11, 0.11, 1.0); return; }
  // An adjustment layer works on what is below it, which is the target's own picture. Other layers sample their picture.
  vec4 t = uScreenSource > 0.5 ? texelFetch(uTex, ivec2(gl_FragCoord.xy), 0) : texture(uTex, vTex);
  if (vTex.x < 0.0 || vTex.y < 0.0 || vTex.x > 1.0 || vTex.y > 1.0) t.a = 0.0;   // outside a placed picture
  bool raw = uLinearInput > 0.5;
  vec3 lin = raw ? t.rgb : toLinear(t.rgb);

  vec3 shown;
  if (gl_FragCoord.x < uSplitX) {                                  // the "before" side of the comparison
    shown = raw ? base(lin, true, vFrame, 0.0, 0.0, 0.0, 0.0, 0.0) : t.rgb;
  } else {
    vec3 s = base(lin, raw, vFrame, uExposure, uTemperature, uTint, uVignette, uHighlights);
    s = tone(s, uHighlights, uShadows, uWhites, uBlacks, uContrast, uSaturation);
    if (uHslOn > 0.5) s = hslAdjust(s, uRow);
    if (uCurveOn > 0.5) s = curve(s, uRow);
    shown = s;
  }

  if (uClip > 0.5) {                                               // thresholds match core/histogram.ts
    float m = max(shown.r, max(shown.g, shown.b));
    if (m >= 0.995) shown = vec3(1.0, 0.1, 0.1);
    else if (m <= 0.005) shown = vec3(0.1, 0.3, 1.0);
  }
  o = uFlatten > 0.5 ? vec4(mix(uBackground, shown, t.a), 1.0)     // transparent PNGs show the background
                     : vec4(shown, t.a);
}`;

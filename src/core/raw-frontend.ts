/** Full-screen triangle from gl_VertexID, so no vertex buffer is needed. */
export const FRONT_VERT = /* glsl */ `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * RAWit's RAW front end. For every output pixel it reads the sensor mosaic and produces linear sRGB:
 * black level and white level, demosaicing (Malvar-He-Cutler, a 5×5 filter), the camera's as-shot
 * white balance, the camera-to-sRGB matrix and the orientation. Output goes to a 16-bit float texture.
 */
export const FRONT_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uRaw;   // the whole raw frame, one 16-bit value per photosite
uniform ivec2 uOrigin;     // where the active area starts inside the raw frame
uniform ivec2 uSize;       // active area size, in sensor orientation
uniform float uBlack;      // black level in raw units
uniform float uScale;      // 1 / (white level - black level)
uniform ivec4 uCfa;        // channel (0 = R, 1 = G, 2 = B) at (0,0) (1,0) (0,1) (1,1) of the active area
uniform vec3 uWb;          // as-shot white balance multipliers, green = 1
uniform mat3 uMatrix;      // white-balanced camera RGB to linear sRGB
uniform int uFlip;         // 0 none, 3 = 180 degrees, 5 = 90 degrees counter-clockwise, 6 = 90 degrees clockwise
out vec4 o;

// Mirrors an index at the borders. Mirroring by whole pixels keeps the color filter pattern intact.
int mirror(int i, int n){ i = abs(i); return i >= n ? 2 * (n - 1) - i : i; }

// Normalized sensor value of the active-area pixel s, moved by (dx, dy).
float at(ivec2 s, int dx, int dy){
  ivec2 q = ivec2(mirror(s.x + dx, uSize.x), mirror(s.y + dy, uSize.y));
  float v = float(texelFetch(uRaw, q + uOrigin, 0).r);
  return max(v - uBlack, 0.0) * uScale;
}

int channel(ivec2 q){ return uCfa[(q.x & 1) + 2 * (q.y & 1)]; }

void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 s = p;                                                                // sensor pixel behind this output pixel
  if (uFlip == 6) s = ivec2(p.y, uSize.y - 1 - p.x);
  else if (uFlip == 5) s = ivec2(uSize.x - 1 - p.y, p.x);
  else if (uFlip == 3) s = ivec2(uSize.x - 1 - p.x, uSize.y - 1 - p.y);

  float c = at(s, 0, 0);
  float diagonals = at(s, -1, -1) + at(s, 1, -1) + at(s, -1, 1) + at(s, 1, 1);
  float far = at(s, 0, -2) + at(s, 0, 2) + at(s, -2, 0) + at(s, 2, 0);
  float r; float g; float b;

  if (channel(s) == 1) {
    // A green photosite: red and blue come from its horizontal and vertical neighbors.
    g = c;
    float horizontal = (5.0 * c + 4.0 * (at(s, -1, 0) + at(s, 1, 0)) - diagonals
                        - (at(s, -2, 0) + at(s, 2, 0)) + 0.5 * (at(s, 0, -2) + at(s, 0, 2))) / 8.0;
    float vertical = (5.0 * c + 4.0 * (at(s, 0, -1) + at(s, 0, 1)) - diagonals
                      - (at(s, 0, -2) + at(s, 0, 2)) + 0.5 * (at(s, -2, 0) + at(s, 2, 0))) / 8.0;
    if (channel(s + ivec2(1, 0)) == 0) { r = horizontal; b = vertical; }     // red neighbors sit left and right
    else { r = vertical; b = horizontal; }
  } else {
    // A red or blue photosite: green from the cross, the opposite color from the diagonals.
    g = (4.0 * c + 2.0 * (at(s, 0, -1) + at(s, 0, 1) + at(s, -1, 0) + at(s, 1, 0)) - far) / 8.0;
    float opposite = (6.0 * c + 2.0 * diagonals - 1.5 * far) / 8.0;
    if (channel(s) == 0) { r = c; b = opposite; } else { r = opposite; b = c; }
  }

  vec3 camera = max(vec3(r, g, b), 0.0);
  vec3 balanced = min(camera * uWb, vec3(1.0));   // clip at sensor saturation so blown neutrals stay white
  o = vec4(uMatrix * balanced, 1.0);
}`;

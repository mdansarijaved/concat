import { BlendMode, MediaItem, Sequence, TextStyle, TimelineClip } from '../types/editor';

function parseHexColorRgb(hex: string): [number, number, number] {
  const clean = (hex || '#00d26a').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  const n = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0.82, 0.42];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
import { DEFAULT_TEXT_STYLE } from '../data/initialProject';
import { mediaCache } from '../utils/mediaLoader';
import { clamp } from '../utils/timecode';
import { resolveCanvasFontFamily } from '../utils/compositor';
import { evaluateClipTransform } from './keyframes';
import { computeClipFraming } from './clipFraming';
import { AggregatedGrade } from './gradeUtils';

// ============================================================================
// WebGL2 GLSL 300 es Shaders — 1:1 Mathematical Parity with WebGPU WGSL!
// Ensures full hardware-accelerated 4K60 grading & filters on every browser.
// ============================================================================
const LAYER_VS = `#version 300 es
precision highp float;

uniform vec4 u_transform0; // centerX, centerY, scaleX, scaleY
uniform vec4 u_transform1; // rotRad, opacity, flipH, flipV
uniform vec4 u_transition; // wipeFrac, dipDark, blurAmt, aspect

out vec2 v_uv;
out vec2 v_screenUv;

void main() {
  const vec2 quad[6] = vec2[6](
    vec2(-1.0, -1.0), vec2( 1.0, -1.0), vec2(-1.0,  1.0),
    vec2(-1.0,  1.0), vec2( 1.0, -1.0), vec2( 1.0,  1.0)
  );
  const vec2 uvs[6] = vec2[6](
    vec2(0.0, 1.0), vec2(1.0, 1.0), vec2(0.0, 0.0),
    vec2(0.0, 0.0), vec2(1.0, 1.0), vec2(1.0, 0.0)
  );

  vec2 local = quad[gl_VertexID];
  float aspect = u_transition.w;

  vec2 p = vec2(
    local.x * u_transform0.z * u_transform1.z,
    local.y * u_transform0.w * u_transform1.w
  );

  p.x *= aspect;
  float c = cos(u_transform1.x);
  float s = sin(u_transform1.x);
  vec2 rot = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  p = vec2(rot.x / aspect, rot.y);
  p += u_transform0.xy;

  gl_Position = vec4(p, 0.0, 1.0);
  v_uv = uvs[gl_VertexID];
  v_screenUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
}
`;

const LAYER_FS = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec4 u_transform1; // rotRad, opacity, flipH, flipV
uniform vec4 u_transition; // wipeFrac, dipDark, blurAmt, aspect
uniform vec4 u_crop; // cropLeft, cropTop, cropRight, cropBottom
uniform vec4 u_chroma0; // keyR, keyG, keyB, keyEnabled
uniform vec4 u_chroma1; // similarity, smoothness, spill, cornerRadius
uniform vec4 u_mask0; // cx, cy, rx, ry
uniform vec4 u_mask1; // mode, rotRad, feather, invert

in vec2 v_uv;
in vec2 v_screenUv;
out vec4 fragColor;

void main() {
  float cL = u_crop.x;
  float cT = u_crop.y;
  float cR = 1.0 - u_crop.z;
  float cB = 1.0 - u_crop.w;
  if (v_uv.x < cL || v_uv.x > cR || v_uv.y < cT || v_uv.y > cB || v_screenUv.x > u_transition.x) discard;

  float blurAmt = u_transition.z;
  vec4 col = texture(u_tex, v_uv);

  if (blurAmt > 0.0005) {
    vec4 acc = col * 0.24;
    float o = blurAmt;
    acc += texture(u_tex, v_uv + vec2( o,  0.0)) * 0.12;
    acc += texture(u_tex, v_uv + vec2(-o,  0.0)) * 0.12;
    acc += texture(u_tex, v_uv + vec2(0.0,  o)) * 0.12;
    acc += texture(u_tex, v_uv + vec2(0.0, -o)) * 0.12;
    acc += texture(u_tex, v_uv + vec2( o,  o)) * 0.07;
    acc += texture(u_tex, v_uv + vec2(-o,  o)) * 0.07;
    acc += texture(u_tex, v_uv + vec2( o, -o)) * 0.07;
    acc += texture(u_tex, v_uv + vec2(-o, -o)) * 0.07;
    col = acc;
  }

  float dip = clamp(u_transition.y, 0.0, 1.0);
  vec3 rgb = col.rgb * (1.0 - dip);
  float alpha = col.a * u_transform1.y;

  // Smooth rounded corner mask inside cropped rectangle
  float rad = u_chroma1.w;
  if (rad > 0.002) {
    float boxW = max(0.01, cR - cL);
    float boxH = max(0.01, cB - cT);
    vec2 localUv = vec2((v_uv.x - cL) / boxW, (v_uv.y - cT) / boxH) - vec2(0.5);
    vec2 halfExt = vec2(0.5 - rad, 0.5 - rad);
    float d = length(max(abs(localUv) - halfExt, vec2(0.0))) - rad;
    alpha *= 1.0 - smoothstep(-0.006, 0.006, d);
  }

  // Real-time GPU Chroma Key + Despill (1:1 WebGPU Parity)
  if (u_chroma0.w > 0.5) {
    vec3 kRgb = u_chroma0.xyz;
    float yP = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    float cbP = (rgb.b - yP) * 0.564;
    float crP = (rgb.r - yP) * 0.713;
    float yK = 0.299 * kRgb.r + 0.587 * kRgb.g + 0.114 * kRgb.b;
    float cbK = (kRgb.b - yK) * 0.564;
    float crK = (kRgb.r - yK) * 0.713;
    float dist = distance(vec2(cbP, crP), vec2(cbK, crK));
    float sim = u_chroma1.x;
    float sm = max(0.01, u_chroma1.y);
    alpha *= smoothstep(sim, sim + sm, dist);
    if (u_chroma1.z > 0.01) {
      float spillFactor = (1.0 - smoothstep(sim, sim + sm * 2.2, dist)) * u_chroma1.z;
      float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      rgb = mix(rgb, vec3(luma), clamp(spillFactor, 0.0, 0.85));
    }
  }

  int maskMode = int(floor(u_mask1.x + 0.5));
  if (maskMode > 0) {
    float aspect = u_transition.w;
    vec2 rel = v_screenUv - u_mask0.xy;
    vec2 p = vec2(rel.x * aspect, rel.y);
    float cr = cos(u_mask1.y);
    float sr = sin(u_mask1.y);
    vec2 q = vec2(p.x * cr + p.y * sr, -p.x * sr + p.y * cr);
    float arx = max(0.01, u_mask0.z * aspect);
    float ary = max(0.01, u_mask0.w);
    float mDist = 0.0;
    if (maskMode == 1) {
      vec2 ep = vec2(q.x / arx, q.y / ary);
      mDist = (length(ep) - 1.0) * min(arx, ary);
    } else if (maskMode == 2) {
      vec2 dBox = abs(q) - vec2(arx, ary);
      mDist = length(max(dBox, vec2(0.0))) + min(max(dBox.x, dBox.y), 0.0);
    } else {
      mDist = q.y;
    }
    float fw = max(0.002, u_mask1.z * 0.45);
    float mAlpha = 1.0 - smoothstep(-fw, fw, mDist);
    if (u_mask1.w > 0.5) mAlpha = 1.0 - mAlpha;
    alpha *= mAlpha;
  }

  fragColor = vec4(rgb, alpha);
}
`;

const POST_VS = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  const vec2 quad[6] = vec2[6](
    vec2(-1.0, -1.0), vec2( 1.0, -1.0), vec2(-1.0,  1.0),
    vec2(-1.0,  1.0), vec2( 1.0, -1.0), vec2( 1.0,  1.0)
  );
  const vec2 uvs[6] = vec2[6](
    vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
    vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0)
  );
  gl_Position = vec4(quad[gl_VertexID], 0.0, 1.0);
  v_uv = uvs[gl_VertexID];
}
`;

const POST_FS = `#version 300 es
precision highp float;

uniform sampler2D u_scene;
uniform sampler2D u_curveLut;
uniform sampler2D u_lut3d;
uniform vec2 u_lut3dInfo; // x: strength (0..1), y: size (2..33)
uniform vec4 u_p0; // brightness, contrast, saturation, vibrance
uniform vec4 u_p1; // exposure, temperature, tint, highlights
uniform vec4 u_p2; // shadows, sharpen, chromatic, blurPx
uniform vec4 u_p3; // vignette, grain, vhs, glow
uniform vec4 u_liftTime; // lift.rgb, timeSec
uniform vec4 u_gammaGuide; // gamma.rgb, safeGuides
uniform vec4 u_gainInvW; // gain.rgb, invW
uniform vec4 u_texelInfo; // invH, width, height, splitCompare
uniform float u_curveStrength;
uniform vec4 u_fx0; // pixelate, posterize, glitch, fisheye
uniform vec4 u_fx1; // halftone, specialMode, specialStrength, letterbox
uniform float u_hslMode; // 0 = off, 1 = on, 2..9 = soloBand + 2
uniform vec4 u_hslBands[8];

in vec2 v_uv;
out vec4 fragColor;

float hash12(vec2 p, float t) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031 + t * 0.173);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 rgbToHsl(vec3 c) {
  float maxC = max(c.r, max(c.g, c.b));
  float minC = min(c.r, min(c.g, c.b));
  float l = (maxC + minC) * 0.5;
  float d = maxC - minC;
  if (d < 0.00001) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / max(0.00001, 2.0 - maxC - minC) : d / max(0.00001, maxC + minC);
  float h = 0.0;
  if (maxC == c.r) h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
  else if (maxC == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
  else h = ((c.r - c.g) / d + 4.0) / 6.0;
  return vec3(h, s, l);
}

float hue2rgb(float p, float q, float tIn) {
  float t = tIn;
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 0.1666667) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 0.6666667) return p + (q - p) * (0.6666667 - t) * 6.0;
  return p;
}

vec3 hslToRgb(vec3 hsl) {
  if (hsl.y < 0.00001) return vec3(hsl.z);
  float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
  float p = 2.0 * hsl.z - q;
  return vec3(hue2rgb(p, q, hsl.x + 0.3333333), hue2rgb(p, q, hsl.x), hue2rgb(p, q, hsl.x - 0.3333333));
}

vec3 applyHslSecondary(vec3 inRgb, float hslMode) {
  vec3 c = clamp(inRgb, vec3(0.0), vec3(1.0));
  vec3 hsl = rgbToHsl(c);
  float satGate = smoothstep(0.04, 0.16, hsl.y);
  float centers[8] = float[8](0.0, 0.0833333, 0.1666667, 0.3333333, 0.5, 0.625, 0.7638889, 0.8888889);
  int soloIdx = int(floor(hslMode + 0.5)) - 2;
  float dHue = 0.0, dSat = 0.0, dLum = 0.0, soloW = 0.0;

  for (int i = 0; i < 8; i++) {
    float ctr = centers[i];
    float prev = centers[(i + 7) % 8];
    float next = centers[(i + 1) % 8];
    float diff = hsl.x - ctr;
    if (diff > 0.5) diff -= 1.0;
    if (diff < -0.5) diff += 1.0;
    float leftSpan = ctr - prev;
    if (leftSpan <= 0.0) leftSpan += 1.0;
    float rightSpan = next - ctr;
    if (rightSpan <= 0.0) rightSpan += 1.0;
    float w = 0.0;
    if (diff < 0.0 && -diff < leftSpan) w = 0.5 + 0.5 * cos(3.14159265 * (-diff) / leftSpan);
    else if (diff >= 0.0 && diff < rightSpan) w = 0.5 + 0.5 * cos(3.14159265 * diff / rightSpan);
    if (w > 0.0001) {
      vec4 adj = u_hslBands[i];
      dHue += adj.x * w;
      dSat += adj.y * w;
      dLum += adj.z * w;
      if (soloIdx == i) soloW = w;
    }
  }

  float nh = fract(hsl.x + dHue * 0.125 * satGate + 1.0);
  float ns = clamp(hsl.y * (1.0 + dSat * satGate), 0.0, 1.0);
  float nl = clamp(hsl.z + dLum * 0.35 * satGate * (1.0 - abs(2.0 * hsl.z - 1.0) * 0.55), 0.0, 1.0);
  vec3 outCol = hslToRgb(vec3(nh, ns, nl));
  if (soloIdx >= 0 && soloIdx < 8) {
    float keep = clamp(soloW * satGate, 0.0, 1.0);
    vec3 mono = vec3(dot(outCol, vec3(0.2126, 0.7152, 0.0722)) * 0.42);
    outCol = mix(mono, outCol, keep);
  }
  return outCol;
}

vec3 thermalColor(float t) {
  float x = clamp(t, 0.0, 1.0);
  if (x < 0.25) {
    float k = x / 0.25;
    return vec3(0.06 + k * 0.26, 0.02 + k * 0.04, 0.22 + k * 0.45);
  }
  if (x < 0.52) {
    float k = (x - 0.25) / 0.27;
    return vec3(0.32 + k * 0.56, 0.06 + k * 0.08, 0.67 - k * 0.42);
  }
  if (x < 0.78) {
    float k = (x - 0.52) / 0.26;
    return vec3(0.88 + k * 0.12, 0.14 + k * 0.64, 0.25 - k * 0.22);
  }
  float k = (x - 0.78) / 0.22;
  return vec3(1.0, 0.78 + k * 0.22, 0.03 + k * 0.94);
}

void main() {
  vec2 uv = v_uv;
  vec2 origUv = v_uv;
  vec2 texel = vec2(u_gainInvW.w, u_texelInfo.x);
  float timeSec = u_liftTime.w;
  float splitX = u_texelInfo.w; // > 0 means A|B split compare at x = splitX
  int mode = int(floor(u_fx1.y + 0.5));
  float ms = u_fx1.z;

  // Ungraded original on the left side when A|B split compare is enabled
  if (splitX > 0.01 && origUv.x < splitX) {
    vec3 raw = texture(u_scene, origUv).rgb;
    if (abs(origUv.x - splitX) < texel.x * 1.6) {
      raw = vec3(0.95, 0.95, 0.95);
    }
    fragColor = vec4(raw, 1.0);
    return;
  }

  // Mirror Split (3) & Kaleidoscope (4)
  if (mode == 3 && ms > 0.01) {
    if (uv.x > 0.5) uv.x = 1.0 - uv.x;
  } else if (mode == 4 && ms > 0.01) {
    float ku = abs(uv.x - 0.5) * 2.0;
    float kv = abs(uv.y - 0.5) * 2.0;
    if (ku > 0.5) ku = 1.0 - ku;
    if (kv > 0.5) kv = 1.0 - kv;
    uv = clamp(vec2(ku * 1.85, kv * 1.85), vec2(0.0), vec2(1.0));
  }

  // Fisheye / Barrel / Pincushion / CRT Curvature (9)
  float warpAmt = u_fx0.w + (mode == 9 ? 0.32 * ms : 0.0);
  if (abs(warpAmt) > 0.01) {
    vec2 dv = uv - vec2(0.5);
    float r2 = dot(dv, dv);
    uv = vec2(0.5) + dv * (1.0 + warpAmt * 1.35 * r2);
  }
  if (mode == 9 && (uv.x < 0.01 || uv.x > 0.99 || uv.y < 0.01 || uv.y > 0.99)) {
    fragColor = vec4(0.02, 0.02, 0.02, 1.0);
    return;
  }
  uv = clamp(uv, vec2(0.0), vec2(1.0));

  // Pixelate / Mosaic
  if (u_fx0.x > 0.01) {
    float aspect = u_texelInfo.y / max(1.0, u_texelInfo.z);
    float cellsX = max(14.0, 140.0 - u_fx0.x * 116.0);
    float cellsY = max(8.0, cellsX / max(0.35, aspect));
    uv = vec2((floor(uv.x * cellsX) + 0.5) / cellsX, (floor(uv.y * cellsY) + 0.5) / cellsY);
  }

  // Digital Glitch Slice Tearing
  if (u_fx0.z > 0.01) {
    float sliceY = floor(uv.y * 26.0);
    float tick = floor(timeSec * 12.0);
    float rnd = fract(sin(sliceY * 127.1 + tick * 31.7) * 43758.5453);
    if (rnd > 0.78 - u_fx0.z * 0.22) {
      uv.x = clamp(uv.x + (rnd - 0.86) * 0.24 * u_fx0.z, 0.0, 1.0);
    }
  }

  // VHS subtle horizontal tracking wobble
  if (u_p3.z > 0.01) {
    float wobble = sin(uv.y * 42.0 + timeSec * 11.0) * 0.0016 * u_p3.z;
    uv.x = clamp(uv.x + wobble, 0.0, 1.0);
  }

  // Chromatic aberration + VHS/Glitch RGB split
  float ca = (u_p2.z * 0.006) + (u_p3.z * 0.0035) + (u_fx0.z * 0.014);
  vec3 rgb;
  if (ca > 0.0002) {
    vec2 dir = (uv - vec2(0.5)) * ca + vec2(u_fx0.z * 0.006, 0.0);
    float r = texture(u_scene, clamp(uv + dir, vec2(0.0), vec2(1.0))).r;
    float g = texture(u_scene, uv).g;
    float b = texture(u_scene, clamp(uv - dir, vec2(0.0), vec2(1.0))).b;
    rgb = vec3(r, g, b);
  } else {
    rgb = texture(u_scene, uv).rgb;
  }

  if (mode == 7 && ms > 0.01) {
    vec2 rDir = (uv - vec2(0.5)) * 0.075 * ms;
    vec3 rAcc = rgb;
    rAcc += texture(u_scene, clamp(uv - rDir * 0.25, vec2(0.0), vec2(1.0))).rgb;
    rAcc += texture(u_scene, clamp(uv - rDir * 0.5, vec2(0.0), vec2(1.0))).rgb;
    rAcc += texture(u_scene, clamp(uv - rDir * 0.75, vec2(0.0), vec2(1.0))).rgb;
    rAcc += texture(u_scene, clamp(uv - rDir, vec2(0.0), vec2(1.0))).rgb;
    rgb = rAcc * 0.2;
  }

  if (mode == 8 && ms > 0.01) {
    float fDist = abs(origUv.y - 0.52);
    if (fDist > 0.16) {
      vec2 ts = texel * clamp((fDist - 0.16) * 24.0 * ms, 0.0, 12.0);
      vec3 tAcc = rgb * 0.24;
      tAcc += texture(u_scene, clamp(uv + vec2( ts.x, 0.0), vec2(0.0), vec2(1.0))).rgb * 0.19;
      tAcc += texture(u_scene, clamp(uv + vec2(-ts.x, 0.0), vec2(0.0), vec2(1.0))).rgb * 0.19;
      tAcc += texture(u_scene, clamp(uv + vec2(0.0,  ts.y), vec2(0.0), vec2(1.0))).rgb * 0.19;
      tAcc += texture(u_scene, clamp(uv + vec2(0.0, -ts.y), vec2(0.0), vec2(1.0))).rgb * 0.19;
      rgb = tAcc;
    }
  }

  if (mode == 12 && ms > 0.01) {
    float streak = 0.0;
    for (int s = -3; s <= 3; s++) {
      vec3 sc = texture(u_scene, clamp(uv + vec2(float(s) * 0.022, 0.0), vec2(0.0), vec2(1.0))).rgb;
      streak += max(0.0, dot(sc, vec3(0.2126, 0.7152, 0.0722)) - 0.62) * 0.42;
    }
    rgb += vec3(0.26, 0.68, 1.0) * streak * ms;
  }

  if (mode == 5 && ms > 0.01) {
    float eL = dot(texture(u_scene, clamp(uv - vec2(texel.x * 2.0, 0.0), vec2(0.0), vec2(1.0))).rgb, vec3(0.2126, 0.7152, 0.0722));
    float eR = dot(texture(u_scene, clamp(uv + vec2(texel.x * 2.0, 0.0), vec2(0.0), vec2(1.0))).rgb, vec3(0.2126, 0.7152, 0.0722));
    float eU = dot(texture(u_scene, clamp(uv - vec2(0.0, texel.y * 2.0), vec2(0.0), vec2(1.0))).rgb, vec3(0.2126, 0.7152, 0.0722));
    float eD = dot(texture(u_scene, clamp(uv + vec2(0.0, texel.y * 2.0), vec2(0.0), vec2(1.0))).rgb, vec3(0.2126, 0.7152, 0.0722));
    float edge = clamp(length(vec2(eR - eL, eD - eU)) * 6.5, 0.0, 1.0);
    vec3 neonCol = vec3(0.2 + 0.8 * origUv.x, 0.88 - 0.42 * origUv.x, 1.0) * edge;
    rgb = rgb * (1.0 - 0.82 * ms) + neonCol * ms;
  }

  // Blur pass
  if (u_p2.w > 0.08) {
    vec2 stepUv = texel * u_p2.w * 1.4;
    vec3 acc = rgb * 0.24;
    acc += texture(u_scene, uv + vec2( stepUv.x, 0.0)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2(-stepUv.x, 0.0)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2(0.0,  stepUv.y)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2(0.0, -stepUv.y)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2( stepUv.x,  stepUv.y)).rgb * 0.07;
    acc += texture(u_scene, uv + vec2(-stepUv.x,  stepUv.y)).rgb * 0.07;
    acc += texture(u_scene, uv + vec2( stepUv.x, -stepUv.y)).rgb * 0.07;
    acc += texture(u_scene, uv + vec2(-stepUv.x, -stepUv.y)).rgb * 0.07;
    rgb = acc;
  }

  // 3x3 Unsharp Mask Sharpen
  if (u_p2.y > 0.01) {
    vec3 s1 = texture(u_scene, uv + vec2(texel.x, 0.0)).rgb;
    vec3 s2 = texture(u_scene, uv - vec2(texel.x, 0.0)).rgb;
    vec3 s3 = texture(u_scene, uv + vec2(0.0, texel.y)).rgb;
    vec3 s4 = texture(u_scene, uv - vec2(0.0, texel.y)).rgb;
    vec3 avg = (s1 + s2 + s3 + s4) * 0.25;
    rgb = rgb + (rgb - avg) * (u_p2.y * 1.6);
  }

  // Soft Glow / Highlight Bloom
  if (u_p3.w > 0.01) {
    vec2 bStep = texel * 6.5;
    vec3 bloom = texture(u_scene, uv + vec2( bStep.x,  bStep.y)).rgb;
    bloom += texture(u_scene, uv + vec2(-bStep.x,  bStep.y)).rgb;
    bloom += texture(u_scene, uv + vec2( bStep.x, -bStep.y)).rgb;
    bloom += texture(u_scene, uv + vec2(-bStep.x, -bStep.y)).rgb;
    bloom *= 0.25;
    float hiMask = smoothstep(0.45, 1.0, dot(bloom, vec3(0.2126, 0.7152, 0.0722)));
    rgb = 1.0 - (1.0 - rgb) * (1.0 - bloom * hiMask * u_p3.w * 0.52);
  }

  // Exposure & Brightness
  rgb = rgb * pow(2.0, u_p1.x * 1.25);
  rgb = rgb + vec3(u_p0.x * 0.45);

  // 3-Way Color Wheels: Lift / Gamma / Gain
  vec3 lift = u_liftTime.xyz;
  vec3 gamma = u_gammaGuide.xyz;
  vec3 gain = u_gainInvW.xyz;
  rgb = rgb * (vec3(1.0) + gain);
  rgb = rgb + lift * (vec3(1.0) - clamp(rgb, vec3(0.0), vec3(1.0)));
  vec3 safeRgb = max(rgb, vec3(0.0001));
  vec3 gammaExp = clamp(vec3(1.0) - gamma * 0.85, vec3(0.35), vec3(2.4));
  rgb = pow(safeRgb, gammaExp);

  // Highlights & Shadows recovery
  float luma0 = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float shadowMask = 1.0 - smoothstep(0.0, 0.55, luma0);
  float highMask = smoothstep(0.45, 1.0, luma0);
  rgb += vec3(u_p2.x * 0.35 * shadowMask);
  rgb += vec3(u_p1.w * 0.35 * highMask);

  // Contrast
  float contrastMul = 1.0 + u_p0.y * 0.95;
  rgb = (rgb - vec3(0.5)) * contrastMul + vec3(0.5);

  // Temperature & Tint
  float temp = u_p1.y * 0.24;
  float tint = u_p1.z * 0.2;
  rgb.r += temp + tint * 0.5;
  rgb.g -= tint * 0.75;
  rgb.b -= temp - tint * 0.5;

  // Saturation + Skin-Safe Vibrance
  float luma1 = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float satMul = max(0.0, 1.0 + u_p0.z);
  rgb = mix(vec3(luma1), rgb, satMul);

  if (abs(u_p0.w) > 0.005) {
    float maxC = max(rgb.r, max(rgb.g, rgb.b));
    float minC = min(rgb.r, min(rgb.g, rgb.b));
    float currentSat = maxC - minC;
    float vibBoost = u_p0.w * (1.0 - clamp(currentSat * 1.4, 0.0, 1.0)) * 0.75;
    float luma2 = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3(luma2), rgb, 1.0 + vibBoost);
  }

  // 8-Band HSL Secondary Color Mixer
  if (u_hslMode > 0.5) {
    rgb = applyHslSecondary(rgb, u_hslMode);
  }

  // 256-entry RGB Tone Curve LUT Lookup
  if (u_curveStrength > 0.005) {
    vec3 cl = clamp(rgb, vec3(0.0), vec3(1.0));
    float cr = texture(u_curveLut, vec2(cl.r, 0.5)).r;
    float cg = texture(u_curveLut, vec2(cl.g, 0.5)).g;
    float cb = texture(u_curveLut, vec2(cl.b, 0.5)).b;
    rgb = mix(rgb, vec3(cr, cg, cb), u_curveStrength);
  }

  // Real-Time GPU 3D .cube LUT Trilinear Sampler
  if (u_lut3dInfo.x > 0.005 && u_lut3dInfo.y >= 2.0) {
    float lutN = u_lut3dInfo.y;
    vec3 cl3 = clamp(rgb, vec3(0.0), vec3(1.0));
    float maxIdx = lutN - 1.0;
    float bCoord = cl3.b * maxIdx;
    float b0 = floor(bCoord);
    float b1 = min(b0 + 1.0, maxIdx);
    float bFrac = bCoord - b0;
    float invW = 1.0 / (lutN * lutN);
    float v = (0.5 + cl3.g * maxIdx) / lutN;
    float u0 = (b0 * lutN + 0.5 + cl3.r * maxIdx) * invW;
    float u1 = (b1 * lutN + 0.5 + cl3.r * maxIdx) * invW;
    vec3 lutC0 = texture(u_lut3d, vec2(u0, v)).rgb;
    vec3 lutC1 = texture(u_lut3d, vec2(u1, v)).rgb;
    rgb = mix(rgb, mix(lutC0, lutC1, bFrac), u_lut3dInfo.x);
  }

  // Special Creative Modes
  if (mode == 1 && ms > 0.01) {
    float tLum = clamp(dot(rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    rgb = mix(rgb, thermalColor(tLum), ms);
  } else if (mode == 2 && ms > 0.01) {
    float nLum = clamp(dot(rgb, vec3(0.2126, 0.7152, 0.0722)) * 1.28, 0.0, 1.0);
    rgb = mix(rgb, vec3(nLum * 0.14, pow(max(nLum, 0.0001), 0.8) * 1.05, nLum * 0.24), ms);
  } else if (mode == 6 && ms > 0.01) {
    vec3 ir = vec3(clamp(rgb.g * 1.25 + rgb.r * 0.15, 0.0, 1.0), clamp(rgb.b * 0.85 + rgb.r * 0.22, 0.0, 1.0), clamp(rgb.b * 0.72 + rgb.g * 0.15, 0.0, 1.0));
    rgb = mix(rgb, ir, ms);
  } else if (mode == 10 && ms > 0.01) {
    float xLum = clamp(1.0 - dot(rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    rgb = mix(rgb, vec3(pow(max(xLum, 0.0001), 1.25) * 0.52, pow(max(xLum, 0.0001), 0.95) * 0.92, pow(max(xLum, 0.0001), 0.82) * 1.08), ms);
  } else if (mode == 11 && ms > 0.01) {
    vec3 sol = vec3(rgb.r > 0.5 ? (1.0 - rgb.r) * 2.0 : rgb.r * 2.0, rgb.g > 0.5 ? (1.0 - rgb.g) * 2.0 : rgb.g * 2.0, rgb.b > 0.5 ? (1.0 - rgb.b) * 2.0 : rgb.b * 2.0);
    rgb = mix(rgb, sol, ms);
  }

  // Posterize
  if (u_fx0.y > 0.01) {
    float levels = max(2.0, floor(14.5 - u_fx0.y * 10.5));
    rgb = floor(clamp(rgb, vec3(0.0), vec3(1.0)) * levels + 0.5) / levels;
  }

  // Halftone Dot Screen
  if (u_fx1.x > 0.01) {
    float hLum = clamp(dot(rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float dotPat = (sin(gl_FragCoord.x * 0.9) * sin(gl_FragCoord.y * 0.9)) * 0.5 + 0.5;
    float ink = hLum > dotPat * 0.92 ? 1.06 : 0.16;
    rgb = mix(rgb, rgb * ink, u_fx1.x * 0.82);
  }

  // Scanlines (VHS / Night Vision / CRT)
  float scanStrength = max(u_p3.z, max(mode == 2 ? 0.85 * ms : 0.0, mode == 9 ? 1.0 * ms : 0.0));
  if (scanStrength > 0.01) {
    float scan = sin(gl_FragCoord.y * 1.65) * 0.5 + 0.5;
    rgb *= 1.0 - (0.18 * scanStrength * scan);
    if (u_p3.z > 0.01) {
      float trackY = fract(timeSec * 0.18);
      float trackBar = exp(-abs(origUv.y - trackY) * 45.0) * 0.1 * u_p3.z;
      rgb += vec3(trackBar);
    }
  }

  // Procedural GPU Film Grain
  if (u_p3.y > 0.01) {
    float n = (hash12(floor(gl_FragCoord.xy), fract(timeSec * 60.0)) - 0.5) * 0.18 * u_p3.y;
    rgb += vec3(n);
  }

  // Smooth Radial Vignette
  if (u_p3.x > 0.01) {
    float d = distance(origUv, vec2(0.5));
    float vig = smoothstep(0.32, 0.88, d) * u_p3.x * 0.82;
    rgb *= (1.0 - vig);
  }

  // Cinema Scope 2.39:1 Letterbox Matte Bars
  if (u_fx1.w > 0.01) {
    float barH = 0.125 * u_fx1.w;
    if (origUv.y < barH || origUv.y > 1.0 - barH) {
      rgb = vec3(0.015);
    }
  }

  // Optional Title Safe Guides
  if (u_gammaGuide.w > 0.5) {
    float w = u_texelInfo.y;
    float h = u_texelInfo.z;
    bool onOuter =
      ((abs(uv.x - 0.05) < texel.x * 1.4 || abs(uv.x - 0.95) < texel.x * 1.4) && uv.y >= 0.05 && uv.y <= 0.95) ||
      ((abs(uv.y - 0.05) < texel.y * 1.4 || abs(uv.y - 0.95) < texel.y * 1.4) && uv.x >= 0.05 && uv.x <= 0.95);
    bool onInner =
      ((abs(uv.x - 0.10) < texel.x * 1.1 || abs(uv.x - 0.90) < texel.x * 1.1) && uv.y >= 0.10 && uv.y <= 0.90) ||
      ((abs(uv.y - 0.10) < texel.y * 1.1 || abs(uv.y - 0.90) < texel.y * 1.1) && uv.x >= 0.10 && uv.x <= 0.90);
    bool onCross =
      (abs(gl_FragCoord.x - w * 0.5) < 1.0 && abs(gl_FragCoord.y - h * 0.5) < 16.0) ||
      (abs(gl_FragCoord.y - h * 0.5) < 1.0 && abs(gl_FragCoord.x - w * 0.5) < 16.0);
    if (onOuter) rgb = mix(rgb, vec3(0.95, 0.39, 0.33), 0.6);
    else if (onInner || onCross) rgb = mix(rgb, vec3(1.0), 0.35);
  }

  fragColor = vec4(clamp(rgb, vec3(0.0), vec3(1.0)), 1.0);
}
`;

interface CachedGLTex {
  tex: WebGLTexture;
  width: number;
  height: number;
  hash: string;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export class WebGL2Compositor {
  private gl: WebGL2RenderingContext;
  private layerProg: WebGLProgram;
  private postProg: WebGLProgram;
  private vao: WebGLVertexArrayObject | null;
  private sceneFbo: WebGLFramebuffer | null = null;
  private sceneTex: WebGLTexture | null = null;
  private curveLutTex: WebGLTexture | null = null;
  private lut3dTex: WebGLTexture | null = null;
  private lastCurveHash = '';
  private lastLut3dHash = '';
  private sceneW = 0;
  private sceneH = 0;

  private mediaTexCache = new Map<string, CachedGLTex>();
  private textTexCache = new Map<string, CachedGLTex>();
  private textCanvas: HTMLCanvasElement | null = null;
  public rendererName: string;

  // Cached Uniform Locations (zero driver string-lookup overhead per frame!)
  private layerLocs: {
    t0: WebGLUniformLocation | null;
    t1: WebGLUniformLocation | null;
    tr: WebGLUniformLocation | null;
    tex: WebGLUniformLocation | null;
    crop: WebGLUniformLocation | null;
    chroma0: WebGLUniformLocation | null;
    chroma1: WebGLUniformLocation | null;
    m0: WebGLUniformLocation | null;
    m1: WebGLUniformLocation | null;
  };
  private postLocs: {
    scene: WebGLUniformLocation | null;
    curveLut: WebGLUniformLocation | null;
    lut3d: WebGLUniformLocation | null;
    lut3dInfo: WebGLUniformLocation | null;
    curveStrength: WebGLUniformLocation | null;
    p0: WebGLUniformLocation | null;
    p1: WebGLUniformLocation | null;
    p2: WebGLUniformLocation | null;
    p3: WebGLUniformLocation | null;
    liftTime: WebGLUniformLocation | null;
    gammaGuide: WebGLUniformLocation | null;
    gainInvW: WebGLUniformLocation | null;
    texelInfo: WebGLUniformLocation | null;
    fx0: WebGLUniformLocation | null;
    fx1: WebGLUniformLocation | null;
    hslMode: WebGLUniformLocation | null;
    hslBands: WebGLUniformLocation | null;
  };

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.layerProg = this.createProgram(LAYER_VS, LAYER_FS);
    this.postProg = this.createProgram(POST_VS, POST_FS);
    this.vao = gl.createVertexArray();

    this.layerLocs = {
      t0: gl.getUniformLocation(this.layerProg, 'u_transform0'),
      t1: gl.getUniformLocation(this.layerProg, 'u_transform1'),
      tr: gl.getUniformLocation(this.layerProg, 'u_transition'),
      tex: gl.getUniformLocation(this.layerProg, 'u_tex'),
      crop: gl.getUniformLocation(this.layerProg, 'u_crop'),
      chroma0: gl.getUniformLocation(this.layerProg, 'u_chroma0'),
      chroma1: gl.getUniformLocation(this.layerProg, 'u_chroma1'),
      m0: gl.getUniformLocation(this.layerProg, 'u_mask0'),
      m1: gl.getUniformLocation(this.layerProg, 'u_mask1'),
    };
    this.postLocs = {
      scene: gl.getUniformLocation(this.postProg, 'u_scene'),
      curveLut: gl.getUniformLocation(this.postProg, 'u_curveLut'),
      lut3d: gl.getUniformLocation(this.postProg, 'u_lut3d'),
      lut3dInfo: gl.getUniformLocation(this.postProg, 'u_lut3dInfo'),
      curveStrength: gl.getUniformLocation(this.postProg, 'u_curveStrength'),
      p0: gl.getUniformLocation(this.postProg, 'u_p0'),
      p1: gl.getUniformLocation(this.postProg, 'u_p1'),
      p2: gl.getUniformLocation(this.postProg, 'u_p2'),
      p3: gl.getUniformLocation(this.postProg, 'u_p3'),
      liftTime: gl.getUniformLocation(this.postProg, 'u_liftTime'),
      gammaGuide: gl.getUniformLocation(this.postProg, 'u_gammaGuide'),
      gainInvW: gl.getUniformLocation(this.postProg, 'u_gainInvW'),
      texelInfo: gl.getUniformLocation(this.postProg, 'u_texelInfo'),
      fx0: gl.getUniformLocation(this.postProg, 'u_fx0'),
      fx1: gl.getUniformLocation(this.postProg, 'u_fx1'),
      hslMode: gl.getUniformLocation(this.postProg, 'u_hslMode'),
      hslBands: gl.getUniformLocation(this.postProg, 'u_hslBands'),
    };

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rawRenderer = dbg
      ? (gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) as string)
      : 'WebGL2 Hardware GPU';
    this.rendererName = rawRenderer
      .replace(/^ANGLE \((.*)\)$/, '$1')
      .replace(/,?\s*OpenGL.*$/, '')
      .trim() || 'WebGL2 GPU';
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) throw new Error('WebGL2 createShader failed');
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'Shader compile error';
      gl.deleteShader(sh);
      throw new Error(log);
    }
    return sh;
  }

  private createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error('WebGL2 createProgram failed');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Program link error';
      gl.deleteProgram(prog);
      throw new Error(log);
    }
    return prog;
  }

  private ensureSceneFbo(width: number, height: number) {
    const gl = this.gl;
    if (this.sceneFbo && this.sceneW === width && this.sceneH === height) return;

    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.curveLutTex) gl.deleteTexture(this.curveLutTex);
    if (this.lut3dTex) gl.deleteTexture(this.lut3dTex);
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.sceneTex = tex;
    this.sceneFbo = fbo;
    this.sceneW = width;
    this.sceneH = height;
  }

  private uploadMediaSource(
    key: string,
    source: HTMLImageElement | HTMLVideoElement | VideoFrame,
    kind: 'image' | 'video' | 'videoFrame'
  ): CachedGLTex | null {
    const gl = this.gl;
    const w =
      kind === 'videoFrame'
        ? (source as VideoFrame).displayWidth || (source as VideoFrame).codedWidth
        : kind === 'video'
        ? (source as HTMLVideoElement).videoWidth
        : (source as HTMLImageElement).naturalWidth;
    const h =
      kind === 'videoFrame'
        ? (source as VideoFrame).displayHeight || (source as VideoFrame).codedHeight
        : kind === 'video'
        ? (source as HTMLVideoElement).videoHeight
        : (source as HTMLImageElement).naturalHeight;
    if (!w || !h) return null;

    const existing = this.mediaTexCache.get(key);
    const hash =
      kind === 'videoFrame'
        ? `vf_${(source as VideoFrame).timestamp}_${w}x${h}`
        : kind === 'video'
        ? `vid_${(source as HTMLVideoElement).currentTime.toFixed(4)}`
        : `${(source as HTMLImageElement).src}_${w}x${h}`;

    if (existing && (kind === 'image' || kind === 'videoFrame') && existing.hash === hash) {
      return existing;
    }

    const tex = existing?.tex || gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    const entry: CachedGLTex = { tex, width: w, height: h, hash };
    this.mediaTexCache.set(key, entry);
    return entry;
  }

  private getOrUploadTextTexture(
    clip: TimelineClip,
    _canvasWidth: number,
    canvasHeight: number
  ): { cached: CachedGLTex; unscaledW: number; unscaledH: number } | null {
    const gl = this.gl;
    const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...clip.textStyle };
    const text = (clip.text ?? clip.name ?? '').trim() || 'Text';
    const hash = `${text}|${style.fontFamily}|${style.fontWeight}|${style.fontSize}|${style.italic}|${style.color}|${style.opacity}|${style.dropShadow}|${style.background}|${style.backgroundColor}|${style.backgroundOpacity}|${style.align}|${style.lineHeight}|${canvasHeight}`;

    const existing = this.textTexCache.get(clip.id);
    if (existing && existing.hash === hash) {
      return { cached: existing, unscaledW: existing.width, unscaledH: existing.height };
    }

    if (!this.textCanvas) this.textCanvas = document.createElement('canvas');
    const ctx = this.textCanvas.getContext('2d');
    if (!ctx) return null;

    const baseFontSizePx = (style.fontSize / 100) * canvasHeight;
    const resolvedFont = resolveCanvasFontFamily(style.fontFamily);
    const fontStyle = style.italic ? 'italic' : 'normal';

    ctx.font = `${fontStyle} ${style.fontWeight} ${baseFontSizePx}px ${resolvedFont}`;
    const lines = text.split('\n');
    let maxW = 0;
    for (const line of lines) {
      maxW = Math.max(maxW, ctx.measureText(line).width);
    }
    const lineH = baseFontSizePx * (style.lineHeight || 1.25);
    const padX = baseFontSizePx * 0.42;
    const padY = baseFontSizePx * 0.24;
    const unscaledW = Math.max(40, Math.ceil(maxW + padX * 2));
    const unscaledH = Math.max(24, Math.ceil(lines.length * lineH + padY * 2));
    const margin = Math.ceil(baseFontSizePx * 0.35);
    const texW = Math.min(3840, unscaledW + margin * 2);
    const texH = Math.min(2160, unscaledH + margin * 2);

    this.textCanvas.width = texW;
    this.textCanvas.height = texH;
    ctx.clearRect(0, 0, texW, texH);

    const alpha = clamp((style.opacity ?? 100) / 100, 0, 1);
    if (style.background) {
      ctx.save();
      ctx.globalAlpha = alpha * clamp((style.backgroundOpacity ?? 88) / 100, 0, 1);
      ctx.fillStyle = style.backgroundColor || '#000000';
      drawRoundedRectPath(ctx, margin, margin, unscaledW, unscaledH, Math.max(4, baseFontSizePx * 0.14));
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `${fontStyle} ${style.fontWeight} ${baseFontSizePx}px ${resolvedFont}`;
    ctx.fillStyle = style.color || '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = style.align || 'center';

    if (style.dropShadow) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(4, baseFontSizePx * 0.22);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(1, baseFontSizePx * 0.06);
    }

    const totalTextH = lines.length * lineH;
    const startY = texH / 2 - totalTextH / 2 + lineH / 2;
    const alignX =
      style.align === 'left'
        ? margin + padX
        : style.align === 'right'
        ? texW - margin - padX
        : texW / 2;

    lines.forEach((line, i) => ctx.fillText(line, alignX, startY + i * lineH));
    ctx.restore();

    const tex = existing?.tex || gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.textCanvas);

    const entry: CachedGLTex = { tex, width: texW, height: texH, hash };
    this.textTexCache.set(clip.id, entry);
    return { cached: entry, unscaledW: texW, unscaledH: texH };
  }

  render(
    width: number,
    height: number,
    sequence: Sequence,
    currentTime: number,
    mediaMap: Map<string, MediaItem>,
    grade: AggregatedGrade,
    options?: { isPlaying?: boolean; safeGuides?: boolean; splitCompare?: boolean; splitPosition?: number; exactSeek?: boolean; skipVideoSync?: boolean; isExport?: boolean }
  ) {
    const gl = this.gl;
    this.ensureSceneFbo(width, height);
    if (!this.sceneFbo || !this.sceneTex) return;

    const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
    const trackOrder = new Map<string, number>();
    sequence.tracks.forEach((t, idx) => trackOrder.set(t.id, idx));

    const activeClips = sequence.clips.filter(
      (c) =>
        !c.disabled &&
        visibleTrackIds.has(c.trackId) &&
        currentTime >= c.startTime &&
        currentTime <= c.startTime + c.duration
    );

    const activeVisuals = activeClips
      .filter((c) => c.type === 'video' && c.mediaId)
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    const activeTexts = activeClips
      .filter((c) => c.type === 'text')
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    const canvasAspect = width / Math.max(1, height);
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, width, height);

    // PASS 1: Render Video / Image layers into sceneFbo
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.clearColor(0.035, 0.035, 0.047, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.layerProg);

    const { t0: uT0, t1: uT1, tr: uTr, tex: uTex, crop: uCrop, chroma0: uCk0, chroma1: uCk1, m0: uM0, m1: uM1 } = this.layerLocs;

    for (const clip of activeVisuals) {
      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;
      const loaded = mediaCache.get(media, Boolean(options?.isExport), clip.id);
      if (!loaded) continue;

      const speed = clip.audio?.speed ?? 1;
      const localTime = (currentTime - clip.startTime) * speed;
      const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

      let uploaded: CachedGLTex | null = null;
      if (loaded.kind === 'video' && loaded.videoFrame) {
        uploaded = this.uploadMediaSource(
          options?.isExport ? `clip_${clip.id}` : media.id,
          loaded.videoFrame,
          'videoFrame'
        );
      } else if (loaded.kind === 'video' && loaded.videoEl) {
        if (!options?.skipVideoSync) {
          mediaCache.syncVideoElement(loaded.videoEl, sourceTime, Boolean(options?.isPlaying), speed, Boolean(options?.exactSeek));
        }
        if (loaded.videoEl.readyState >= 2) {
          uploaded = this.uploadMediaSource(
            options?.isExport ? `clip_${clip.id}` : media.id,
            loaded.videoEl,
            'video'
          );
        } else if (loaded.fallbackImageEl && loaded.fallbackImageEl.complete) {
          uploaded = this.uploadMediaSource(`${media.id}_thumb`, loaded.fallbackImageEl, 'image');
        }
      } else if (loaded.imageEl && loaded.ready) {
        uploaded = this.uploadMediaSource(media.id, loaded.imageEl, 'image');
      }

      if (!uploaded) continue;

      const tr = evaluateClipTransform(clip, currentTime);

      let transAlpha = 1;
      let transOffsetX = 0;
      let transScaleMul = 1;
      let transBlur = 0;
      let wipeFraction = 1.01;
      let dipDarkness = 0;

      if (clip.transitionIn && clip.transitionIn.type !== 'none' && localTime < clip.transitionIn.duration) {
        const p = clamp(localTime / Math.max(0.05, clip.transitionIn.duration), 0, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        switch (clip.transitionIn.type) {
          case 'cross-dissolve': transAlpha *= ease; break;
          case 'dip-black': dipDarkness = Math.max(dipDarkness, 1 - ease); break;
          case 'slide-left': transOffsetX += (1 - ease) * 1.25; break;
          case 'zoom-in': transScaleMul *= 0.84 + 0.16 * ease; transAlpha *= ease; break;
          case 'wipe-right': wipeFraction = ease; break;
          case 'blur-fade': transBlur += (1 - ease) * 0.014; transAlpha *= ease; break;
        }
      }

      const timeLeft = clip.duration - (currentTime - clip.startTime);
      if (clip.transitionOut && clip.transitionOut.type !== 'none' && timeLeft < clip.transitionOut.duration) {
        const p = clamp(timeLeft / Math.max(0.05, clip.transitionOut.duration), 0, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        switch (clip.transitionOut.type) {
          case 'cross-dissolve': transAlpha *= ease; break;
          case 'dip-black': dipDarkness = Math.max(dipDarkness, 1 - ease); break;
          case 'slide-left': transOffsetX -= (1 - ease) * 1.25; break;
          case 'zoom-in': transScaleMul *= 1 + (1 - ease) * 0.14; transAlpha *= ease; break;
          case 'wipe-right': wipeFraction = Math.min(wipeFraction, ease); break;
          case 'blur-fade': transBlur += (1 - ease) * 0.014; transAlpha *= ease; break;
        }
      }

      const framing = computeClipFraming(uploaded.width, uploaded.height, width, height, tr);
      const userScale = (tr.scale / 100) * transScaleMul;

      const bm: BlendMode = tr.blendMode || 'normal';
      if (bm === 'screen') {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else if (bm === 'multiply') {
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else if (bm === 'add') {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else if (bm === 'overlay') {
        gl.blendFuncSeparate(gl.DST_COLOR, gl.SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }

      const crop = tr.crop || { top: 0, right: 0, bottom: 0, left: 0, radius: 0 };
      const ck = clip.chromaKey;
      const [kr, kg, kb] = parseHexColorRgb(ck?.color || '#00d26a');

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, uploaded.tex);
      gl.uniform1i(uTex, 0);
      gl.uniform4f(uT0, tr.x * 2 + transOffsetX, -(tr.y * 2), framing.fitScaleX * userScale, framing.fitScaleY * userScale);
      gl.uniform4f(
        uT1,
        -(tr.rotation * Math.PI) / 180,
        clamp((tr.opacity ?? 100) / 100, 0, 1) * transAlpha,
        tr.flipH ? -1 : 1,
        tr.flipV ? -1 : 1
      );
      gl.uniform4f(uTr, wipeFraction, dipDarkness, transBlur, canvasAspect);
      gl.uniform4f(uCrop, framing.cropL, framing.cropT, framing.cropR, framing.cropB);
      gl.uniform4f(uCk0, kr, kg, kb, ck?.enabled ? 1 : 0);
      gl.uniform4f(uCk1, clamp((ck?.similarity ?? 34) / 100, 0.02, 0.85), clamp((ck?.smoothness ?? 14) / 100, 0.01, 0.5), clamp((ck?.spill ?? 45) / 100, 0, 1), clamp(crop.radius / 100, 0, 0.5));
      const mk = clip.mask;
      const maskModeNum =
        !mk || mk.mode === 'none'
          ? 0
          : mk.mode === 'ellipse'
          ? 1
          : mk.mode === 'rectangle'
          ? 2
          : 3;
      gl.uniform4f(uM0, mk?.cx ?? 0.5, mk?.cy ?? 0.5, clamp(mk?.rx ?? 0.35, 0.04, 0.98), clamp(mk?.ry ?? 0.35, 0.04, 0.98));
      gl.uniform4f(uM1, maskModeNum, ((mk?.rotation ?? 0) * Math.PI) / 180, clamp((mk?.feather ?? 15) / 100, 0, 1), mk?.invert ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // PASS 2: Full Pro Color Grade + Curve LUT -> Screen
    if (!this.curveLutTex) {
      this.curveLutTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (this.lastCurveHash !== grade.curveHash) {
      gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, grade.curveLut);
      this.lastCurveHash = grade.curveHash;
    }

    if (!this.lut3dTex) {
      this.lut3dTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.lut3dTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (this.lastLut3dHash !== grade.lut3dHash) {
      const n = Math.max(2, grade.lut3dSize);
      gl.bindTexture(gl.TEXTURE_2D, this.lut3dTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n * n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, grade.lut3dData);
      this.lastLut3dHash = grade.lut3dHash;
    }

    const pl = this.postLocs;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.useProgram(this.postProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(pl.scene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
    gl.uniform1i(pl.curveLut, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lut3dTex);
    gl.uniform1i(pl.lut3d, 2);
    gl.uniform2f(pl.lut3dInfo, grade.lut3dStrength, grade.lut3dSize);
    gl.uniform1f(pl.curveStrength, grade.curveStrength);
    gl.uniform4f(pl.p0, grade.brightness, grade.contrast, grade.saturation, grade.vibrance);
    gl.uniform4f(pl.p1, grade.exposure, grade.temperature, grade.tint, grade.highlights);
    gl.uniform4f(pl.p2, grade.shadows, grade.sharpen, grade.chromatic, grade.blur);
    gl.uniform4f(pl.p3, grade.vignette, grade.grain, grade.vhs, grade.glow);
    gl.uniform4f(pl.liftTime, grade.lift[0], grade.lift[1], grade.lift[2], currentTime);
    gl.uniform4f(pl.gammaGuide, grade.gamma[0], grade.gamma[1], grade.gamma[2], options?.safeGuides ? 1 : 0);
    gl.uniform4f(pl.gainInvW, grade.gain[0], grade.gain[1], grade.gain[2], 1 / Math.max(1, width));
    gl.uniform4f(pl.texelInfo, 1 / Math.max(1, height), width, height, options?.splitCompare ? (options.splitPosition ?? 0.5) : 0.0);
    gl.uniform4f(pl.fx0, grade.pixelate, grade.posterize, grade.glitch, grade.fisheye);
    gl.uniform4f(pl.fx1, grade.halftone, grade.specialMode, grade.specialStrength, grade.letterbox);
    const hslMode = grade.hslSoloBand >= 0 ? grade.hslSoloBand + 2 : grade.hslActive ? 1 : 0;
    gl.uniform1f(pl.hslMode, hslMode);
    gl.uniform4fv(pl.hslBands, grade.hslBands);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // PASS 3: Crisp GPU-Cached Text Overlays on Top
    if (activeTexts.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.layerProg);

      for (const clip of activeTexts) {
        const uploaded = this.getOrUploadTextTexture(clip, width, height);
        if (!uploaded) continue;
        const tr = evaluateClipTransform(clip, currentTime);
        const scaleFactor = clamp(tr.scale, 10, 400) / 100;
        const scaleX = (uploaded.unscaledW * scaleFactor) / width;
        const scaleY = (uploaded.unscaledH * scaleFactor) / height;

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, uploaded.cached.tex);
        gl.uniform1i(uTex, 0);
        gl.uniform4f(uT0, tr.x * 2, -(tr.y * 2), scaleX, scaleY);
        gl.uniform4f(
          uT1,
          -(tr.rotation * Math.PI) / 180,
          clamp((tr.opacity ?? 100) / 100, 0, 1),
          1,
          1
        );
        gl.uniform4f(uTr, 1.05, 0, 0, canvasAspect);
        gl.uniform4f(uCrop, 0, 0, 0, 0);
        gl.uniform4f(uCk0, 0, 0, 0, 0);
        gl.uniform4f(uCk1, 0, 0, 0, 0);
        gl.uniform4f(uM0, 0.5, 0.5, 0.35, 0.35);
        gl.uniform4f(uM1, 0, 0, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    }
  }

  dispose() {
    const gl = this.gl;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.curveLutTex) gl.deleteTexture(this.curveLutTex);
    if (this.lut3dTex) gl.deleteTexture(this.lut3dTex);
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    this.mediaTexCache.forEach((v) => gl.deleteTexture(v.tex));
    this.mediaTexCache.clear();
    this.textTexCache.forEach((v) => gl.deleteTexture(v.tex));
    this.textTexCache.clear();
    gl.deleteProgram(this.layerProg);
    gl.deleteProgram(this.postProg);
    if (this.vao) gl.deleteVertexArray(this.vao);
  }
}

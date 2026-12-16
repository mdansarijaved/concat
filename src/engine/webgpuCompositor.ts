import {
  BlendMode,
  MediaItem,
  RenderBackend,
  Sequence,
  TextStyle,
  TimelineClip,
} from '../types/editor';
import { DEFAULT_TEXT_STYLE } from '../data/initialProject';
import { mediaCache } from '../utils/mediaLoader';
import { clamp } from '../utils/timecode';
import {
  measureTextClipBox,
  renderCompositeFrame as renderCanvas2DFrame,
  resolveCanvasFontFamily,
} from '../utils/compositor';
import { evaluateClipEffectIntensity, evaluateClipTransform } from './keyframes';
import { computeClipFraming } from './clipFraming';
import { aggregateEffectsAtTime, applyGradeToPixelBuffer } from './gradeUtils';
import { aiSegmentationEngine } from './aiSegmentation';
import { WebGL2Compositor } from './webgl2Compositor';

function parseHexColorRgb(hex: string): [number, number, number] {
  const clean = (hex || '#00d26a').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  const n = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0.82, 0.42];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ============================================================================
// WGSL SHADER 1: Multi-Layer Transform, Crop/Radius, Chroma Key & Transitions
// ============================================================================
const LAYER_SHADER_HEADER = /* wgsl */ `
struct LayerUniforms {
  // x: centerX, y: centerY, z: scaleX, w: scaleY
  transform0: vec4<f32>,
  // x: rotRad, y: opacity, z: flipH, w: flipV
  transform1: vec4<f32>,
  // x: wipeFrac, y: dipDark, z: blurAmt, w: canvasAspect
  transition: vec4<f32>,
  // x: cropLeft, y: cropTop, z: cropRight, w: cropBottom (0..0.45)
  crop: vec4<f32>,
  // x: keyR, y: keyG, z: keyB, w: keyEnabled (0 or 1)
  chroma0: vec4<f32>,
  // x: similarity, y: smoothness, z: spill, w: cornerRadius (0..0.5)
  chroma1: vec4<f32>,
  // x: maskCx, y: maskCy, z: maskRx, w: maskRy
  mask0: vec4<f32>,
  // x: maskMode (0=none,1=ellipse,2=rect,3=linear,4=polygon), y: maskRotRad, z: maskFeather (0..1), w: maskInvert (0/1)
  mask1: vec4<f32>,
  // x: aiEnabled (0/1), y: aiMode (0=transparent,1=color,2=blur), z: aiLow, w: aiHigh
  ai0: vec4<f32>,
  // x: bgR, y: bgG, z: bgB, w: aiBlurUv
  ai1: vec4<f32>,
  // x: aiInvert (0/1), y: polyEnabled (0/1), z: polyInvert (0/1), w: reserved
  ai2: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: LayerUniforms;
@group(0) @binding(1) var texSampler: sampler;
@group(0) @binding(3) var aiMaskTex: texture_2d<f32>;
@group(0) @binding(4) var polyMaskTex: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) screenUv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0)
  );
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0)
  );

  let local = quad[vid];
  let aspect = u.transition.w;

  var p = vec2<f32>(
    local.x * u.transform0.z * u.transform1.z,
    local.y * u.transform0.w * u.transform1.w
  );

  p.x *= aspect;
  let c = cos(u.transform1.x);
  let s = sin(u.transform1.x);
  let rot = vec2<f32>(p.x * c - p.y * s, p.x * s + p.y * c);
  p = vec2<f32>(rot.x / aspect, rot.y);
  p += vec2<f32>(u.transform0.x, u.transform0.y);

  var out: VSOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = uvs[vid];
  out.screenUv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn applyCropAndChroma(inCol: vec4<f32>, uv: vec2<f32>, screenUv: vec2<f32>) -> vec4<f32> {
  // Crop bounds
  let cL = u.crop.x;
  let cT = u.crop.y;
  let cR = 1.0 - u.crop.z;
  let cB = 1.0 - u.crop.w;
  if (uv.x < cL || uv.x > cR || uv.y < cT || uv.y > cB || screenUv.x > u.transition.x) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  var alpha = inCol.a * u.transform1.y;
  var rgb = inCol.rgb * (1.0 - clamp(u.transition.y, 0.0, 1.0));

  // Smooth rounded corner mask inside cropped rectangle
  let rad = u.chroma1.w;
  if (rad > 0.002) {
    let boxW = max(0.01, cR - cL);
    let boxH = max(0.01, cB - cT);
    let localUv = vec2<f32>((uv.x - cL) / boxW, (uv.y - cT) / boxH) - vec2<f32>(0.5);
    let halfExt = vec2<f32>(0.5 - rad, 0.5 - rad);
    let d = length(max(abs(localUv) - halfExt, vec2<f32>(0.0))) - rad;
    alpha *= 1.0 - smoothstep(-0.006, 0.006, d);
  }

  // Real-time GPU Chroma Key (YCbCr chroma distance + green/blue spill suppression)
  if (u.chroma0.w > 0.5) {
    let kRgb = u.chroma0.xyz;
    let yP = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    let cbP = (rgb.b - yP) * 0.564;
    let crP = (rgb.r - yP) * 0.713;

    let yK = 0.299 * kRgb.r + 0.587 * kRgb.g + 0.114 * kRgb.b;
    let cbK = (kRgb.b - yK) * 0.564;
    let crK = (kRgb.r - yK) * 0.713;

    let dist = distance(vec2<f32>(cbP, crP), vec2<f32>(cbK, crK));
    let sim = u.chroma1.x;
    let sm = max(0.01, u.chroma1.y);
    let keyMask = smoothstep(sim, sim + sm, dist);
    alpha *= keyMask;

    // Despill edges
    let spillAmt = u.chroma1.z;
    if (spillAmt > 0.01) {
      let spillFactor = (1.0 - smoothstep(sim, sim + sm * 2.2, dist)) * spillAmt;
      let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
      rgb = mix(rgb, vec3<f32>(luma), clamp(spillFactor, 0.0, 0.85));
    }
  }

  // GPU Shape Mask / Power Window (Ellipse, Rectangle, Linear Gradient + Feather + Invert)
  let maskMode = i32(round(u.mask1.x));
  if (maskMode >= 1 && maskMode <= 3) {
    let aspect = u.transition.w;
    let rel = screenUv - u.mask0.xy;
    let p = vec2<f32>(rel.x * aspect, rel.y);
    let rot = u.mask1.y;
    let cr = cos(rot);
    let sr = sin(rot);
    let q = vec2<f32>(p.x * cr + p.y * sr, -p.x * sr + p.y * cr);
    let arx = max(0.01, u.mask0.z * aspect);
    let ary = max(0.01, u.mask0.w);

    var mDist = 0.0;
    if (maskMode == 1) {
      let ep = vec2<f32>(q.x / arx, q.y / ary);
      mDist = (length(ep) - 1.0) * min(arx, ary);
    } else if (maskMode == 2) {
      let dBox = abs(q) - vec2<f32>(arx, ary);
      mDist = length(max(dBox, vec2<f32>(0.0))) + min(max(dBox.x, dBox.y), 0.0);
    } else {
      mDist = q.y;
    }

    let fw = max(0.002, u.mask1.z * 0.45);
    var mAlpha = 1.0 - smoothstep(-fw, fw, mDist);
    if (u.mask1.w > 0.5) {
      mAlpha = 1.0 - mAlpha;
    }
    alpha *= mAlpha;
  }

  // Custom Freehand / Polygon Pen Mask (screen-space feathered GPU matte)
  if (u.ai2.y > 0.5) {
    var pAlpha = textureSampleLevel(polyMaskTex, texSampler, screenUv, 0.0).r;
    if (u.ai2.z > 0.5) {
      pAlpha = 1.0 - pAlpha;
    }
    alpha *= pAlpha;
  }

  return vec4<f32>(rgb, alpha);
}
`;

const LAYER_2D_WGSL =
  LAYER_SHADER_HEADER +
  /* wgsl */ `
@group(0) @binding(2) var layerTex: texture_2d<f32>;

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let blurAmt = u.transition.z;
  var col = textureSampleLevel(layerTex, texSampler, in.uv, 0.0);

  if (blurAmt > 0.0005) {
    var acc = col * 0.24;
    let o = blurAmt;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>( o,  0.0), 0.0) * 0.12;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>(-o,  0.0), 0.0) * 0.12;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>(0.0,  o), 0.0) * 0.12;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>(0.0, -o), 0.0) * 0.12;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>( o,  o), 0.0) * 0.07;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>(-o,  o), 0.0) * 0.07;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>( o, -o), 0.0) * 0.07;
    acc += textureSampleLevel(layerTex, texSampler, in.uv + vec2<f32>(-o, -o), 0.0) * 0.07;
    col = acc;
  }

  // On-Device AI Auto Cutout / Magic Mask (Transparent Cutout, Studio Color BG, or Portrait Bokeh Blur)
  if (u.ai0.x > 0.5) {
    let rawConf = textureSampleLevel(aiMaskTex, texSampler, in.uv, 0.0).r;
    var fg = smoothstep(u.ai0.z, u.ai0.w, rawConf);
    if (u.ai2.x > 0.5) {
      fg = 1.0 - fg;
    }
    let aiMode = i32(round(u.ai0.y));
    if (aiMode == 0) {
      col.a *= fg;
    } else if (aiMode == 1) {
      col = vec4<f32>(mix(u.ai1.xyz, col.rgb, fg), col.a);
    } else if (aiMode == 2 && fg < 0.995) {
      let r1 = u.ai1.w;
      let r2 = r1 * 0.52;
      let ax1 = r1 / max(0.5, u.transition.w);
      let ax2 = r2 / max(0.5, u.transition.w);
      var bAcc = col.rgb * 0.10;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( ax1,  0.0), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.08;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>(-ax1,  0.0), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.08;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( 0.0,   r1), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.08;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( 0.0,  -r1), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.08;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( ax1 * 0.707,  r1 * 0.707), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.07;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>(-ax1 * 0.707,  r1 * 0.707), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.07;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( ax1 * 0.707, -r1 * 0.707), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.07;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>(-ax1 * 0.707, -r1 * 0.707), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.07;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( ax2,  r2), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.075;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>(-ax2,  r2), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.075;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>( ax2, -r2), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.075;
      bAcc += textureSampleLevel(layerTex, texSampler, clamp(in.uv + vec2<f32>(-ax2, -r2), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.075;
      col = vec4<f32>(mix(bAcc, col.rgb, fg), col.a);
    }
  }

  let res = applyCropAndChroma(col, in.uv, in.screenUv);
  if (res.a <= 0.001) { discard; }
  return res;
}
`;

const LAYER_EXTERNAL_WGSL =
  LAYER_SHADER_HEADER +
  /* wgsl */ `
@group(0) @binding(2) var layerTex: texture_external;

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let blurAmt = u.transition.z;
  var col = textureSampleBaseClampToEdge(layerTex, texSampler, in.uv);

  if (blurAmt > 0.0005) {
    var acc = col * 0.28;
    let o = blurAmt;
    acc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( o,  0.0)) * 0.18;
    acc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(-o,  0.0)) * 0.18;
    acc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(0.0,  o)) * 0.18;
    acc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(0.0, -o)) * 0.18;
    col = acc;
  }

  // On-Device AI Auto Cutout / Magic Mask on Zero-Copy Hardware Video Texture
  if (u.ai0.x > 0.5) {
    let rawConf = textureSampleLevel(aiMaskTex, texSampler, in.uv, 0.0).r;
    var fg = smoothstep(u.ai0.z, u.ai0.w, rawConf);
    if (u.ai2.x > 0.5) {
      fg = 1.0 - fg;
    }
    let aiMode = i32(round(u.ai0.y));
    if (aiMode == 0) {
      col.a *= fg;
    } else if (aiMode == 1) {
      col = vec4<f32>(mix(u.ai1.xyz, col.rgb, fg), col.a);
    } else if (aiMode == 2 && fg < 0.995) {
      let r1 = u.ai1.w;
      let r2 = r1 * 0.52;
      let ax1 = r1 / max(0.5, u.transition.w);
      let ax2 = r2 / max(0.5, u.transition.w);
      var bAcc = col.rgb * 0.10;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( ax1,  0.0)).rgb * 0.08;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(-ax1,  0.0)).rgb * 0.08;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( 0.0,   r1)).rgb * 0.08;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( 0.0,  -r1)).rgb * 0.08;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( ax1 * 0.707,  r1 * 0.707)).rgb * 0.07;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(-ax1 * 0.707,  r1 * 0.707)).rgb * 0.07;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( ax1 * 0.707, -r1 * 0.707)).rgb * 0.07;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(-ax1 * 0.707, -r1 * 0.707)).rgb * 0.07;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( ax2,  r2)).rgb * 0.075;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(-ax2,  r2)).rgb * 0.075;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>( ax2, -r2)).rgb * 0.075;
      bAcc += textureSampleBaseClampToEdge(layerTex, texSampler, in.uv + vec2<f32>(-ax2, -r2)).rgb * 0.075;
      col = vec4<f32>(mix(bAcc, col.rgb, fg), col.a);
    }
  }

  let res = applyCropAndChroma(col, in.uv, in.screenUv);
  if (res.a <= 0.001) { discard; }
  return res;
}
`;

// ============================================================================
// WGSL SHADER 2: 4K60 Pro Color Grading + 256-entry RGB Curve LUT + Post FX
// ============================================================================
const POST_GRADE_WGSL = /* wgsl */ `
struct GradeUniforms {
  p0: vec4<f32>,
  p1: vec4<f32>,
  p2: vec4<f32>,
  p3: vec4<f32>,
  liftTime: vec4<f32>,
  gammaGuide: vec4<f32>,
  gainInvW: vec4<f32>,
  texelInfo: vec4<f32>, // invH, width, height, splitCompareX
  curveInfo: vec4<f32>, // x: curveStrength (0..1), y: lut3dStrength (0..1), z: lut3dSize, w: hslMode (0=off, 1=on, 2..9=soloBand+2)
  fx0: vec4<f32>, // pixelate, posterize, glitch, fisheye
  fx1: vec4<f32>, // halftone, specialMode (0..12), specialStrength, letterbox
  hslBands: array<vec4<f32>, 8>, // 8 perceptual color bands: (hue, sat, lum, 0)
};

@group(0) @binding(0) var<uniform> g: GradeUniforms;
@group(0) @binding(1) var sceneSampler: sampler;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var curveLutTex: texture_2d<f32>;
@group(0) @binding(4) var lut3dTex: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0)
  );
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0)
  );
  var out: VSOut;
  out.pos = vec4<f32>(quad[vid], 0.0, 1.0);
  out.uv = uvs[vid];
  return out;
}

fn hash12(p: vec2<f32>, t: f32) -> f32 {
  var p3 = fract(vec3<f32>(p.xyx) * 0.1031 + t * 0.173);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn rgbToHsl(c: vec3<f32>) -> vec3<f32> {
  let maxC = max(c.r, max(c.g, c.b));
  let minC = min(c.r, min(c.g, c.b));
  let l = (maxC + minC) * 0.5;
  let d = maxC - minC;
  if (d < 0.00001) {
    return vec3<f32>(0.0, 0.0, l);
  }
  let s = select(d / max(0.00001, maxC + minC), d / max(0.00001, 2.0 - maxC - minC), l > 0.5);
  var h = 0.0;
  if (maxC == c.r) {
    h = ((c.g - c.b) / d + select(0.0, 6.0, c.g < c.b)) / 6.0;
  } else if (maxC == c.g) {
    h = ((c.b - c.r) / d + 2.0) / 6.0;
  } else {
    h = ((c.r - c.g) / d + 4.0) / 6.0;
  }
  return vec3<f32>(h, s, l);
}

fn hue2rgb(p: f32, q: f32, tIn: f32) -> f32 {
  var t = tIn;
  if (t < 0.0) { t += 1.0; }
  if (t > 1.0) { t -= 1.0; }
  if (t < 0.1666667) { return p + (q - p) * 6.0 * t; }
  if (t < 0.5) { return q; }
  if (t < 0.6666667) { return p + (q - p) * (0.6666667 - t) * 6.0; }
  return p;
}

fn hslToRgb(hsl: vec3<f32>) -> vec3<f32> {
  if (hsl.y < 0.00001) {
    return vec3<f32>(hsl.z);
  }
  let q = select(hsl.z + hsl.y - hsl.z * hsl.y, hsl.z * (1.0 + hsl.y), hsl.z < 0.5);
  let p = 2.0 * hsl.z - q;
  return vec3<f32>(
    hue2rgb(p, q, hsl.x + 0.3333333),
    hue2rgb(p, q, hsl.x),
    hue2rgb(p, q, hsl.x - 0.3333333)
  );
}

fn applyHslSecondary(inRgb: vec3<f32>, hslMode: f32) -> vec3<f32> {
  let c = clamp(inRgb, vec3<f32>(0.0), vec3<f32>(1.0));
  let hsl = rgbToHsl(c);
  let satGate = smoothstep(0.04, 0.16, hsl.y);
  var centers = array<f32, 8>(
    0.0, 0.0833333, 0.1666667, 0.3333333, 0.5, 0.625, 0.7638889, 0.8888889
  );
  let soloIdx = i32(round(hslMode)) - 2;

  var dHue = 0.0;
  var dSat = 0.0;
  var dLum = 0.0;
  var soloW = 0.0;

  for (var i: i32 = 0; i < 8; i++) {
    let ctr = centers[i];
    let prev = centers[(i + 7) % 8];
    let next = centers[(i + 1) % 8];
    var diff = hsl.x - ctr;
    if (diff > 0.5) { diff -= 1.0; }
    if (diff < -0.5) { diff += 1.0; }
    var leftSpan = ctr - prev;
    if (leftSpan <= 0.0) { leftSpan += 1.0; }
    var rightSpan = next - ctr;
    if (rightSpan <= 0.0) { rightSpan += 1.0; }

    var w = 0.0;
    if (diff < 0.0 && -diff < leftSpan) {
      w = 0.5 + 0.5 * cos(3.14159265 * (-diff) / leftSpan);
    } else if (diff >= 0.0 && diff < rightSpan) {
      w = 0.5 + 0.5 * cos(3.14159265 * diff / rightSpan);
    }

    if (w > 0.0001) {
      let adj = g.hslBands[i];
      dHue += adj.x * w;
      dSat += adj.y * w;
      dLum += adj.z * w;
      if (soloIdx == i) {
        soloW = w;
      }
    }
  }

  let nh = fract(hsl.x + dHue * 0.125 * satGate + 1.0);
  let ns = clamp(hsl.y * (1.0 + dSat * satGate), 0.0, 1.0);
  let nl = clamp(hsl.z + dLum * 0.35 * satGate * (1.0 - abs(2.0 * hsl.z - 1.0) * 0.55), 0.0, 1.0);
  var outCol = hslToRgb(vec3<f32>(nh, ns, nl));

  if (soloIdx >= 0 && soloIdx < 8) {
    let keep = clamp(soloW * satGate, 0.0, 1.0);
    let mono = vec3<f32>(dot(outCol, vec3<f32>(0.2126, 0.7152, 0.0722)) * 0.42);
    outCol = mix(mono, outCol, keep);
  }
  return outCol;
}

fn thermalColor(t: f32) -> vec3<f32> {
  let x = clamp(t, 0.0, 1.0);
  if (x < 0.25) {
    let k = x / 0.25;
    return vec3<f32>(0.06 + k * 0.26, 0.02 + k * 0.04, 0.22 + k * 0.45);
  }
  if (x < 0.52) {
    let k = (x - 0.25) / 0.27;
    return vec3<f32>(0.32 + k * 0.56, 0.06 + k * 0.08, 0.67 - k * 0.42);
  }
  if (x < 0.78) {
    let k = (x - 0.52) / 0.26;
    return vec3<f32>(0.88 + k * 0.12, 0.14 + k * 0.64, 0.25 - k * 0.22);
  }
  let k = (x - 0.78) / 0.22;
  return vec3<f32>(1.0, 0.78 + k * 0.22, 0.03 + k * 0.94);
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  var uv = in.uv;
  let origUv = in.uv;
  let texel = vec2<f32>(g.gainInvW.w, g.texelInfo.x);
  let timeSec = g.liftTime.w;
  let splitX = g.texelInfo.w;
  let mode = i32(round(g.fx1.y));
  let ms = g.fx1.z;

  if (splitX > 0.01 && origUv.x < splitX) {
    var raw = textureSampleLevel(sceneTex, sceneSampler, origUv, 0.0).rgb;
    if (abs(origUv.x - splitX) < texel.x * 1.6) {
      raw = vec3<f32>(0.95, 0.95, 0.95);
    }
    return vec4<f32>(raw, 1.0);
  }

  // Mirror Split (3) & Kaleidoscope 4x (4)
  if (mode == 3 && ms > 0.01) {
    if (uv.x > 0.5) {
      uv.x = 1.0 - uv.x;
    }
  } else if (mode == 4 && ms > 0.01) {
    var ku = abs(uv.x - 0.5) * 2.0;
    var kv = abs(uv.y - 0.5) * 2.0;
    if (ku > 0.5) { ku = 1.0 - ku; }
    if (kv > 0.5) { kv = 1.0 - kv; }
    uv = clamp(vec2<f32>(ku * 1.85, kv * 1.85), vec2<f32>(0.0), vec2<f32>(1.0));
  }

  // Fisheye / Barrel / Pincushion / CRT Curvature (9)
  let warpAmt = g.fx0.w + select(0.0, 0.32 * ms, mode == 9);
  if (abs(warpAmt) > 0.01) {
    let dv = uv - vec2<f32>(0.5, 0.5);
    let r2 = dot(dv, dv);
    uv = vec2<f32>(0.5, 0.5) + dv * (1.0 + warpAmt * 1.35 * r2);
  }

  // CRT Curved Tube Black Border
  if (mode == 9) {
    let outOfBounds = (uv.x < 0.01 || uv.x > 0.99) || (uv.y < 0.01 || uv.y > 0.99);
    if (outOfBounds) {
      return vec4<f32>(0.02, 0.02, 0.02, 1.0);
    }
  }
  uv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));

  // Pixelate / Mosaic Block Quantization
  if (g.fx0.x > 0.01) {
    let aspect = g.texelInfo.y / max(1.0, g.texelInfo.z);
    let cellsX = max(14.0, 140.0 - g.fx0.x * 116.0);
    let cellsY = max(8.0, cellsX / max(0.35, aspect));
    uv = vec2<f32>(
      (floor(uv.x * cellsX) + 0.5) / cellsX,
      (floor(uv.y * cellsY) + 0.5) / cellsY
    );
  }

  // Animated Digital Glitch Horizontal Slice Tearing
  if (g.fx0.z > 0.01) {
    let sliceY = floor(uv.y * 26.0);
    let tick = floor(timeSec * 12.0);
    let rnd = fract(sin(sliceY * 127.1 + tick * 31.7) * 43758.5453);
    if (rnd > (0.78 - g.fx0.z * 0.22)) {
      let shift = (rnd - 0.86) * 0.24 * g.fx0.z;
      uv.x = clamp(uv.x + shift, 0.0, 1.0);
    }
  }

  if (g.p3.z > 0.01) {
    let wobble = sin(uv.y * 42.0 + timeSec * 11.0) * 0.0016 * g.p3.z;
    uv.x = clamp(uv.x + wobble, 0.0, 1.0);
  }

  let ca = (g.p2.z * 0.006) + (g.p3.z * 0.0035) + (g.fx0.z * 0.014);
  var rgb: vec3<f32>;
  if (ca > 0.0002) {
    let dir = (uv - vec2<f32>(0.5, 0.5)) * ca + vec2<f32>(g.fx0.z * 0.006, 0.0);
    let r = textureSampleLevel(sceneTex, sceneSampler, clamp(uv + dir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let gr = textureSampleLevel(sceneTex, sceneSampler, uv, 0.0).g;
    let b = textureSampleLevel(sceneTex, sceneSampler, clamp(uv - dir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    rgb = vec3<f32>(r, gr, b);
  } else {
    rgb = textureSampleLevel(sceneTex, sceneSampler, uv, 0.0).rgb;
  }

  // Radial Zoom Blur (7)
  if (mode == 7 && ms > 0.01) {
    let rDir = (uv - vec2<f32>(0.5, 0.5)) * 0.075 * ms;
    var rAcc = rgb;
    rAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv - rDir * 0.25, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    rAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv - rDir * 0.5, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    rAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv - rDir * 0.75, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    rAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv - rDir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    rgb = rAcc * 0.2;
  }

  // Tilt-Shift Miniature Vertical Depth-of-Field Blur (8)
  if (mode == 8 && ms > 0.01) {
    let fDist = abs(origUv.y - 0.52);
    if (fDist > 0.16) {
      let blurRad = clamp((fDist - 0.16) * 24.0 * ms, 0.0, 12.0);
      let ts = texel * blurRad;
      var tAcc = rgb * 0.24;
      tAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv + vec2<f32>( ts.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.19;
      tAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv + vec2<f32>(-ts.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.19;
      tAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv + vec2<f32>(0.0,  ts.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.19;
      tAcc += textureSampleLevel(sceneTex, sceneSampler, clamp(uv + vec2<f32>(0.0, -ts.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.19;
      rgb = tAcc;
    }
  }

  // Anamorphic Horizontal Lens Streak Flare (12)
  if (mode == 12 && ms > 0.01) {
    var streak = 0.0;
    for (var s: i32 = -3; s <= 3; s++) {
      let sUv = clamp(uv + vec2<f32>(f32(s) * 0.022, 0.0), vec2<f32>(0.0), vec2<f32>(1.0));
      let sc = textureSampleLevel(sceneTex, sceneSampler, sUv, 0.0).rgb;
      let sl = dot(sc, vec3<f32>(0.2126, 0.7152, 0.0722));
      streak += max(0.0, sl - 0.62) * 0.42;
    }
    rgb += vec3<f32>(0.26, 0.68, 1.0) * streak * ms;
  }

  // Neon Edge Outline Sobel (5)
  if (mode == 5 && ms > 0.01) {
    let eL = dot(textureSampleLevel(sceneTex, sceneSampler, clamp(uv - vec2<f32>(texel.x * 2.0, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let eR = dot(textureSampleLevel(sceneTex, sceneSampler, clamp(uv + vec2<f32>(texel.x * 2.0, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let eU = dot(textureSampleLevel(sceneTex, sceneSampler, clamp(uv - vec2<f32>(0.0, texel.y * 2.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let eD = dot(textureSampleLevel(sceneTex, sceneSampler, clamp(uv + vec2<f32>(0.0, texel.y * 2.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let edge = clamp(length(vec2<f32>(eR - eL, eD - eU)) * 6.5, 0.0, 1.0);
    let neonCol = vec3<f32>(0.2 + 0.8 * origUv.x, 0.88 - 0.42 * origUv.x, 1.0) * edge;
    rgb = rgb * (1.0 - 0.82 * ms) + neonCol * ms;
  }

  if (g.p2.w > 0.08) {
    let stepUv = texel * g.p2.w * 1.4;
    var acc = rgb * 0.24;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>( stepUv.x, 0.0), 0.0).rgb * 0.12;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(-stepUv.x, 0.0), 0.0).rgb * 0.12;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(0.0,  stepUv.y), 0.0).rgb * 0.12;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(0.0, -stepUv.y), 0.0).rgb * 0.12;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>( stepUv.x,  stepUv.y), 0.0).rgb * 0.07;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(-stepUv.x,  stepUv.y), 0.0).rgb * 0.07;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>( stepUv.x, -stepUv.y), 0.0).rgb * 0.07;
    acc += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(-stepUv.x, -stepUv.y), 0.0).rgb * 0.07;
    rgb = acc;
  }

  if (g.p2.y > 0.01) {
    let s1 = textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(texel.x, 0.0), 0.0).rgb;
    let s2 = textureSampleLevel(sceneTex, sceneSampler, uv - vec2<f32>(texel.x, 0.0), 0.0).rgb;
    let s3 = textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(0.0, texel.y), 0.0).rgb;
    let s4 = textureSampleLevel(sceneTex, sceneSampler, uv - vec2<f32>(0.0, texel.y), 0.0).rgb;
    let avg = (s1 + s2 + s3 + s4) * 0.25;
    rgb = rgb + (rgb - avg) * (g.p2.y * 1.6);
  }

  if (g.p3.w > 0.01) {
    let bStep = texel * 6.5;
    var bloom = textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>( bStep.x,  bStep.y), 0.0).rgb;
    bloom += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(-bStep.x,  bStep.y), 0.0).rgb;
    bloom += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>( bStep.x, -bStep.y), 0.0).rgb;
    bloom += textureSampleLevel(sceneTex, sceneSampler, uv + vec2<f32>(-bStep.x, -bStep.y), 0.0).rgb;
    bloom *= 0.25;
    let hiMask = smoothstep(0.45, 1.0, dot(bloom, vec3<f32>(0.2126, 0.7152, 0.0722)));
    rgb = 1.0 - (1.0 - rgb) * (1.0 - bloom * hiMask * g.p3.w * 0.52);
  }

  rgb = rgb * pow(2.0, g.p1.x * 1.25);
  rgb = rgb + vec3<f32>(g.p0.x * 0.45);

  let lift = g.liftTime.xyz;
  let gamma = g.gammaGuide.xyz;
  let gain = g.gainInvW.xyz;
  rgb = rgb * (vec3<f32>(1.0) + gain);
  rgb = rgb + lift * (vec3<f32>(1.0) - clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)));
  let safeRgb = max(rgb, vec3<f32>(0.0001));
  let gammaExp = clamp(vec3<f32>(1.0) - gamma * 0.85, vec3<f32>(0.35), vec3<f32>(2.4));
  rgb = pow(safeRgb, gammaExp);

  let luma0 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  let shadowMask = 1.0 - smoothstep(0.0, 0.55, luma0);
  let highMask = smoothstep(0.45, 1.0, luma0);
  rgb += vec3<f32>(g.p2.x * 0.35 * shadowMask);
  rgb += vec3<f32>(g.p1.w * 0.35 * highMask);

  let contrastMul = 1.0 + g.p0.y * 0.95;
  rgb = (rgb - vec3<f32>(0.5)) * contrastMul + vec3<f32>(0.5);

  let temp = g.p1.y * 0.24;
  let tint = g.p1.z * 0.2;
  rgb.r += temp + tint * 0.5;
  rgb.g -= tint * 0.75;
  rgb.b -= temp - tint * 0.5;

  let luma1 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  let satMul = max(0.0, 1.0 + g.p0.z);
  rgb = mix(vec3<f32>(luma1), rgb, satMul);

  if (abs(g.p0.w) > 0.005) {
    let maxC = max(rgb.r, max(rgb.g, rgb.b));
    let minC = min(rgb.r, min(rgb.g, rgb.b));
    let currentSat = maxC - minC;
    let vibBoost = g.p0.w * (1.0 - clamp(currentSat * 1.4, 0.0, 1.0)) * 0.75;
    let luma2 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3<f32>(luma2), rgb, 1.0 + vibBoost);
  }

  // 8-Band HSL Secondary Color Mixer (DaVinci / Lightroom / Photoshop Camera Raw)
  if (g.curveInfo.w > 0.5) {
    rgb = applyHslSecondary(rgb, g.curveInfo.w);
  }

  // 256-entry GPU 1D RGB Tone Curve LUT Lookup!
  let cStrength = g.curveInfo.x;
  if (cStrength > 0.005) {
    let cl = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    let cr = textureSampleLevel(curveLutTex, sceneSampler, vec2<f32>(cl.r, 0.5), 0.0).r;
    let cg = textureSampleLevel(curveLutTex, sceneSampler, vec2<f32>(cl.g, 0.5), 0.0).g;
    let cb = textureSampleLevel(curveLutTex, sceneSampler, vec2<f32>(cl.b, 0.5), 0.0).b;
    rgb = mix(rgb, vec3<f32>(cr, cg, cb), cStrength);
  }

  // Real-Time GPU 3D .cube LUT Trilinear Sampler (packed N*N x N slice strip)
  let lutStr = g.curveInfo.y;
  let lutN = g.curveInfo.z;
  if (lutStr > 0.005 && lutN >= 2.0) {
    let cl3 = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    let maxIdx = lutN - 1.0;
    let bCoord = cl3.b * maxIdx;
    let b0 = floor(bCoord);
    let b1 = min(b0 + 1.0, maxIdx);
    let bFrac = bCoord - b0;
    let invW = 1.0 / (lutN * lutN);
    let v = (0.5 + cl3.g * maxIdx) / lutN;
    let u0 = (b0 * lutN + 0.5 + cl3.r * maxIdx) * invW;
    let u1 = (b1 * lutN + 0.5 + cl3.r * maxIdx) * invW;
    let lutC0 = textureSampleLevel(lut3dTex, sceneSampler, vec2<f32>(u0, v), 0.0).rgb;
    let lutC1 = textureSampleLevel(lut3dTex, sceneSampler, vec2<f32>(u1, v), 0.0).rgb;
    rgb = mix(rgb, mix(lutC0, lutC1, bFrac), lutStr);
  }

  // Special Creative Color/Optical Modes (Thermal, Night Vision, Infrared, X-Ray, Solarize)
  if (mode == 1 && ms > 0.01) {
    let tLum = clamp(dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    rgb = mix(rgb, thermalColor(tLum), ms);
  } else if (mode == 2 && ms > 0.01) {
    let nLum = clamp(dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)) * 1.28, 0.0, 1.0);
    let nvg = vec3<f32>(nLum * 0.14, pow(max(nLum, 0.0001), 0.8) * 1.05, nLum * 0.24);
    rgb = mix(rgb, nvg, ms);
  } else if (mode == 6 && ms > 0.01) {
    let ir = vec3<f32>(clamp(rgb.g * 1.25 + rgb.r * 0.15, 0.0, 1.0), clamp(rgb.b * 0.85 + rgb.r * 0.22, 0.0, 1.0), clamp(rgb.b * 0.72 + rgb.g * 0.15, 0.0, 1.0));
    rgb = mix(rgb, ir, ms);
  } else if (mode == 10 && ms > 0.01) {
    let xLum = clamp(1.0 - dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    let xray = vec3<f32>(pow(max(xLum, 0.0001), 1.25) * 0.52, pow(max(xLum, 0.0001), 0.95) * 0.92, pow(max(xLum, 0.0001), 0.82) * 1.08);
    rgb = mix(rgb, xray, ms);
  } else if (mode == 11 && ms > 0.01) {
    let sol = vec3<f32>(
      select(rgb.r * 2.0, (1.0 - rgb.r) * 2.0, rgb.r > 0.5),
      select(rgb.g * 2.0, (1.0 - rgb.g) * 2.0, rgb.g > 0.5),
      select(rgb.b * 2.0, (1.0 - rgb.b) * 2.0, rgb.b > 0.5)
    );
    rgb = mix(rgb, sol, ms);
  }

  // Posterize Graphic Banding
  if (g.fx0.y > 0.01) {
    let levels = max(2.0, round(14.0 - g.fx0.y * 10.5));
    rgb = round(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)) * levels) / levels;
  }

  // Comic / Print Halftone Dot Screen
  if (g.fx1.x > 0.01) {
    let hLum = clamp(dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    let dotPat = (sin(in.pos.x * 0.9) * sin(in.pos.y * 0.9)) * 0.5 + 0.5;
    let ink = select(0.16, 1.06, hLum > dotPat * 0.92);
    rgb = mix(rgb, rgb * ink, g.fx1.x * 0.82);
  }

  let scanStrength = max(g.p3.z, max(select(0.0, 0.85 * ms, mode == 2), select(0.0, 1.0 * ms, mode == 9)));
  if (scanStrength > 0.01) {
    let scan = sin(in.pos.y * 1.65) * 0.5 + 0.5;
    rgb *= 1.0 - (0.18 * scanStrength * scan);
    if (g.p3.z > 0.01) {
      let trackY = fract(timeSec * 0.18);
      let trackBar = exp(-abs(origUv.y - trackY) * 45.0) * 0.1 * g.p3.z;
      rgb += vec3<f32>(trackBar);
    }
  }

  if (g.p3.y > 0.01) {
    let n = (hash12(floor(in.pos.xy), fract(timeSec * 60.0)) - 0.5) * 0.18 * g.p3.y;
    rgb += vec3<f32>(n);
  }

  if (g.p3.x > 0.01) {
    let d = distance(origUv, vec2<f32>(0.5, 0.5));
    let vig = smoothstep(0.32, 0.88, d) * g.p3.x * 0.82;
    rgb *= (1.0 - vig);
  }

  // Cinema Scope 2.39:1 Letterbox Matte Bars
  if (g.fx1.w > 0.01) {
    let barH = 0.125 * g.fx1.w;
    if (origUv.y < barH || origUv.y > (1.0 - barH)) {
      rgb = vec3<f32>(0.015, 0.015, 0.015);
    }
  }

  if (g.gammaGuide.w > 0.5) {
    let px = in.pos.x;
    let py = in.pos.y;
    let w = g.texelInfo.y;
    let h = g.texelInfo.z;
    let onOuterV = (abs(uv.x - 0.05) < texel.x * 1.3 || abs(uv.x - 0.95) < texel.x * 1.3) && (uv.y >= 0.05 && uv.y <= 0.95);
    let onOuterH = (abs(uv.y - 0.05) < texel.y * 1.3 || abs(uv.y - 0.95) < texel.y * 1.3) && (uv.x >= 0.05 && uv.x <= 0.95);
    let onOuter = onOuterV || onOuterH;
    let onInnerV = (abs(uv.x - 0.10) < texel.x * 1.1 || abs(uv.x - 0.90) < texel.x * 1.1) && (uv.y >= 0.10 && uv.y <= 0.90);
    let onInnerH = (abs(uv.y - 0.10) < texel.y * 1.1 || abs(uv.y - 0.90) < texel.y * 1.1) && (uv.x >= 0.10 && uv.x <= 0.90);
    let onInner = onInnerV || onInnerH;
    let onCrossV = abs(px - w * 0.5) < 1.0 && abs(py - h * 0.5) < 16.0;
    let onCrossH = abs(py - h * 0.5) < 1.0 && abs(px - w * 0.5) < 16.0;
    let onCross = onCrossV || onCrossH;
    if (onOuter) {
      rgb = mix(rgb, vec3<f32>(0.95, 0.39, 0.33), 0.6);
    } else if (onInner || onCross) {
      rgb = mix(rgb, vec3<f32>(1.0, 1.0, 1.0), 0.35);
    }
  }

  return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

interface CachedGpuTexture {
  texture: GPUTexture;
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

export class HybridCompositor {
  private canvas: HTMLCanvasElement;
  private backend: RenderBackend = 'canvas2d';
  private adapterName = 'Canvas 2D Software';

  // Tier 1: WebGPU
  private device: GPUDevice | null = null;
  private gpuCtx: GPUCanvasContext | null = null;
  private swapFormat: GPUTextureFormat = 'bgra8unorm';
  private onDeviceLostCb: (() => void) | null = null;
  private sampler: GPUSampler | null = null;
  private layer2DModule: GPUShaderModule | null = null;
  private layerExtModule: GPUShaderModule | null = null;
  private layer2DPipeline: GPURenderPipeline | null = null;
  private layerExtPipeline: GPURenderPipeline | null = null;
  private blend2DPipelines = new Map<BlendMode, GPURenderPipeline>();
  private blendExtPipelines = new Map<BlendMode, GPURenderPipeline>();
  private postGradePipeline: GPURenderPipeline | null = null;
  private textOverlayPipeline: GPURenderPipeline | null = null;
  private postBindGroup: GPUBindGroup | null = null;
  private gradeUniformBuf: GPUBuffer | null = null;
  private gradeScratch = new Float32Array(76);
  private layerScratch = new Float32Array(44);
  private layerUniformPool: GPUBuffer[] = [];
  private sceneTexture: GPUTexture | null = null;
  private whiteMaskTexture: GPUTexture | null = null;
  private curveLutTexture: GPUTexture | null = null;
  private lut3dTexture: GPUTexture | null = null;
  private lut3dTexSize = 0;
  private lastCurveHash = '';
  private lastLut3dHash = '';
  private sceneWidth = 0;
  private sceneHeight = 0;
  private imageTexCache = new Map<string, CachedGpuTexture>();
  private textTexCache = new Map<string, CachedGpuTexture>();
  private textRasterCanvas: HTMLCanvasElement | null = null;
  private measureCanvas: HTMLCanvasElement | null = null;

  // Tier 2: WebGL2 GLSL 300 es
  private webgl2: WebGL2Compositor | null = null;

  // Tier 3: Canvas 2D
  private ctx2d: CanvasRenderingContext2D | null = null;
  private maxTextureDim = 4096;
  private initialized = false;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  getBackend(): RenderBackend {
    return this.backend;
  }

  getAdapterName(): string {
    return this.adapterName;
  }

  getMaxTextureDimension(): number {
    return this.maxTextureDim;
  }

  async init(
    preferGPU = true,
    onDeviceLost?: () => void,
    allowWebGPU = true
  ): Promise<{ backend: RenderBackend; adapterName: string }> {
    this.onDeviceLostCb = onDeviceLost ?? null;
    if (preferGPU && allowWebGPU && typeof navigator !== 'undefined' && navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter({
          powerPreference: 'high-performance',
        });
        if (adapter) {
          const device = await adapter.requestDevice({ label: 'Concat4K60Device' });
          const gpuCtx = this.canvas.getContext('webgpu') as unknown as GPUCanvasContext | null;
          if (gpuCtx && !this.disposed) {
            const format = navigator.gpu.getPreferredCanvasFormat();
            this.swapFormat = format;
            gpuCtx.configure({
              device,
              format,
              alphaMode: 'opaque',
            });

            this.device = device;
            this.gpuCtx = gpuCtx;
            this.backend = 'webgpu';
            const devLimits = (device as unknown as { limits?: { maxTextureDimension2D?: number } }).limits;
            this.maxTextureDim = Math.min(8192, Math.max(2048, Number(devLimits?.maxTextureDimension2D || 4096)));

            const info = adapter.info;
            this.adapterName =
              info?.description ||
              [info?.vendor, info?.architecture].filter(Boolean).join(' ') ||
              'WebGPU Hardware GPU';

            this.setupWebGPUPipelines(device, format);
            (
              device as unknown as {
                addEventListener?: (e: string, cb: (ev: { error?: { message?: string } }) => void) => void;
                lost?: Promise<{ reason?: string; message?: string }>;
              }
            ).addEventListener?.('uncapturederror', (ev) => {
              console.error('[WebGPU Error]', ev.error?.message || ev);
            });
            device.lost?.then((lostInfo) => {
              if (!this.disposed && lostInfo.reason !== 'destroyed') {
                this.device = null;
                this.gpuCtx = null;
                this.onDeviceLostCb?.();
              }
            });
            this.initialized = true;
            return { backend: this.backend, adapterName: this.adapterName };
          }
        }
      } catch {
        // Fall through to WebGL2
      }
    }

    if (preferGPU) {
      try {
        const gl = this.canvas.getContext('webgl2', {
          alpha: false,
          antialias: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
        if (gl && !this.disposed) {
          this.webgl2 = new WebGL2Compositor(gl);
          this.backend = 'webgl2';
          this.adapterName = this.webgl2.rendererName;
          this.maxTextureDim = Math.min(8192, Math.max(2048, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096)));
          this.initialized = true;
          return { backend: this.backend, adapterName: this.adapterName };
        }
      } catch {
        // Fall through to Canvas 2D
      }
    }

    this.backend = 'canvas2d';
    this.adapterName = 'Canvas 2D Compositor';
    this.maxTextureDim = 8192;
    this.ctx2d = this.canvas.getContext('2d', { alpha: false });
    this.initialized = true;
    return { backend: this.backend, adapterName: this.adapterName };
  }

  private setupWebGPUPipelines(device: GPUDevice, swapFormat: GPUTextureFormat) {
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const layer2DModule = device.createShaderModule({ label: 'Layer2DShader', code: LAYER_2D_WGSL });
    const layerExtModule = device.createShaderModule({ label: 'LayerExtShader', code: LAYER_EXTERNAL_WGSL });
    const postModule = device.createShaderModule({ label: 'PostGrade4KShader', code: POST_GRADE_WGSL });
    this.layer2DModule = layer2DModule;
    this.layerExtModule = layerExtModule;
    this.blend2DPipelines.clear();
    this.blendExtPipelines.clear();
    this.postBindGroup = null;

    const alphaBlend = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    this.layer2DPipeline = device.createRenderPipeline({
      label: 'Layer2DPipeline',
      layout: 'auto',
      vertex: { module: layer2DModule, entryPoint: 'vs_main' },
      fragment: { module: layer2DModule, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm', blend: alphaBlend }] },
      primitive: { topology: 'triangle-list' },
    });
    this.blend2DPipelines.set('normal', this.layer2DPipeline);

    this.layerExtPipeline = device.createRenderPipeline({
      label: 'LayerExternalVideoPipeline',
      layout: 'auto',
      vertex: { module: layerExtModule, entryPoint: 'vs_main' },
      fragment: { module: layerExtModule, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm', blend: alphaBlend }] },
      primitive: { topology: 'triangle-list' },
    });
    this.blendExtPipelines.set('normal', this.layerExtPipeline);

    this.postGradePipeline = device.createRenderPipeline({
      label: 'PostGradePipeline',
      layout: 'auto',
      vertex: { module: postModule, entryPoint: 'vs_main' },
      fragment: { module: postModule, entryPoint: 'fs_main', targets: [{ format: swapFormat }] },
      primitive: { topology: 'triangle-list' },
    });

    this.textOverlayPipeline = device.createRenderPipeline({
      label: 'TextOverlayPipeline',
      layout: 'auto',
      vertex: { module: layer2DModule, entryPoint: 'vs_main' },
      fragment: { module: layer2DModule, entryPoint: 'fs_main', targets: [{ format: swapFormat, blend: alphaBlend }] },
      primitive: { topology: 'triangle-list' },
    });

    this.gradeUniformBuf = device.createBuffer({
      label: 'GradeUniforms',
      size: 304, // (11 + 8) * vec4<f32> = 304 bytes
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.curveLutTexture = device.createTexture({
      label: 'CurveLut256x1',
      size: [256, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.lut3dTexture = device.createTexture({
      label: 'CubeLut3DStrip',
      size: [4, 2],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.lut3dTexSize = 2;

    this.whiteMaskTexture?.destroy();
    this.whiteMaskTexture = device.createTexture({
      label: 'WhiteMask1x1',
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.whiteMaskTexture },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4 },
      [1, 1]
    );

    this.layerUniformPool = [];
    for (let i = 0; i < 16; i++) {
      this.layerUniformPool.push(
        device.createBuffer({
          label: `LayerUniform_${i}`,
          size: 176, // 11 * vec4<f32> = 176 bytes
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
      );
    }
  }

  private getLayerPipeline(mode: BlendMode, isExternal: boolean): GPURenderPipeline {
    const safeMode: BlendMode = mode || 'normal';
    const map = isExternal ? this.blendExtPipelines : this.blend2DPipelines;
    const existing = map.get(safeMode);
    if (existing) return existing;

    const device = this.device!;
    const mod = isExternal ? this.layerExtModule! : this.layer2DModule!;
    const alphaBlend = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
    const colorBlendMap: Record<BlendMode, { srcFactor: string; dstFactor: string; operation: string }> = {
      normal: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      screen: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src', operation: 'add' },
      multiply: { srcFactor: 'dst', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      add: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
      overlay: { srcFactor: 'dst', dstFactor: 'src-alpha', operation: 'add' },
    };
    const pipe = device.createRenderPipeline({
      label: `Layer_${isExternal ? 'Ext' : '2D'}_${safeMode}`,
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vs_main' },
      fragment: {
        module: mod,
        entryPoint: 'fs_main',
        targets: [{ format: 'rgba8unorm', blend: { color: colorBlendMap[safeMode], alpha: alphaBlend } }],
      },
      primitive: { topology: 'triangle-list' },
    });
    map.set(safeMode, pipe);
    return pipe;
  }

  private ensureSceneTexture(width: number, height: number) {
    if (!this.device) return;
    if (this.sceneTexture && this.sceneWidth === width && this.sceneHeight === height) return;
    this.sceneTexture?.destroy();
    this.sceneTexture = this.device.createTexture({
      label: 'SceneIntermediate4K',
      size: [width, height],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this.sceneWidth = width;
    this.sceneHeight = height;
    this.postBindGroup = null;
  }

  private scratchVideoCanvas: HTMLCanvasElement | null = null;
  private scratchVideoCtx: CanvasRenderingContext2D | null = null;

  private uploadExternalSourceTexture(
    cacheKey: string,
    source: HTMLImageElement | HTMLCanvasElement,
    w: number,
    h: number,
    hash: string
  ): CachedGpuTexture | null {
    if (!this.device || w <= 0 || h <= 0) return null;
    const existing = this.imageTexCache.get(cacheKey);
    if (existing && existing.hash === hash) return existing;

    // Reuse existing GPUTexture allocation if dimensions match (zero allocation churn during video scrubbing)
    let texture = existing && existing.width === w && existing.height === h ? existing.texture : null;
    if (!texture) {
      existing?.texture.destroy();
      texture = this.device.createTexture({
        label: `MediaTex_${cacheKey}`,
        size: [w, h],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    try {
      this.device.queue.copyExternalImageToTexture({ source }, { texture }, [w, h]);
    } catch {
      return null;
    }
    const entry = { texture, width: w, height: h, hash };
    this.imageTexCache.set(cacheKey, entry);
    return entry;
  }

  private getOrUploadImageTexture(mediaId: string, img: HTMLImageElement): CachedGpuTexture | null {
    if (!img.complete || img.naturalWidth === 0) return null;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    return this.uploadExternalSourceTexture(mediaId, img, w, h, `${img.src}_${w}x${h}`);
  }

  private getOrUploadDecodedVideoFrameTexture(
    cacheKey: string,
    frame: VideoFrame,
    isExport = false
  ): CachedGpuTexture | null {
    let w = frame.displayWidth || frame.codedWidth;
    let h = frame.displayHeight || frame.codedHeight;
    if (w <= 0 || h <= 0) return null;
    const maxDim = isExport ? this.maxTextureDim : Math.min(this.maxTextureDim, 1920);
    if (w > maxDim || h > maxDim) {
      const k = maxDim / Math.max(w, h);
      w = Math.max(2, Math.round(w * k));
      h = Math.max(2, Math.round(h * k));
    }
    const hash = `vf_${w}x${h}_${frame.timestamp}`;
    const existing = this.imageTexCache.get(cacheKey);
    if (existing && existing.hash === hash) return existing;

    if (!this.scratchVideoCanvas && typeof document !== 'undefined') {
      this.scratchVideoCanvas = document.createElement('canvas');
      this.scratchVideoCtx = this.scratchVideoCanvas.getContext('2d', { alpha: false });
    }
    if (!this.scratchVideoCanvas || !this.scratchVideoCtx) return null;
    if (this.scratchVideoCanvas.width !== w) this.scratchVideoCanvas.width = w;
    if (this.scratchVideoCanvas.height !== h) this.scratchVideoCanvas.height = h;
    try {
      this.scratchVideoCtx.drawImage(frame, 0, 0, w, h);
    } catch {
      return null;
    }
    return this.uploadExternalSourceTexture(cacheKey, this.scratchVideoCanvas, w, h, hash);
  }

  private getOrUploadVideoFrameTexture(
    mediaId: string,
    video: HTMLVideoElement,
    isExport = false
  ): CachedGpuTexture | null {
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return null;
    let w = video.videoWidth;
    let h = video.videoHeight;
    // Cap CPU->GPU fallback video upload dimension during live preview so 4K/8K clips stay responsive on all GPUs
    const maxDim = isExport ? this.maxTextureDim : Math.min(this.maxTextureDim, 1920);
    if (w > maxDim || h > maxDim) {
      const k = maxDim / Math.max(w, h);
      w = Math.max(2, Math.round(w * k));
      h = Math.max(2, Math.round(h * k));
    }
    const hash = `vid_${w}x${h}_${video.currentTime.toFixed(4)}_${video.readyState}`;
    const existing = this.imageTexCache.get(`${mediaId}_vframe`);
    if (existing && existing.hash === hash) return existing;

    if (!this.scratchVideoCanvas && typeof document !== 'undefined') {
      this.scratchVideoCanvas = document.createElement('canvas');
      this.scratchVideoCtx = this.scratchVideoCanvas.getContext('2d', { alpha: false });
    }
    if (!this.scratchVideoCanvas || !this.scratchVideoCtx) return null;
    if (this.scratchVideoCanvas.width !== w) this.scratchVideoCanvas.width = w;
    if (this.scratchVideoCanvas.height !== h) this.scratchVideoCanvas.height = h;
    try {
      this.scratchVideoCtx.drawImage(video, 0, 0, w, h);
    } catch {
      return null;
    }
    return this.uploadExternalSourceTexture(`${mediaId}_vframe`, this.scratchVideoCanvas, w, h, hash);
  }

  private getOrUploadTextTexture(
    clip: TimelineClip,
    _canvasWidth: number,
    canvasHeight: number
  ): { cached: CachedGpuTexture; unscaledW: number; unscaledH: number } | null {
    if (!this.device) return null;

    const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...clip.textStyle };
    const text = (clip.text ?? clip.name ?? '').trim() || 'Text';
    const hash = `${text}|${style.fontFamily}|${style.fontWeight}|${style.fontSize}|${style.italic}|${style.color}|${style.opacity}|${style.dropShadow}|${style.background}|${style.backgroundColor}|${style.backgroundOpacity}|${style.align}|${style.lineHeight}|${canvasHeight}`;

    const existing = this.textTexCache.get(clip.id);
    if (existing && existing.hash === hash) {
      return { cached: existing, unscaledW: existing.width, unscaledH: existing.height };
    }

    if (!this.textRasterCanvas) this.textRasterCanvas = document.createElement('canvas');
    const ctx = this.textRasterCanvas.getContext('2d');
    if (!ctx) return null;

    const baseFontSizePx = (style.fontSize / 100) * canvasHeight;
    const resolvedFont = resolveCanvasFontFamily(style.fontFamily);
    const fontStyle = style.italic ? 'italic' : 'normal';

    ctx.font = `${fontStyle} ${style.fontWeight} ${baseFontSizePx}px ${resolvedFont}`;
    const lines = text.split('\n');
    let maxW = 0;
    for (const line of lines) maxW = Math.max(maxW, ctx.measureText(line).width);
    const lineH = baseFontSizePx * (style.lineHeight || 1.25);
    const padX = baseFontSizePx * 0.42;
    const padY = baseFontSizePx * 0.24;
    const unscaledW = Math.max(40, Math.ceil(maxW + padX * 2));
    const unscaledH = Math.max(24, Math.ceil(lines.length * lineH + padY * 2));
    const margin = Math.ceil(baseFontSizePx * 0.35);
    const texW = Math.min(3840, unscaledW + margin * 2);
    const texH = Math.min(2160, unscaledH + margin * 2);

    this.textRasterCanvas.width = texW;
    this.textRasterCanvas.height = texH;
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
    const alignX = style.align === 'left' ? margin + padX : style.align === 'right' ? texW - margin - padX : texW / 2;
    lines.forEach((line, i) => ctx.fillText(line, alignX, startY + i * lineH));
    ctx.restore();

    existing?.texture.destroy();
    if (!existing && this.textTexCache.size >= 32) {
      const oldestKey = this.textTexCache.keys().next().value;
      if (oldestKey) {
        this.textTexCache.get(oldestKey)?.texture.destroy();
        this.textTexCache.delete(oldestKey);
      }
    }
    const texture = this.device.createTexture({
      label: `TextTex_${clip.id}`,
      size: [texW, texH],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture({ source: this.textRasterCanvas }, { texture }, [texW, texH]);
    const entry = { texture, width: texW, height: texH, hash };
    this.textTexCache.set(clip.id, entry);
    return { cached: entry, unscaledW: texW, unscaledH: texH };
  }

  measureTextForDisplay(clip: TimelineClip, displayWidth: number, displayHeight: number, currentTime: number) {
    if (!this.measureCanvas) this.measureCanvas = document.createElement('canvas');
    const ctx = this.measureCanvas.getContext('2d');
    if (!ctx) return null;
    const animatedTransform = evaluateClipTransform(clip, currentTime);
    return measureTextClipBox(ctx, { ...clip, transform: animatedTransform }, displayWidth, displayHeight);
  }

  render(
    width: number,
    height: number,
    sequence: Sequence,
    currentTime: number,
    mediaMap: Map<string, MediaItem>,
    options?: {
      isPlaying?: boolean;
      safeGuides?: boolean;
      splitCompare?: boolean;
      splitPosition?: number;
      exactSeek?: boolean;
      skipVideoSync?: boolean;
      isExport?: boolean;
    }
  ): number {
    if (!this.initialized || this.disposed) return 0;
    const t0 = performance.now();
    let safeW = Math.max(2, Math.round(width));
    let safeH = Math.max(2, Math.round(height));
    if (safeW > this.maxTextureDim || safeH > this.maxTextureDim) {
      const scale = this.maxTextureDim / Math.max(safeW, safeH);
      safeW = Math.max(2, Math.floor((safeW * scale) / 2) * 2);
      safeH = Math.max(2, Math.floor((safeH * scale) / 2) * 2);
    }

    if (this.canvas.width !== safeW || this.canvas.height !== safeH) {
      this.canvas.width = safeW;
      this.canvas.height = safeH;
    }

    const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
    const activeEffects = sequence.clips.filter(
      (c) =>
        !c.disabled &&
        c.type === 'effect' &&
        c.effect &&
        visibleTrackIds.has(c.trackId) &&
        currentTime >= c.startTime &&
        currentTime <= c.startTime + c.duration
    );
    const grade = aggregateEffectsAtTime(activeEffects, currentTime);

    if (
      this.backend === 'webgpu' &&
      this.device &&
      this.gpuCtx &&
      this.sampler &&
      this.layer2DPipeline &&
      this.layerExtPipeline &&
      this.postGradePipeline &&
      this.textOverlayPipeline &&
      this.gradeUniformBuf &&
      this.curveLutTexture
    ) {
      this.renderWebGPU(safeW, safeH, sequence, currentTime, mediaMap, grade, options);
    } else if (this.backend === 'webgl2' && this.webgl2) {
      this.webgl2.render(safeW, safeH, sequence, currentTime, mediaMap, grade, options);
    } else {
      if (!this.ctx2d) this.ctx2d = this.canvas.getContext('2d', { alpha: false });
      if (this.ctx2d) {
        const evaluatedSeq: Sequence = {
          ...sequence,
          clips: sequence.clips.map((c) => {
            if (!c.keyframes) return c;
            return {
              ...c,
              transform: evaluateClipTransform(c, currentTime),
              effect: c.effect ? { ...c.effect, intensity: evaluateClipEffectIntensity(c, currentTime) } : undefined,
            };
          }),
        };
        renderCanvas2DFrame(this.ctx2d, safeW, safeH, evaluatedSeq, currentTime, mediaMap, options);
      }
    }

    return performance.now() - t0;
  }

  private renderWebGPU(
    width: number,
    height: number,
    sequence: Sequence,
    currentTime: number,
    mediaMap: Map<string, MediaItem>,
    grade: ReturnType<typeof aggregateEffectsAtTime>,
    options?: {
      isPlaying?: boolean;
      safeGuides?: boolean;
      splitCompare?: boolean;
      splitPosition?: number;
      exactSeek?: boolean;
      skipVideoSync?: boolean;
      isExport?: boolean;
    }
  ) {
    const device = this.device!;
    const gpuCtx = this.gpuCtx!;
    const sampler = this.sampler!;

    this.ensureSceneTexture(width, height);
    if (!this.sceneTexture || !this.curveLutTexture) return;

    // Upload 256x1 RGBA8 Tone Curve LUT only when curve changes
    if (this.lastCurveHash !== grade.curveHash) {
      device.queue.writeTexture(
        { texture: this.curveLutTexture },
        grade.curveLut,
        { bytesPerRow: 256 * 4, rowsPerImage: 1 },
        [256, 1, 1]
      );
      this.lastCurveHash = grade.curveHash;
    }

    // Upload 3D .cube LUT packed strip only when active LUT changes
    if (this.lastLut3dHash !== grade.lut3dHash || this.lut3dTexSize !== grade.lut3dSize) {
      const n = Math.max(2, grade.lut3dSize);
      const texW = n * n;
      const texH = n;
      if (!this.lut3dTexture || this.lut3dTexSize !== n) {
        this.lut3dTexture?.destroy();
        this.lut3dTexture = device.createTexture({
          label: `CubeLut3D_${n}`,
          size: [texW, texH],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        this.lut3dTexSize = n;
        this.postBindGroup = null;
      }
      device.queue.writeTexture(
        { texture: this.lut3dTexture },
        grade.lut3dData,
        { bytesPerRow: texW * 4, rowsPerImage: texH },
        [texW, texH, 1]
      );
      this.lastLut3dHash = grade.lut3dHash;
    }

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

    const encoder = device.createCommandEncoder({ label: 'Frame4K60Encoder' });
    const canvasAspect = width / Math.max(1, height);
    let uniformCursor = 0;

    // PASS 1: Composite Video / Image layers into sceneTexture
    const scenePass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.sceneTexture.createView(),
          clearValue: { r: 0.035, g: 0.035, b: 0.047, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });

    const importedFrameTex = new Map<VideoFrame, GPUExternalTexture>();
    const importedVideoTex = new Map<HTMLVideoElement, GPUExternalTexture>();

    for (const clip of activeVisuals) {
      if (uniformCursor >= this.layerUniformPool.length) break;
      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;
      const loaded = mediaCache.get(media, Boolean(options?.isExport), clip.id);
      if (!loaded) continue;

      const speed = clip.audio?.speed ?? 1;
      const localTime = (currentTime - clip.startTime) * speed;
      const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

      let isExternalVideo = false;
      let externalTex: GPUExternalTexture | null = null;
      let cachedImg: CachedGpuTexture | null = null;
      let srcW = 1920;
      let srcH = 1080;

      if (loaded.kind === 'video' && loaded.videoFrame) {
        const vf = loaded.videoFrame;
        srcW = vf.displayWidth || vf.codedWidth || 1920;
        srcH = vf.displayHeight || vf.codedHeight || 1080;
        const existingExt = importedFrameTex.get(vf);
        if (existingExt) {
          externalTex = existingExt;
          isExternalVideo = true;
        } else {
          try {
            externalTex = device.importExternalTexture({ source: vf });
            importedFrameTex.set(vf, externalTex);
            isExternalVideo = true;
          } catch {
            cachedImg = this.getOrUploadDecodedVideoFrameTexture(
              options?.isExport ? `${clip.id}_vf` : `${media.id}_vf`,
              vf,
              Boolean(options?.isExport)
            );
            if (cachedImg) {
              srcW = cachedImg.width;
              srcH = cachedImg.height;
            }
          }
        }
      } else if (loaded.kind === 'video' && loaded.videoEl) {
        if (!options?.skipVideoSync) {
          mediaCache.syncVideoElement(loaded.videoEl, sourceTime, Boolean(options?.isPlaying), speed, Boolean(options?.exactSeek));
        }
        if (loaded.videoEl.readyState >= 2) {
          const existingExt = importedVideoTex.get(loaded.videoEl);
          if (existingExt) {
            externalTex = existingExt;
            isExternalVideo = true;
            srcW = loaded.videoEl.videoWidth || 1920;
            srcH = loaded.videoEl.videoHeight || 1080;
          } else {
            try {
              externalTex = device.importExternalTexture({ source: loaded.videoEl });
              importedVideoTex.set(loaded.videoEl, externalTex);
              isExternalVideo = true;
              srcW = loaded.videoEl.videoWidth || 1920;
              srcH = loaded.videoEl.videoHeight || 1080;
            } catch {
              // If WebGPU external video sink isn't active yet on paused/offscreen video, copy decoded frame directly
              cachedImg = this.getOrUploadVideoFrameTexture(
                options?.isExport ? clip.id : media.id,
                loaded.videoEl,
                Boolean(options?.isExport)
              );
              if (cachedImg) {
                srcW = cachedImg.width;
                srcH = cachedImg.height;
              }
            }
          }
        }
        if (!externalTex && !cachedImg && loaded.fallbackImageEl && loaded.fallbackImageEl.complete) {
          cachedImg = this.getOrUploadImageTexture(`${media.id}_thumb`, loaded.fallbackImageEl);
          if (cachedImg) {
            srcW = cachedImg.width;
            srcH = cachedImg.height;
          }
        }
      } else if (loaded.imageEl && loaded.ready) {
        cachedImg = this.getOrUploadImageTexture(media.id, loaded.imageEl);
        if (cachedImg) {
          srcW = cachedImg.width;
          srcH = cachedImg.height;
        }
      }

      if (!isExternalVideo && !cachedImg) continue;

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

      const framing = computeClipFraming(srcW, srcH, width, height, tr);
      const userScale = (tr.scale / 100) * transScaleMul;

      const crop = tr.crop || { top: 0, right: 0, bottom: 0, left: 0, radius: 0 };
      const ck = clip.chromaKey;
      const [kr, kg, kb] = parseHexColorRgb(ck?.color || '#00d26a');
      const mk = clip.mask;
      const maskModeNum =
        !mk || mk.mode === 'none'
          ? 0
          : mk.mode === 'ellipse'
          ? 1
          : mk.mode === 'rectangle'
          ? 2
          : mk.mode === 'linear'
          ? 3
          : 4;

      // Upload optional AI Auto Cutout matte & Custom Pen / Polygon matte to GPU
      const whiteMaskView = this.whiteMaskTexture!.createView();
      let aiMaskView = whiteMaskView;
      let aiActive = false;
      const ai = clip.aiCutout;
      if (ai?.enabled) {
        const aiSource =
          loaded.kind === 'video' && loaded.videoFrame
            ? loaded.videoFrame
            : loaded.kind === 'video' && loaded.videoEl && loaded.videoEl.readyState >= 2
            ? loaded.videoEl
            : loaded.imageEl && loaded.ready
            ? loaded.imageEl
            : loaded.fallbackImageEl && loaded.fallbackImageEl.complete
            ? loaded.fallbackImageEl
            : null;
        if (aiSource) {
          const matte = aiSegmentationEngine.getAiMaskCanvas(clip.id, aiSource, sourceTime, {
            isPlaying: options?.isPlaying,
            isExport: options?.isExport,
          });
          if (matte && matte.ready) {
            const uploadedMatte = this.uploadExternalSourceTexture(
              `aimask_${clip.id}`,
              matte.canvas,
              matte.canvas.width,
              matte.canvas.height,
              matte.hash
            );
            if (uploadedMatte) {
              aiMaskView = uploadedMatte.texture.createView();
              aiActive = true;
            }
          }
        }
      }

      let polyMaskView = whiteMaskView;
      let polyActive = false;
      if (mk && mk.mode === 'polygon' && mk.points && mk.points.length >= 3) {
        const poly = aiSegmentationEngine.getPolygonMaskCanvas(clip.id, mk, canvasAspect);
        if (poly) {
          const uploadedPoly = this.uploadExternalSourceTexture(
            `polymask_${clip.id}`,
            poly.canvas,
            poly.canvas.width,
            poly.canvas.height,
            poly.hash
          );
          if (uploadedPoly) {
            polyMaskView = uploadedPoly.texture.createView();
            polyActive = true;
          }
        }
      }

      const aiModeNum = ai?.mode === 'color' ? 1 : ai?.mode === 'blur' ? 2 : 0;
      const aiThresh = clamp((ai?.threshold ?? 50) / 100, 0.08, 0.92);
      const aiFeatherHalf = clamp((ai?.feather ?? 22) / 100, 0.01, 1) * 0.34;
      const aiLow = clamp(aiThresh - aiFeatherHalf, 0.0, 0.98);
      const aiHigh = clamp(Math.max(aiLow + 0.015, aiThresh + aiFeatherHalf), 0.02, 1.0);
      const [bgR, bgG, bgB] = parseHexColorRgb(ai?.bgColor || '#0a0a0a');
      const aiBlurUv = clamp((ai?.blurStrength ?? 55) / 100, 0.05, 1) * 0.026;

      const uBuf = this.layerUniformPool[uniformCursor++];
      const ls = this.layerScratch;
      ls[0] = tr.x * 2 + transOffsetX; ls[1] = -(tr.y * 2); ls[2] = framing.fitScaleX * userScale; ls[3] = framing.fitScaleY * userScale;
      ls[4] = -(tr.rotation * Math.PI) / 180; ls[5] = clamp((tr.opacity ?? 100) / 100, 0, 1) * transAlpha; ls[6] = tr.flipH ? -1 : 1; ls[7] = tr.flipV ? -1 : 1;
      ls[8] = wipeFraction; ls[9] = dipDarkness; ls[10] = transBlur; ls[11] = canvasAspect;
      ls[12] = framing.cropL; ls[13] = framing.cropT; ls[14] = framing.cropR; ls[15] = framing.cropB;
      ls[16] = kr; ls[17] = kg; ls[18] = kb; ls[19] = ck?.enabled ? 1 : 0;
      ls[20] = clamp((ck?.similarity ?? 34) / 100, 0.02, 0.85); ls[21] = clamp((ck?.smoothness ?? 14) / 100, 0.01, 0.5); ls[22] = clamp((ck?.spill ?? 45) / 100, 0, 1); ls[23] = clamp(crop.radius / 100, 0, 0.5);
      ls[24] = mk?.cx ?? 0.5; ls[25] = mk?.cy ?? 0.5; ls[26] = clamp(mk?.rx ?? 0.35, 0.04, 0.98); ls[27] = clamp(mk?.ry ?? 0.35, 0.04, 0.98);
      ls[28] = maskModeNum; ls[29] = ((mk?.rotation ?? 0) * Math.PI) / 180; ls[30] = clamp((mk?.feather ?? 15) / 100, 0, 1); ls[31] = mk?.invert ? 1 : 0;
      ls[32] = aiActive ? 1 : 0; ls[33] = aiModeNum; ls[34] = aiLow; ls[35] = aiHigh;
      ls[36] = bgR; ls[37] = bgG; ls[38] = bgB; ls[39] = aiBlurUv;
      ls[40] = ai?.invert ? 1 : 0; ls[41] = polyActive ? 1 : 0; ls[42] = mk?.invert ? 1 : 0; ls[43] = 0;
      device.queue.writeBuffer(uBuf, 0, ls);

      const blendMode = tr.blendMode || 'normal';
      if (isExternalVideo && externalTex) {
        const pipe = this.getLayerPipeline(blendMode, true);
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uBuf } },
            { binding: 1, resource: sampler },
            { binding: 2, resource: externalTex },
            { binding: 3, resource: aiMaskView },
            { binding: 4, resource: polyMaskView },
          ],
        });
        scenePass.setPipeline(pipe);
        scenePass.setBindGroup(0, bg);
        scenePass.draw(6);
      } else if (cachedImg) {
        const pipe = this.getLayerPipeline(blendMode, false);
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uBuf } },
            { binding: 1, resource: sampler },
            { binding: 2, resource: cachedImg.texture.createView() },
            { binding: 3, resource: aiMaskView },
            { binding: 4, resource: polyMaskView },
          ],
        });
        scenePass.setPipeline(pipe);
        scenePass.setBindGroup(0, bg);
        scenePass.draw(6);
      }
    }

    scenePass.end();

    // PASS 2 & 3: Pro Color Grade Shader + 256-entry Curve LUT + 3D LUT + 8-Band HSL (Zero Per-Frame Heap Alloc!)
    const hslMode = grade.hslSoloBand >= 0 ? grade.hslSoloBand + 2 : grade.hslActive ? 1 : 0;
    const gs = this.gradeScratch;
    gs[0] = grade.brightness; gs[1] = grade.contrast; gs[2] = grade.saturation; gs[3] = grade.vibrance;
    gs[4] = grade.exposure; gs[5] = grade.temperature; gs[6] = grade.tint; gs[7] = grade.highlights;
    gs[8] = grade.shadows; gs[9] = grade.sharpen; gs[10] = grade.chromatic; gs[11] = grade.blur;
    gs[12] = grade.vignette; gs[13] = grade.grain; gs[14] = grade.vhs; gs[15] = grade.glow;
    gs[16] = grade.lift[0]; gs[17] = grade.lift[1]; gs[18] = grade.lift[2]; gs[19] = currentTime;
    gs[20] = grade.gamma[0]; gs[21] = grade.gamma[1]; gs[22] = grade.gamma[2]; gs[23] = options?.safeGuides ? 1 : 0;
    gs[24] = grade.gain[0]; gs[25] = grade.gain[1]; gs[26] = grade.gain[2]; gs[27] = 1 / Math.max(1, width);
    gs[28] = 1 / Math.max(1, height); gs[29] = width; gs[30] = height; gs[31] = options?.splitCompare ? (options.splitPosition ?? 0.5) : 0.0;
    gs[32] = grade.curveStrength; gs[33] = grade.lut3dStrength; gs[34] = grade.lut3dSize; gs[35] = hslMode;
    gs[36] = grade.pixelate; gs[37] = grade.posterize; gs[38] = grade.glitch; gs[39] = grade.fisheye;
    gs[40] = grade.halftone; gs[41] = grade.specialMode; gs[42] = grade.specialStrength; gs[43] = grade.letterbox;
    gs.set(grade.hslBands, 44);
    device.queue.writeBuffer(this.gradeUniformBuf!, 0, gs);

    let swapView: GPUTextureView;
    try {
      swapView = gpuCtx.getCurrentTexture().createView();
    } catch {
      try {
        gpuCtx.configure({
          device,
          format: this.swapFormat,
          alphaMode: 'opaque',
        });
        swapView = gpuCtx.getCurrentTexture().createView();
      } catch {
        this.onDeviceLostCb?.();
        return;
      }
    }
    const finalPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: swapView,
          clearValue: { r: 0.035, g: 0.035, b: 0.047, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });

    if (!this.postBindGroup) {
      this.postBindGroup = device.createBindGroup({
        layout: this.postGradePipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.gradeUniformBuf! } },
          { binding: 1, resource: sampler },
          { binding: 2, resource: this.sceneTexture.createView() },
          { binding: 3, resource: this.curveLutTexture.createView() },
          { binding: 4, resource: this.lut3dTexture!.createView() },
        ],
      });
    }
    finalPass.setPipeline(this.postGradePipeline!);
    finalPass.setBindGroup(0, this.postBindGroup);
    finalPass.draw(6);

    for (const clip of activeTexts) {
      if (uniformCursor >= this.layerUniformPool.length) break;
      const uploaded = this.getOrUploadTextTexture(clip, width, height);
      if (!uploaded) continue;

      const tr = evaluateClipTransform(clip, currentTime);
      const scaleFactor = clamp(tr.scale, 10, 400) / 100;
      const scaleX = (uploaded.unscaledW * scaleFactor) / width;
      const scaleY = (uploaded.unscaledH * scaleFactor) / height;

      const uBuf = this.layerUniformPool[uniformCursor++];
      const ts = this.layerScratch;
      ts.fill(0);
      ts[0] = tr.x * 2; ts[1] = -(tr.y * 2); ts[2] = scaleX; ts[3] = scaleY;
      ts[4] = -(tr.rotation * Math.PI) / 180; ts[5] = clamp((tr.opacity ?? 100) / 100, 0, 1); ts[6] = 1; ts[7] = 1;
      ts[8] = 1.05; ts[11] = canvasAspect;
      ts[24] = 0.5; ts[25] = 0.5; ts[26] = 0.35; ts[27] = 0.35;
      device.queue.writeBuffer(uBuf, 0, ts);

      const textWhiteMaskView = this.whiteMaskTexture!.createView();
      const bg = device.createBindGroup({
        layout: this.textOverlayPipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uBuf } },
          { binding: 1, resource: sampler },
          { binding: 2, resource: uploaded.cached.texture.createView() },
          { binding: 3, resource: textWhiteMaskView },
          { binding: 4, resource: textWhiteMaskView },
        ],
      });
      finalPass.setPipeline(this.textOverlayPipeline!);
      finalPass.setBindGroup(0, bg);
      finalPass.draw(6);
    }

    finalPass.end();
    device.queue.submit([encoder.finish()]);
  }

  dispose() {
    this.disposed = true;
    this.webgl2?.dispose();
    this.webgl2 = null;
    this.sceneTexture?.destroy();
    this.whiteMaskTexture?.destroy();
    this.curveLutTexture?.destroy();
    this.lut3dTexture?.destroy();
    this.imageTexCache.forEach((v) => v.texture.destroy());
    this.imageTexCache.clear();
    this.textTexCache.forEach((v) => v.texture.destroy());
    this.textTexCache.clear();
    this.gradeUniformBuf?.destroy();
    this.layerUniformPool.forEach((b) => b.destroy());
    this.layerUniformPool = [];
    this.device?.destroy();
    this.device = null;
  }
}

// Graded Scope Pixel Buffer Sampler with Ungraded Base-Frame Cache (0.01ms slider drags!)
let scopeCanvas: HTMLCanvasElement | null = null;
let scopeBaseKey = '';
let scopeBasePixels: Uint8ClampedArray | null = null;
let scopeOutImage: ImageData | null = null;

export function sampleGradedScopePixels(
  sequence: Sequence,
  currentTime: number,
  mediaMap: Map<string, MediaItem>
): ImageData | null {
  if (typeof document === 'undefined') return null;

  if (!scopeCanvas) {
    scopeCanvas = document.createElement('canvas');
    scopeCanvas.width = 96;
    scopeCanvas.height = 54;
  }
  const ctx = scopeCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
  const activeEffects = sequence.clips.filter(
    (c) =>
      !c.disabled &&
      c.type === 'effect' &&
      c.effect &&
      visibleTrackIds.has(c.trackId) &&
      currentTime >= c.startTime &&
      currentTime <= c.startTime + c.duration
  );
  const grade = aggregateEffectsAtTime(activeEffects, currentTime);

  // Cache ungraded 96x54 video frame so dragging Exposure/Wheels/Curves/HSL/3D LUT NEVER redraws video!
  const videoClips = sequence.clips.filter((c) => c.type === 'video' && !c.disabled && visibleTrackIds.has(c.trackId));
  let vKey = `${sequence.id}|${Math.round(currentTime * 15)}`;
  for (let i = 0; i < videoClips.length; i++) {
    const c = videoClips[i];
    if (currentTime >= c.startTime && currentTime <= c.startTime + c.duration) {
      vKey += `|${c.id}:${c.trimStart}:${c.transform?.x ?? 0}:${c.transform?.y ?? 0}:${c.transform?.scale ?? 100}:${c.transform?.opacity ?? 100}:${c.transform?.aspectRatio ?? 'original'}:${c.transform?.fitMode ?? 'cover'}`;
    }
  }

  if (!scopeBasePixels || scopeBaseKey !== vKey) {
    const ungradedSeq: Sequence = {
      ...sequence,
      clips: videoClips,
    };
    renderCanvas2DFrame(ctx, 96, 54, ungradedSeq, currentTime, mediaMap);
    const fresh = ctx.getImageData(0, 0, 96, 54);
    if (!scopeBasePixels) scopeBasePixels = new Uint8ClampedArray(fresh.data.length);
    scopeBasePixels.set(fresh.data);
    scopeBaseKey = vKey;
    if (!scopeOutImage) scopeOutImage = fresh;
  }

  if (!scopeOutImage) {
    scopeOutImage = ctx.createImageData(96, 54);
  }
  scopeOutImage.data.set(scopeBasePixels);
  applyGradeToPixelBuffer(scopeOutImage.data, grade);
  return scopeOutImage;
}

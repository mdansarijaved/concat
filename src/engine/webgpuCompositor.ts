import {
  EffectProps,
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

// ============================================================================
// WGSL SHADER 1: Multi-Layer Affine Transform & GPU Transition Shader
// Supports both standard GPUTexture (images, 4K stills, captions) and
// zero-copy GPUExternalTexture (hardware-decoded 4K60 HTMLVideoElement!)
// ============================================================================
const LAYER_SHADER_HEADER = /* wgsl */ `
struct LayerUniforms {
  // x: centerOffsetX (ndc), y: centerOffsetY (ndc), z: scaleX, w: scaleY
  transform0: vec4<f32>,
  // x: rotationRad, y: opacity, z: flipH (-1/1), w: flipV (-1/1)
  transform1: vec4<f32>,
  // x: wipeFraction, y: dipDarkness, z: blurAmount, w: canvasAspect
  transition: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: LayerUniforms;
@group(0) @binding(1) var texSampler: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) screenUv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
  );

  let local = quad[vid];
  let aspect = u.transition.w;

  // Apply flip + layer size in aspect-corrected space
  var p = vec2<f32>(
    local.x * u.transform0.z * u.transform1.z,
    local.y * u.transform0.w * u.transform1.w
  );

  // Aspect-correct rotation (so rotated boxes/videos never skew!)
  p.x *= aspect;
  let c = cos(u.transform1.x);
  let s = sin(u.transform1.x);
  let rot = vec2<f32>(p.x * c - p.y * s, p.x * s + p.y * c);
  p = vec2<f32>(rot.x / aspect, rot.y);

  // Translate in NDC
  p += vec2<f32>(u.transform0.x, u.transform0.y);

  var out: VSOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = uvs[vid];
  out.screenUv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}
`;

const LAYER_2D_WGSL =
  LAYER_SHADER_HEADER +
  /* wgsl */ `
@group(0) @binding(2) var layerTex: texture_2d<f32>;

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  if (in.screenUv.x > u.transition.x) {
    discard;
  }

  let blurAmt = u.transition.z;
  var col = textureSample(layerTex, texSampler, in.uv);

  if (blurAmt > 0.0005) {
    var acc = col * 0.24;
    let o = blurAmt;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>( o,  0.0)) * 0.12;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>(-o,  0.0)) * 0.12;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>(0.0,  o)) * 0.12;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>(0.0, -o)) * 0.12;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>( o,  o)) * 0.07;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>(-o,  o)) * 0.07;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>( o, -o)) * 0.07;
    acc += textureSample(layerTex, texSampler, in.uv + vec2<f32>(-o, -o)) * 0.07;
    col = acc;
  }

  let dip = clamp(u.transition.y, 0.0, 1.0);
  let rgb = col.rgb * (1.0 - dip);
  let alpha = col.a * u.transform1.y;
  return vec4<f32>(rgb, alpha);
}
`;

const LAYER_EXTERNAL_WGSL =
  LAYER_SHADER_HEADER +
  /* wgsl */ `
@group(0) @binding(2) var layerTex: texture_external;

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  if (in.screenUv.x > u.transition.x) {
    discard;
  }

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

  let dip = clamp(u.transition.y, 0.0, 1.0);
  let rgb = col.rgb * (1.0 - dip);
  let alpha = col.a * u.transform1.y;
  return vec4<f32>(rgb, alpha);
}
`;

// ============================================================================
// WGSL SHADER 2: 4K60 Pro Color Grading, 3-Way Wheels, Sharpen, Bloom, VHS, Grain
// ============================================================================
const POST_GRADE_WGSL = /* wgsl */ `
struct GradeUniforms {
  // x: brightness, y: contrast, z: saturation, w: vibrance
  p0: vec4<f32>,
  // x: exposure, y: temperature, z: tint, w: highlights
  p1: vec4<f32>,
  // x: shadows, y: sharpen, z: chromatic, w: blurPx
  p2: vec4<f32>,
  // x: vignette, y: grain, z: vhs, w: glow
  p3: vec4<f32>,
  // lift RGB + timeSec
  liftTime: vec4<f32>,
  // gamma RGB + safeGuidesFlag
  gammaGuide: vec4<f32>,
  // gain RGB + invWidth
  gainInvW: vec4<f32>,
  // x: invHeight, y: width, z: height, w: pad
  texelInfo: vec4<f32>,
};

@group(0) @binding(0) var<uniform> g: GradeUniforms;
@group(0) @binding(1) var sceneSampler: sampler;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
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

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  var uv = in.uv;
  let texel = vec2<f32>(g.gainInvW.w, g.texelInfo.x);
  let timeSec = g.liftTime.w;

  // VHS subtle horizontal tracking wobble
  if (g.p3.z > 0.01) {
    let wobble = sin(uv.y * 42.0 + timeSec * 11.0) * 0.0016 * g.p3.z;
    uv.x = clamp(uv.x + wobble, 0.0, 1.0);
  }

  // Chromatic aberration + VHS chroma split
  let ca = (g.p2.z * 0.006) + (g.p3.z * 0.0035);
  var rgb: vec3<f32>;
  if (ca > 0.0002) {
    let dir = (uv - vec2<f32>(0.5, 0.5)) * ca;
    let r = textureSample(sceneTex, sceneSampler, clamp(uv + dir, vec2<f32>(0.0), vec2<f32>(1.0))).r;
    let gr = textureSample(sceneTex, sceneSampler, uv).g;
    let b = textureSample(sceneTex, sceneSampler, clamp(uv - dir, vec2<f32>(0.0), vec2<f32>(1.0))).b;
    rgb = vec3<f32>(r, gr, b);
  } else {
    rgb = textureSample(sceneTex, sceneSampler, uv).rgb;
  }

  // GPU Blur pass (if blurPx > 0)
  if (g.p2.w > 0.08) {
    let stepUv = texel * g.p2.w * 1.4;
    var acc = rgb * 0.24;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>( stepUv.x, 0.0)).rgb * 0.12;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(-stepUv.x, 0.0)).rgb * 0.12;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(0.0,  stepUv.y)).rgb * 0.12;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(0.0, -stepUv.y)).rgb * 0.12;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>( stepUv.x,  stepUv.y)).rgb * 0.07;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(-stepUv.x,  stepUv.y)).rgb * 0.07;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>( stepUv.x, -stepUv.y)).rgb * 0.07;
    acc += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(-stepUv.x, -stepUv.y)).rgb * 0.07;
    rgb = acc;
  }

  // GPU 3x3 Unsharp Mask Sharpen
  if (g.p2.y > 0.01) {
    let s1 = textureSample(sceneTex, sceneSampler, uv + vec2<f32>(texel.x, 0.0)).rgb;
    let s2 = textureSample(sceneTex, sceneSampler, uv - vec2<f32>(texel.x, 0.0)).rgb;
    let s3 = textureSample(sceneTex, sceneSampler, uv + vec2<f32>(0.0, texel.y)).rgb;
    let s4 = textureSample(sceneTex, sceneSampler, uv - vec2<f32>(0.0, texel.y)).rgb;
    let avg = (s1 + s2 + s3 + s4) * 0.25;
    rgb = rgb + (rgb - avg) * (g.p2.y * 1.6);
  }

  // Soft Glow / Highlight Bloom
  if (g.p3.w > 0.01) {
    let bStep = texel * 6.5;
    var bloom = textureSample(sceneTex, sceneSampler, uv + vec2<f32>( bStep.x,  bStep.y)).rgb;
    bloom += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(-bStep.x,  bStep.y)).rgb;
    bloom += textureSample(sceneTex, sceneSampler, uv + vec2<f32>( bStep.x, -bStep.y)).rgb;
    bloom += textureSample(sceneTex, sceneSampler, uv + vec2<f32>(-bStep.x, -bStep.y)).rgb;
    bloom *= 0.25;
    let hiMask = smoothstep(0.45, 1.0, dot(bloom, vec3<f32>(0.2126, 0.7152, 0.0722)));
    rgb = 1.0 - (1.0 - rgb) * (1.0 - bloom * hiMask * g.p3.w * 0.52);
  }

  // Exposure & Brightness
  rgb = rgb * pow(2.0, g.p1.x * 1.25);
  rgb = rgb + vec3<f32>(g.p0.x * 0.45);

  // 3-Way Color Wheels: Lift (shadows), Gamma (midtones), Gain (highlights)
  let lift = g.liftTime.xyz;
  let gamma = g.gammaGuide.xyz;
  let gain = g.gainInvW.xyz;
  rgb = rgb * (vec3<f32>(1.0) + gain);
  rgb = rgb + lift * (vec3<f32>(1.0) - clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)));
  let safeRgb = max(rgb, vec3<f32>(0.0001));
  let gammaExp = clamp(vec3<f32>(1.0) - gamma * 0.85, vec3<f32>(0.35), vec3<f32>(2.4));
  rgb = pow(safeRgb, gammaExp);

  // Highlights & Shadows recovery
  let luma0 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  let shadowMask = 1.0 - smoothstep(0.0, 0.55, luma0);
  let highMask = smoothstep(0.45, 1.0, luma0);
  rgb += vec3<f32>(g.p2.x * 0.35 * shadowMask);
  rgb += vec3<f32>(g.p1.w * 0.35 * highMask);

  // Contrast around perceptual 0.5 pivot
  let contrastMul = 1.0 + g.p0.y * 0.95;
  rgb = (rgb - vec3<f32>(0.5)) * contrastMul + vec3<f32>(0.5);

  // Temperature (warm/cool) & Tint (green/magenta)
  let temp = g.p1.y * 0.24;
  let tint = g.p1.z * 0.2;
  rgb.r += temp + tint * 0.5;
  rgb.g -= tint * 0.75;
  rgb.b -= temp - tint * 0.5;

  // Saturation + Skin-Safe Vibrance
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

  // VHS scanlines & rolling tracking band
  if (g.p3.z > 0.01) {
    let scan = sin(in.pos.y * 1.65) * 0.5 + 0.5;
    rgb *= 1.0 - (0.16 * g.p3.z * scan);
    let trackY = fract(timeSec * 0.18);
    let trackBar = exp(-abs(uv.y - trackY) * 45.0) * 0.1 * g.p3.z;
    rgb += vec3<f32>(trackBar);
  }

  // Procedural GPU Film Grain
  if (g.p3.y > 0.01) {
    let n = (hash12(floor(in.pos.xy), fract(timeSec * 60.0)) - 0.5) * 0.18 * g.p3.y;
    rgb += vec3<f32>(n);
  }

  // Smooth Radial Vignette
  if (g.p3.x > 0.01) {
    let d = distance(uv, vec2<f32>(0.5, 0.5));
    let vig = smoothstep(0.32, 0.88, d) * g.p3.x * 0.82;
    rgb *= (1.0 - vig);
  }

  // Optional Title Safe Guides rendered cleanly in GPU shader
  if (g.gammaGuide.w > 0.5) {
    let px = in.pos.x;
    let py = in.pos.y;
    let w = g.texelInfo.y;
    let h = g.texelInfo.z;
    let onOuter =
      (abs(uv.x - 0.05) < texel.x * 1.3 || abs(uv.x - 0.95) < texel.x * 1.3) && (uv.y >= 0.05 && uv.y <= 0.95) ||
      (abs(uv.y - 0.05) < texel.y * 1.3 || abs(uv.y - 0.95) < texel.y * 1.3) && (uv.x >= 0.05 && uv.x <= 0.95);
    let onInner =
      (abs(uv.x - 0.10) < texel.x * 1.1 || abs(uv.x - 0.90) < texel.x * 1.1) && (uv.y >= 0.10 && uv.y <= 0.90) ||
      (abs(uv.y - 0.10) < texel.y * 1.1 || abs(uv.y - 0.90) < texel.y * 1.1) && (uv.x >= 0.10 && uv.x <= 0.90);
    let onCross =
      (abs(px - w * 0.5) < 1.0 && abs(py - h * 0.5) < 16.0) ||
      (abs(py - h * 0.5) < 1.0 && abs(px - w * 0.5) < 16.0);
    if (onOuter) {
      rgb = mix(rgb, vec3<f32>(0.545, 0.486, 0.965), 0.55);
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

export interface ScopeHistogramData {
  luma: number[]; // 32 bins (0..1)
  red: number[]; // 32 bins
  green: number[]; // 32 bins
  blue: number[]; // 32 bins
}

interface AggregatedGrade {
  brightness: number;
  contrast: number;
  saturation: number;
  vibrance: number;
  exposure: number;
  temperature: number;
  tint: number;
  highlights: number;
  shadows: number;
  sharpen: number;
  chromatic: number;
  blur: number;
  vignette: number;
  grain: number;
  vhs: number;
  glow: number;
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
}

function aggregateEffectsAtTime(
  clips: TimelineClip[],
  currentTime: number
): AggregatedGrade {
  const out: AggregatedGrade = {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    vibrance: 0,
    exposure: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    sharpen: 0,
    chromatic: 0,
    blur: 0,
    vignette: 0,
    grain: 0,
    vhs: 0,
    glow: 0,
    lift: [0, 0, 0],
    gamma: [0, 0, 0],
    gain: [0, 0, 0],
  };

  for (const clip of clips) {
    if (!clip.effect) continue;
    const fx: EffectProps = clip.effect;
    const k = clamp(evaluateClipEffectIntensity(clip, currentTime), 0, 100) / 100;
    out.brightness += (fx.brightness / 100) * k;
    out.contrast += (fx.contrast / 100) * k;
    out.saturation += (fx.saturation / 100) * k;
    out.vibrance += ((fx.vibrance ?? 0) / 100) * k;
    out.exposure += (fx.exposure / 100) * k;
    out.temperature += (fx.temperature / 100) * k;
    out.tint += ((fx.tint ?? 0) / 100) * k;
    out.highlights += ((fx.highlights ?? 0) / 100) * k;
    out.shadows += ((fx.shadows ?? 0) / 100) * k;
    out.sharpen = Math.max(out.sharpen, ((fx.sharpen ?? 0) / 100) * k);
    out.chromatic = Math.max(out.chromatic, ((fx.chromatic ?? 0) / 100) * k);
    out.blur += fx.blur * k;
    out.vignette = Math.max(out.vignette, (fx.vignette / 100) * k);
    out.grain = Math.max(out.grain, (fx.grain / 100) * k);
    if (fx.preset === 'vhs') out.vhs = Math.max(out.vhs, k);
    if (fx.preset === 'glow') out.glow = Math.max(out.glow, k);
    if (fx.lift) {
      out.lift[0] += fx.lift[0] * k;
      out.lift[1] += fx.lift[1] * k;
      out.lift[2] += fx.lift[2] * k;
    }
    if (fx.gamma) {
      out.gamma[0] += fx.gamma[0] * k;
      out.gamma[1] += fx.gamma[1] * k;
      out.gamma[2] += fx.gamma[2] * k;
    }
    if (fx.gain) {
      out.gain[0] += fx.gain[0] * k;
      out.gain[1] += fx.gain[1] * k;
      out.gain[2] += fx.gain[2] * k;
    }
  }

  return out;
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

  // WebGPU resources
  private device: GPUDevice | null = null;
  private gpuCtx: GPUCanvasContext | null = null;
  private format: GPUTextureFormat = 'bgra8unorm';
  private sampler: GPUSampler | null = null;
  private layer2DPipeline: GPURenderPipeline | null = null;
  private layerExtPipeline: GPURenderPipeline | null = null;
  private postGradePipeline: GPURenderPipeline | null = null;
  private gradeUniformBuf: GPUBuffer | null = null;
  private layerUniformPool: GPUBuffer[] = [];
  private sceneTexture: GPUTexture | null = null;
  private sceneWidth = 0;
  private sceneHeight = 0;

  // GPU Texture caches
  private imageTexCache = new Map<string, CachedGpuTexture>();
  private textTexCache = new Map<string, CachedGpuTexture>();
  private textRasterCanvas: HTMLCanvasElement | null = null;
  private measureCanvas: HTMLCanvasElement | null = null;

  // Fallback Canvas 2D context
  private ctx2d: CanvasRenderingContext2D | null = null;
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

  async init(preferWebGPU = true): Promise<{ backend: RenderBackend; adapterName: string }> {
    if (preferWebGPU && typeof navigator !== 'undefined' && navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter({
          powerPreference: 'high-performance',
        });
        if (adapter) {
          const device = await adapter.requestDevice({ label: 'Concat4K60Device' });
          const gpuCtx = this.canvas.getContext('webgpu') as unknown as GPUCanvasContext | null;
          if (gpuCtx && !this.disposed) {
            const format = navigator.gpu.getPreferredCanvasFormat();
            gpuCtx.configure({
              device,
              format,
              alphaMode: 'premultiplied',
            });

            this.device = device;
            this.gpuCtx = gpuCtx;
            this.format = format;
            this.backend = 'webgpu';

            const info = adapter.info;
            this.adapterName =
              info?.description ||
              [info?.vendor, info?.architecture].filter(Boolean).join(' ') ||
              'WebGPU Hardware GPU';

            this.setupWebGPUPipelines(device, format);

            device.lost.then(() => {
              if (!this.disposed) {
                this.backend = 'canvas2d';
                this.adapterName = 'Canvas 2D (Recovered)';
              }
            });

            return { backend: this.backend, adapterName: this.adapterName };
          }
        }
      } catch {
        // Fall back seamlessly to Canvas 2D
      }
    }

    this.backend = 'canvas2d';
    this.adapterName = 'Canvas 2D Hardware-Composited';
    this.ctx2d = this.canvas.getContext('2d', { alpha: false });
    return { backend: this.backend, adapterName: this.adapterName };
  }

  private setupWebGPUPipelines(device: GPUDevice, swapFormat: GPUTextureFormat) {
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const layer2DModule = device.createShaderModule({
      label: 'Layer2DShader',
      code: LAYER_2D_WGSL,
    });
    const layerExtModule = device.createShaderModule({
      label: 'LayerExternalVideoShader',
      code: LAYER_EXTERNAL_WGSL,
    });
    const postModule = device.createShaderModule({
      label: 'PostGrade4KShader',
      code: POST_GRADE_WGSL,
    });

    const alphaBlend = {
      color: {
        srcFactor: 'src-alpha',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      },
      alpha: {
        srcFactor: 'one',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      },
    };

    // Renders layers into intermediate rgba8unorm scene buffer
    this.layer2DPipeline = device.createRenderPipeline({
      label: 'Layer2DPipeline',
      layout: 'auto',
      vertex: { module: layer2DModule, entryPoint: 'vs_main' },
      fragment: {
        module: layer2DModule,
        entryPoint: 'fs_main',
        targets: [{ format: 'rgba8unorm', blend: alphaBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    this.layerExtPipeline = device.createRenderPipeline({
      label: 'LayerExternalVideoPipeline',
      layout: 'auto',
      vertex: { module: layerExtModule, entryPoint: 'vs_main' },
      fragment: {
        module: layerExtModule,
        entryPoint: 'fs_main',
        targets: [{ format: 'rgba8unorm', blend: alphaBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Post-processing color grade pass into swapchain format
    this.postGradePipeline = device.createRenderPipeline({
      label: 'PostGradePipeline',
      layout: 'auto',
      vertex: { module: postModule, entryPoint: 'vs_main' },
      fragment: {
        module: postModule,
        entryPoint: 'fs_main',
        targets: [{ format: swapFormat }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Dedicated text overlay pipeline directly onto swapchain (stays crisp after grading!)
    this.textOverlayPipeline = device.createRenderPipeline({
      label: 'TextOverlayPipeline',
      layout: 'auto',
      vertex: { module: layer2DModule, entryPoint: 'vs_main' },
      fragment: {
        module: layer2DModule,
        entryPoint: 'fs_main',
        targets: [{ format: swapFormat, blend: alphaBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Pre-allocate uniform buffers (zero allocations during 60fps render loop!)
    this.gradeUniformBuf = device.createBuffer({
      label: 'GradeUniforms',
      size: 128, // 8 * vec4<f32> = 32 floats = 128 bytes
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.layerUniformPool = [];
    for (let i = 0; i < 16; i++) {
      this.layerUniformPool.push(
        device.createBuffer({
          label: `LayerUniform_${i}`,
          size: 48, // 3 * vec4<f32> = 12 floats = 48 bytes
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
      );
    }
  }

  private textOverlayPipeline: GPURenderPipeline | null = null;

  private ensureSceneTexture(width: number, height: number) {
    if (!this.device) return;
    if (this.sceneTexture && this.sceneWidth === width && this.sceneHeight === height) {
      return;
    }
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
  }

  private getOrUploadImageTexture(
    mediaId: string,
    img: HTMLImageElement
  ): CachedGpuTexture | null {
    if (!this.device || !img.complete || img.naturalWidth === 0) return null;
    const hash = `${img.src}_${img.naturalWidth}x${img.naturalHeight}`;
    const existing = this.imageTexCache.get(mediaId);
    if (existing && existing.hash === hash) return existing;

    existing?.texture.destroy();
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const texture = this.device.createTexture({
      label: `ImageTex_${mediaId}`,
      size: [w, h],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture(
      { source: img },
      { texture },
      [w, h]
    );
    const entry = { texture, width: w, height: h, hash };
    this.imageTexCache.set(mediaId, entry);
    return entry;
  }

  private getOrUploadTextTexture(
    clip: TimelineClip,
    canvasWidth: number,
    canvasHeight: number
  ): { cached: CachedGpuTexture; unscaledW: number; unscaledH: number } | null {
    if (!this.device) return null;
    if (!this.textRasterCanvas) {
      this.textRasterCanvas = document.createElement('canvas');
    }
    const ctx = this.textRasterCanvas.getContext('2d');
    if (!ctx) return null;

    const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...clip.textStyle };
    const text = (clip.text ?? clip.name ?? '').trim() || 'Text';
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

    // Oversample slightly for crisp rotated captions at 4K
    const margin = Math.ceil(baseFontSizePx * 0.35);
    const texW = Math.min(3840, unscaledW + margin * 2);
    const texH = Math.min(2160, unscaledH + margin * 2);

    const hash = [
      text,
      style.fontFamily,
      style.fontWeight,
      style.fontSize,
      style.italic,
      style.color,
      style.opacity,
      style.dropShadow,
      style.background,
      style.backgroundColor,
      style.backgroundOpacity,
      style.align,
      style.lineHeight,
      texW,
      texH,
    ].join('|');

    const existing = this.textTexCache.get(clip.id);
    if (existing && existing.hash === hash) {
      return { cached: existing, unscaledW: texW, unscaledH: texH };
    }

    this.textRasterCanvas.width = texW;
    this.textRasterCanvas.height = texH;
    ctx.clearRect(0, 0, texW, texH);

    const alpha = clamp((style.opacity ?? 100) / 100, 0, 1);

    if (style.background) {
      ctx.save();
      ctx.globalAlpha = alpha * clamp((style.backgroundOpacity ?? 88) / 100, 0, 1);
      ctx.fillStyle = style.backgroundColor || '#000000';
      drawRoundedRectPath(
        ctx,
        margin,
        margin,
        unscaledW,
        unscaledH,
        Math.max(4, baseFontSizePx * 0.14)
      );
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

    lines.forEach((line, i) => {
      ctx.fillText(line, alignX, startY + i * lineH);
    });
    ctx.restore();

    existing?.texture.destroy();
    const texture = this.device.createTexture({
      label: `TextTex_${clip.id}`,
      size: [texW, texH],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture(
      { source: this.textRasterCanvas },
      { texture },
      [texW, texH]
    );
    const entry = { texture, width: texW, height: texH, hash };
    this.textTexCache.set(clip.id, entry);
    return { cached: entry, unscaledW: texW, unscaledH: texH };
  }

  measureTextForDisplay(
    clip: TimelineClip,
    displayWidth: number,
    displayHeight: number,
    currentTime: number
  ) {
    if (!this.measureCanvas) {
      this.measureCanvas = document.createElement('canvas');
    }
    const ctx = this.measureCanvas.getContext('2d');
    if (!ctx) return null;
    const animatedTransform = evaluateClipTransform(clip, currentTime);
    return measureTextClipBox(
      ctx,
      { ...clip, transform: animatedTransform },
      displayWidth,
      displayHeight
    );
  }

  render(
    width: number,
    height: number,
    sequence: Sequence,
    currentTime: number,
    mediaMap: Map<string, MediaItem>,
    options?: { isPlaying?: boolean; safeGuides?: boolean }
  ): number {
    const t0 = performance.now();

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    if (
      this.backend === 'webgpu' &&
      this.device &&
      this.gpuCtx &&
      this.sampler &&
      this.layer2DPipeline &&
      this.layerExtPipeline &&
      this.postGradePipeline &&
      this.textOverlayPipeline &&
      this.gradeUniformBuf
    ) {
      this.renderWebGPU(width, height, sequence, currentTime, mediaMap, options);
    } else {
      if (!this.ctx2d) {
        this.ctx2d = this.canvas.getContext('2d', { alpha: false });
      }
      if (this.ctx2d) {
        // Apply keyframed transforms cleanly before Canvas2D fallback render
        const evaluatedSeq: Sequence = {
          ...sequence,
          clips: sequence.clips.map((c) => {
            if (!c.keyframes) return c;
            return {
              ...c,
              transform: evaluateClipTransform(c, currentTime),
              effect: c.effect
                ? { ...c.effect, intensity: evaluateClipEffectIntensity(c, currentTime) }
                : undefined,
            };
          }),
        };
        renderCanvas2DFrame(this.ctx2d, width, height, evaluatedSeq, currentTime, mediaMap, options);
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
    options?: { isPlaying?: boolean; safeGuides?: boolean }
  ) {
    const device = this.device!;
    const gpuCtx = this.gpuCtx!;
    const sampler = this.sampler!;

    this.ensureSceneTexture(width, height);
    if (!this.sceneTexture) return;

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

    const activeEffects = activeClips.filter((c) => c.type === 'effect' && c.effect);
    const grade = aggregateEffectsAtTime(activeEffects, currentTime);

    const activeVisuals = activeClips
      .filter((c) => c.type === 'video' && c.mediaId)
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    const activeTexts = activeClips
      .filter((c) => c.type === 'text')
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    const encoder = device.createCommandEncoder({ label: 'Frame4K60Encoder' });
    const canvasAspect = width / Math.max(1, height);
    let uniformCursor = 0;

    // ------------------------------------------------------------------
    // PASS 1: Composite all Video/Image layers into `sceneTexture`
    // ------------------------------------------------------------------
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

    for (const clip of activeVisuals) {
      if (uniformCursor >= this.layerUniformPool.length) break;
      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;
      const loaded = mediaCache.get(media);
      if (!loaded || !loaded.ready) continue;

      const speed = clip.audio?.speed ?? 1;
      const localTime = (currentTime - clip.startTime) * speed;
      const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

      let isExternalVideo = false;
      let externalTex: GPUExternalTexture | null = null;
      let cachedImg: CachedGpuTexture | null = null;
      let srcW = 1920;
      let srcH = 1080;

      if (loaded.kind === 'video' && loaded.videoEl && loaded.videoEl.readyState >= 2) {
        const v = loaded.videoEl;
        if (Math.abs(v.currentTime - sourceTime) > (options?.isPlaying ? 0.22 : 0.033)) {
          try {
            v.currentTime = sourceTime;
          } catch {
            // ignore seek contention
          }
        }
        try {
          externalTex = device.importExternalTexture({ source: v });
          isExternalVideo = true;
          srcW = v.videoWidth || 1920;
          srcH = v.videoHeight || 1080;
        } catch {
          continue;
        }
      } else if (loaded.imageEl) {
        cachedImg = this.getOrUploadImageTexture(media.id, loaded.imageEl);
        if (!cachedImg) continue;
        srcW = cachedImg.width;
        srcH = cachedImg.height;
      } else {
        continue;
      }

      const tr = evaluateClipTransform(clip, currentTime);

      // Transitions math
      let transAlpha = 1;
      let transOffsetX = 0; // normalized -1..1
      let transScaleMul = 1;
      let transBlur = 0;
      let wipeFraction = 1.01;
      let dipDarkness = 0;

      if (clip.transitionIn && clip.transitionIn.type !== 'none' && localTime < clip.transitionIn.duration) {
        const p = clamp(localTime / Math.max(0.05, clip.transitionIn.duration), 0, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        switch (clip.transitionIn.type) {
          case 'cross-dissolve':
            transAlpha *= ease;
            break;
          case 'dip-black':
            dipDarkness = Math.max(dipDarkness, 1 - ease);
            break;
          case 'slide-left':
            transOffsetX += (1 - ease) * 1.25;
            break;
          case 'zoom-in':
            transScaleMul *= 0.84 + 0.16 * ease;
            transAlpha *= ease;
            break;
          case 'wipe-right':
            wipeFraction = ease;
            break;
          case 'blur-fade':
            transBlur += (1 - ease) * 0.014;
            transAlpha *= ease;
            break;
        }
      }

      const timeLeft = clip.duration - (currentTime - clip.startTime);
      if (clip.transitionOut && clip.transitionOut.type !== 'none' && timeLeft < clip.transitionOut.duration) {
        const p = clamp(timeLeft / Math.max(0.05, clip.transitionOut.duration), 0, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        switch (clip.transitionOut.type) {
          case 'cross-dissolve':
            transAlpha *= ease;
            break;
          case 'dip-black':
            dipDarkness = Math.max(dipDarkness, 1 - ease);
            break;
          case 'slide-left':
            transOffsetX -= (1 - ease) * 1.25;
            break;
          case 'zoom-in':
            transScaleMul *= 1 + (1 - ease) * 0.14;
            transAlpha *= ease;
            break;
          case 'wipe-right':
            wipeFraction = Math.min(wipeFraction, ease);
            break;
          case 'blur-fade':
            transBlur += (1 - ease) * 0.014;
            transAlpha *= ease;
            break;
        }
      }

      // Subtle smooth 60fps demo motion
      let motionScale = 1;
      let motionShiftX = 0;
      let motionShiftY = 0;
      if (media.isDemoStillVideo) {
        const t = sourceTime;
        switch (media.demoMotion) {
          case 'talking':
            motionScale = 1.02 + Math.sin(t * 0.55) * 0.012;
            motionShiftX = Math.sin(t * 0.42) * 0.008;
            motionShiftY = Math.cos(t * 0.68) * 0.006;
            break;
          case 'pan-right':
            motionScale = 1.09;
            motionShiftX = ((t / Math.max(1, media.duration)) - 0.5) * -0.14;
            break;
          case 'zoom-in':
            motionScale = 1.0 + Math.min(0.14, t * 0.009);
            break;
          case 'drift':
            motionScale = 1.07;
            motionShiftX = Math.sin(t * 0.35) * 0.05;
            motionShiftY = Math.cos(t * 0.25) * 0.028;
            break;
          case 'shimmer':
            motionScale = 1.03 + Math.sin(t * 0.4) * 0.018;
            motionShiftY = Math.sin(t * 0.5) * 0.016;
            break;
        }
      }

      // Cover-fit scale in NDC space
      const srcAspect = srcW / Math.max(1, srcH);
      let fitScaleX = 1;
      let fitScaleY = 1;
      if (srcAspect > canvasAspect) {
        fitScaleX = srcAspect / canvasAspect;
      } else {
        fitScaleY = canvasAspect / srcAspect;
      }

      const userScale = (tr.scale / 100) * transScaleMul * motionScale;
      const ndcX = tr.x * 2 + transOffsetX + motionShiftX;
      const ndcY = -(tr.y * 2) - motionShiftY;

      const uBuf = this.layerUniformPool[uniformCursor++];
      const data = new Float32Array([
        ndcX,
        ndcY,
        fitScaleX * userScale,
        fitScaleY * userScale,
        -(tr.rotation * Math.PI) / 180,
        clamp((tr.opacity ?? 100) / 100, 0, 1) * transAlpha,
        tr.flipH ? -1 : 1,
        tr.flipV ? -1 : 1,
        wipeFraction,
        dipDarkness,
        transBlur,
        canvasAspect,
      ]);
      device.queue.writeBuffer(uBuf, 0, data);

      if (isExternalVideo && externalTex) {
        const bg = device.createBindGroup({
          layout: this.layerExtPipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uBuf } },
            { binding: 1, resource: sampler },
            { binding: 2, resource: externalTex },
          ],
        });
        scenePass.setPipeline(this.layerExtPipeline!);
        scenePass.setBindGroup(0, bg);
        scenePass.draw(6);
      } else if (cachedImg) {
        const bg = device.createBindGroup({
          layout: this.layer2DPipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uBuf } },
            { binding: 1, resource: sampler },
            { binding: 2, resource: cachedImg.texture.createView() },
          ],
        });
        scenePass.setPipeline(this.layer2DPipeline!);
        scenePass.setBindGroup(0, bg);
        scenePass.draw(6);
      }
    }

    scenePass.end();

    // ------------------------------------------------------------------
    // PASS 2 & 3: Pro Color Grade Shader + Crisp Text Overlays -> Swapchain
    // ------------------------------------------------------------------
    const gradeData = new Float32Array([
      grade.brightness,
      grade.contrast,
      grade.saturation,
      grade.vibrance,
      grade.exposure,
      grade.temperature,
      grade.tint,
      grade.highlights,
      grade.shadows,
      grade.sharpen,
      grade.chromatic,
      grade.blur,
      grade.vignette,
      grade.grain,
      grade.vhs,
      grade.glow,
      grade.lift[0],
      grade.lift[1],
      grade.lift[2],
      currentTime,
      grade.gamma[0],
      grade.gamma[1],
      grade.gamma[2],
      options?.safeGuides ? 1 : 0,
      grade.gain[0],
      grade.gain[1],
      grade.gain[2],
      1 / Math.max(1, width),
      1 / Math.max(1, height),
      width,
      height,
      0,
    ]);
    device.queue.writeBuffer(this.gradeUniformBuf!, 0, gradeData);

    const swapView = gpuCtx.getCurrentTexture().createView();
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

    const postBg = device.createBindGroup({
      layout: this.postGradePipeline!.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.gradeUniformBuf! } },
        { binding: 1, resource: sampler },
        { binding: 2, resource: this.sceneTexture.createView() },
      ],
    });
    finalPass.setPipeline(this.postGradePipeline!);
    finalPass.setBindGroup(0, postBg);
    finalPass.draw(6);

    // Draw crisp GPU-cached text layers on top of graded scene
    for (const clip of activeTexts) {
      if (uniformCursor >= this.layerUniformPool.length) break;
      const uploaded = this.getOrUploadTextTexture(clip, width, height);
      if (!uploaded) continue;

      const tr = evaluateClipTransform(clip, currentTime);
      const scaleFactor = clamp(tr.scale, 10, 400) / 100;
      const scaleX = (uploaded.unscaledW * scaleFactor) / width;
      const scaleY = (uploaded.unscaledH * scaleFactor) / height;
      const ndcX = tr.x * 2;
      const ndcY = -(tr.y * 2);

      const uBuf = this.layerUniformPool[uniformCursor++];
      const data = new Float32Array([
        ndcX,
        ndcY,
        scaleX,
        scaleY,
        -(tr.rotation * Math.PI) / 180,
        clamp((tr.opacity ?? 100) / 100, 0, 1),
        1,
        1,
        1.05,
        0,
        0,
        canvasAspect,
      ]);
      device.queue.writeBuffer(uBuf, 0, data);

      const bg = device.createBindGroup({
        layout: this.textOverlayPipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uBuf } },
          { binding: 1, resource: sampler },
          { binding: 2, resource: uploaded.cached.texture.createView() },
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
    this.sceneTexture?.destroy();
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

// Lightweight live RGB + Luma Scope Sampler (runs offscreen at 96x54 in <0.4ms)
let scopeCanvas: HTMLCanvasElement | null = null;

export function sampleLiveHistogram(
  sequence: Sequence,
  currentTime: number,
  mediaMap: Map<string, MediaItem>
): ScopeHistogramData {
  const bins = 32;
  const luma = new Array<number>(bins).fill(0);
  const red = new Array<number>(bins).fill(0);
  const green = new Array<number>(bins).fill(0);
  const blue = new Array<number>(bins).fill(0);

  if (typeof document === 'undefined') {
    return { luma, red, green, blue };
  }

  if (!scopeCanvas) {
    scopeCanvas = document.createElement('canvas');
    scopeCanvas.width = 96;
    scopeCanvas.height = 54;
  }
  const ctx = scopeCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { luma, red, green, blue };

  renderCanvas2DFrame(ctx, 96, 54, sequence, currentTime, mediaMap);
  const imgData = ctx.getImageData(0, 0, 96, 54).data;

  let maxVal = 1;
  for (let i = 0; i < imgData.length; i += 4) {
    const r = imgData[i];
    const g = imgData[i + 1];
    const b = imgData[i + 2];
    const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const rb = Math.min(bins - 1, r >> 3);
    const gb = Math.min(bins - 1, g >> 3);
    const bb = Math.min(bins - 1, b >> 3);
    const yb = Math.min(bins - 1, y >> 3);
    red[rb]++;
    green[gb]++;
    blue[bb]++;
    luma[yb]++;
    if (luma[yb] > maxVal) maxVal = luma[yb];
    if (red[rb] > maxVal) maxVal = red[rb];
    if (green[gb] > maxVal) maxVal = green[gb];
    if (blue[bb] > maxVal) maxVal = blue[bb];
  }

  for (let i = 0; i < bins; i++) {
    luma[i] = Math.min(1, luma[i] / maxVal);
    red[i] = Math.min(1, red[i] / maxVal);
    green[i] = Math.min(1, green[i] / maxVal);
    blue[i] = Math.min(1, blue[i] / maxVal);
  }

  return { luma, red, green, blue };
}

import { EffectProps, SpecialFxMode, TimelineClip } from '../types/editor';
import { clamp } from '../utils/timecode';
import { evaluateClipEffectIntensity } from './keyframes';
import { buildCombinedCurveLutRGBA, isIdentityCurves, ToneCurves } from './toneCurve';
import {
  CubeLutData,
  IDENTITY_3D_LUT,
  resolveCubeLut,
  samplePackedLut3D,
  serializeCubeLut,
} from './cubeLut';
import {
  applyHslSecondaryRgb,
  HSL_BANDS,
  isIdentityHslMixer,
} from './hslSecondary';

export const SPECIAL_FX_MODE_INDEX: Record<SpecialFxMode, number> = {
  none: 0,
  thermal: 1,
  nightvision: 2,
  mirror: 3,
  kaleidoscope: 4,
  'neon-edge': 5,
  infrared: 6,
  'radial-zoom': 7,
  'tilt-shift': 8,
  crt: 9,
  xray: 10,
  solarize: 11,
  anamorphic: 12,
};

export interface AggregatedGrade {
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
  pixelate: number; // 0..1
  posterize: number; // 0..1
  glitch: number; // 0..1
  fisheye: number; // -1..1
  halftone: number; // 0..1
  letterbox: number; // 0..1
  specialMode: number; // 0..12
  specialStrength: number; // 0..1
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  curveLut: Uint8Array; // 256*4 RGBA8
  curveStrength: number; // 0..1
  curveHash: string;
  lut3dData: Uint8Array; // (size*size) * size * 4 RGBA8
  lut3dSize: number; // 2..33
  lut3dStrength: number; // 0..1
  lut3dHash: string;
  hslBands: Float32Array; // 8 * vec4(hueNorm, satNorm, lumNorm, 0)
  hslActive: boolean;
  hslSoloBand: number; // -1 = off, 0..7 = Highlight Matte
}

const IDENTITY_LUT = buildCombinedCurveLutRGBA();
const EMPTY_HSL_BANDS = new Float32Array(32);
const curveLutCache = new WeakMap<ToneCurves, { lut: Uint8Array; hash: string }>();
let curveHashSeq = 0;

export function aggregateEffectsAtTime(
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
    pixelate: 0,
    posterize: 0,
    glitch: 0,
    fisheye: 0,
    halftone: 0,
    letterbox: 0,
    specialMode: 0,
    specialStrength: 0,
    lift: [0, 0, 0],
    gamma: [0, 0, 0],
    gain: [0, 0, 0],
    curveLut: IDENTITY_LUT,
    curveStrength: 0,
    curveHash: 'id',
    lut3dData: IDENTITY_3D_LUT.rgbaData,
    lut3dSize: IDENTITY_3D_LUT.size,
    lut3dStrength: 0,
    lut3dHash: IDENTITY_3D_LUT.hash,
    hslBands: EMPTY_HSL_BANDS,
    hslActive: false,
    hslSoloBand: -1,
  };

  let hslAllocated = false;

  let activeCurves: ToneCurves | undefined;
  let activeCurveIntensity = 0;
  let activeLut3d: CubeLutData | null = null;
  let activeLut3dStrength = 0;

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

    const vhsVal = fx.vhs !== undefined ? fx.vhs / 100 : fx.preset === 'vhs' ? 1 : 0;
    const glowVal = fx.glow !== undefined ? fx.glow / 100 : fx.preset === 'glow' ? 1 : 0;
    out.vhs = Math.max(out.vhs, vhsVal * k);
    out.glow = Math.max(out.glow, glowVal * k);

    out.pixelate = Math.max(out.pixelate, ((fx.pixelate ?? 0) / 100) * k);
    out.posterize = Math.max(out.posterize, ((fx.posterize ?? 0) / 100) * k);
    out.glitch = Math.max(out.glitch, ((fx.glitch ?? 0) / 100) * k);
    out.fisheye += ((fx.fisheye ?? 0) / 100) * k;
    out.halftone = Math.max(out.halftone, ((fx.halftone ?? 0) / 100) * k);
    out.letterbox = Math.max(out.letterbox, ((fx.letterbox ?? 0) / 100) * k);

    if (fx.specialMode && fx.specialMode !== 'none') {
      const idx = SPECIAL_FX_MODE_INDEX[fx.specialMode] ?? 0;
      const str = ((fx.specialStrength ?? 100) / 100) * k;
      if (idx > 0 && str > 0.005) {
        out.specialMode = idx;
        out.specialStrength = clamp(str, 0, 1);
      }
    }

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
    if (fx.curves && !isIdentityCurves(fx.curves)) {
      activeCurves = fx.curves;
      activeCurveIntensity = k;
    }
    if (fx.lut3d && fx.lut3d.id && fx.lut3d.id !== 'none' && (fx.lut3d.strength ?? 100) > 0) {
      const resolved = resolveCubeLut(fx.lut3d.id, fx.lut3d.customCube, fx.lut3d.name);
      if (resolved) {
        activeLut3d = resolved;
        activeLut3dStrength = clamp((fx.lut3d.strength / 100) * k, 0, 1);
      }
    }
    if (fx.hsl && !isIdentityHslMixer(fx.hsl)) {
      if (!hslAllocated) {
        out.hslBands = new Float32Array(32);
        hslAllocated = true;
      }
      for (const band of HSL_BANDS) {
        const adj = fx.hsl[band.id];
        if (!adj) continue;
        const base = band.index * 4;
        out.hslBands[base] += clamp(adj.hue / 100, -1, 1) * k;
        out.hslBands[base + 1] += clamp(adj.sat / 100, -1, 1) * k;
        out.hslBands[base + 2] += clamp(adj.lum / 100, -1, 1) * k;
      }
      out.hslActive = true;
    }
    if (typeof fx.hslSoloBand === 'number' && fx.hslSoloBand >= 0 && fx.hslSoloBand < 8) {
      out.hslSoloBand = fx.hslSoloBand;
      out.hslActive = true;
    }
  }

  out.fisheye = clamp(out.fisheye, -1, 1);

  if (activeCurves && activeCurveIntensity > 0.005) {
    let cached = curveLutCache.get(activeCurves);
    if (!cached) {
      cached = {
        lut: buildCombinedCurveLutRGBA(activeCurves),
        hash: `c_${++curveHashSeq}`,
      };
      curveLutCache.set(activeCurves, cached);
    }
    out.curveLut = cached.lut;
    out.curveStrength = activeCurveIntensity;
    out.curveHash = cached.hash;
  }

  if (activeLut3d && activeLut3dStrength > 0.005) {
    out.lut3dData = activeLut3d.rgbaData;
    out.lut3dSize = activeLut3d.size;
    out.lut3dStrength = activeLut3dStrength;
    out.lut3dHash = activeLut3d.hash;
  }

  return out;
}

function thermalPalette(t: number): [number, number, number] {
  const x = clamp(t, 0, 1);
  if (x < 0.25) {
    const k = x / 0.25;
    return [0.06 + k * 0.26, 0.02 + k * 0.04, 0.22 + k * 0.45];
  }
  if (x < 0.52) {
    const k = (x - 0.25) / 0.27;
    return [0.32 + k * 0.56, 0.06 + k * 0.08, 0.67 - k * 0.42];
  }
  if (x < 0.78) {
    const k = (x - 0.52) / 0.26;
    return [0.88 + k * 0.12, 0.14 + k * 0.64, 0.25 - k * 0.22];
  }
  const k = (x - 0.78) / 0.22;
  return [1.0, 0.78 + k * 0.22, 0.03 + k * 0.94];
}

// CPU-side exact parity color grade + optical FX (powers Scopes & Live Look Thumbnails!)
export function applyGradeToPixelBuffer(
  data: Uint8ClampedArray,
  g: AggregatedGrade,
  width?: number,
  height?: number
) {
  const hasSpatial = Boolean(width && height && width > 1 && height > 1);
  const w = width || 0;
  const h = height || 0;

  // Step 1: Spatial UV warping & optical sampling when width/height are supplied
  let src = data;
  const needsWarp =
    hasSpatial &&
    (Math.abs(g.fisheye) > 0.01 ||
      g.pixelate > 0.01 ||
      g.glitch > 0.01 ||
      g.chromatic > 0.01 ||
      g.vhs > 0.01 ||
      g.specialMode === 3 ||
      g.specialMode === 4 ||
      g.specialMode === 5 ||
      g.specialMode === 7 ||
      g.specialMode === 8 ||
      g.specialMode === 9 ||
      g.specialMode === 12);

  if (needsWarp) {
    src = new Uint8ClampedArray(data);
    const sampleRGB = (u: number, v: number): [number, number, number] => {
      const px = clamp(Math.round(clamp(u, 0, 1) * (w - 1)), 0, w - 1);
      const py = clamp(Math.round(clamp(v, 0, 1) * (h - 1)), 0, h - 1);
      const idx = (py * w + px) * 4;
      return [src[idx], src[idx + 1], src[idx + 2]];
    };

    const mode = g.specialMode;
    const ms = g.specialStrength;

    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      // Glitch band horizontal offset
      let glitchShift = 0;
      if (g.glitch > 0.01) {
        const band = Math.floor(ny * 22);
        const rnd = Math.sin(band * 127.1 + 3.1) * 43758.5453;
        const frac = rnd - Math.floor(rnd);
        if (frac > 0.68) {
          glitchShift = ((frac - 0.84) * 0.24) * g.glitch;
        }
      }

      for (let x = 0; x < w; x++) {
        let u = x / (w - 1);
        let v = ny;

        // Mirror Split (3) or Kaleidoscope (4)
        if (mode === 3 && ms > 0.01) {
          if (u > 0.5) u = 1 - u;
        } else if (mode === 4 && ms > 0.01) {
          u = Math.abs(u - 0.5) * 2;
          v = Math.abs(v - 0.5) * 2;
          if (u > 0.5) u = 1 - u;
          if (v > 0.5) v = 1 - v;
          u = clamp(u * 1.85, 0, 1);
          v = clamp(v * 1.85, 0, 1);
        }

        // Fisheye / Barrel / CRT Curvature (9)
        const warpAmount = g.fisheye + (mode === 9 ? 0.32 * ms : 0);
        if (Math.abs(warpAmount) > 0.01) {
          const dx = u - 0.5;
          const dy = v - 0.5;
          const r2 = dx * dx + dy * dy;
          const k = 1 + warpAmount * 1.35 * r2;
          u = 0.5 + dx * k;
          v = 0.5 + dy * k;
        }

        // Pixelate / Mosaic
        if (g.pixelate > 0.01) {
          const cells = Math.max(10, Math.round(72 - g.pixelate * 56));
          const cellsY = Math.max(6, Math.round(cells * (h / w)));
          u = (Math.floor(u * cells) + 0.5) / cells;
          v = (Math.floor(v * cellsY) + 0.5) / cellsY;
        }

        // Glitch + VHS wobble
        u = clamp(u + glitchShift, 0, 1);
        if (g.vhs > 0.01) {
          u = clamp(u + Math.sin(v * 38) * 0.004 * g.vhs, 0, 1);
        }

        const outIdx = (y * w + x) * 4;

        // Out-of-bounds CRT black border
        if (mode === 9 && (u < 0.01 || u > 0.99 || v < 0.01 || v > 0.99)) {
          data[outIdx] = 6;
          data[outIdx + 1] = 6;
          data[outIdx + 2] = 6;
          continue;
        }

        // Radial Zoom Blur (7)
        if (mode === 7 && ms > 0.01) {
          let rr = 0;
          let gg = 0;
          let bb = 0;
          const dirU = (u - 0.5) * 0.09 * ms;
          const dirV = (v - 0.5) * 0.09 * ms;
          for (let s = 0; s < 5; s++) {
            const f = s / 4;
            const [sr, sg, sb] = sampleRGB(u - dirU * f, v - dirV * f);
            rr += sr;
            gg += sg;
            bb += sb;
          }
          data[outIdx] = rr / 5;
          data[outIdx + 1] = gg / 5;
          data[outIdx + 2] = bb / 5;
          continue;
        }

        // Tilt-Shift Miniature vertical blur (8)
        if (mode === 8 && ms > 0.01) {
          const focusDist = Math.abs(v - 0.52);
          if (focusDist > 0.16) {
            const rad = clamp((focusDist - 0.16) * 0.06 * ms, 0, 0.04);
            const [r0, g0, b0] = sampleRGB(u, v);
            const [r1, g1, b1] = sampleRGB(u + rad, v);
            const [r2, g2, b2] = sampleRGB(u - rad, v);
            const [r3, g3, b3] = sampleRGB(u, v + rad);
            const [r4, g4, b4] = sampleRGB(u, v - rad);
            data[outIdx] = (r0 + r1 + r2 + r3 + r4) / 5;
            data[outIdx + 1] = (g0 + g1 + g2 + g3 + g4) / 5;
            data[outIdx + 2] = (b0 + b1 + b2 + b3 + b4) / 5;
            continue;
          }
        }

        // Neon Edge Outline Sobel (5)
        if (mode === 5 && ms > 0.01) {
          const du = 1 / w;
          const dv = 1 / h;
          const lum = (cu: number, cv: number) => {
            const [sr, sg, sb] = sampleRGB(cu, cv);
            return (0.2126 * sr + 0.7152 * sg + 0.0722 * sb) / 255;
          };
          const gx = lum(u + du, v) - lum(u - du, v);
          const gy = lum(u, v + dv) - lum(u, v - dv);
          const edge = clamp(Math.hypot(gx, gy) * 6.5, 0, 1);
          const [br, bg, bb] = sampleRGB(u, v);
          const er = edge * (0.2 + 0.8 * u) * 255;
          const eg = edge * (0.85 - 0.45 * u) * 255;
          const eb = edge * 255;
          data[outIdx] = clamp(br * (1 - 0.78 * ms) + er * ms, 0, 255);
          data[outIdx + 1] = clamp(bg * (1 - 0.78 * ms) + eg * ms, 0, 255);
          data[outIdx + 2] = clamp(bb * (1 - 0.78 * ms) + eb * ms, 0, 255);
          continue;
        }

        // Chromatic / Glitch RGB split
        const ca = g.chromatic * 0.012 + g.vhs * 0.006 + g.glitch * 0.016;
        if (ca > 0.0005) {
          const du = (u - 0.5) * ca + g.glitch * 0.01;
          const [r] = sampleRGB(u + du, v);
          const [, gr] = sampleRGB(u, v);
          const [, , b] = sampleRGB(u - du, v);
          data[outIdx] = r;
          data[outIdx + 1] = gr;
          data[outIdx + 2] = b;
        } else {
          const [r, gr, b] = sampleRGB(u, v);
          data[outIdx] = r;
          data[outIdx + 1] = gr;
          data[outIdx + 2] = b;
        }

        // Anamorphic Horizontal Flare Streak (12)
        if (mode === 12 && ms > 0.01) {
          let streak = 0;
          for (let s = -3; s <= 3; s++) {
            const [sr, sg, sb] = sampleRGB(u + s * 0.025, v);
            const lum = (0.2126 * sr + 0.7152 * sg + 0.0722 * sb) / 255;
            if (lum > 0.62) streak += (lum - 0.62) * 0.45;
          }
          if (streak > 0) {
            data[outIdx] = clamp(data[outIdx] + streak * 70 * ms, 0, 255);
            data[outIdx + 1] = clamp(data[outIdx + 1] + streak * 175 * ms, 0, 255);
            data[outIdx + 2] = clamp(data[outIdx + 2] + streak * 255 * ms, 0, 255);
          }
        }
      }
    }
  }

  // Step 2: Per-pixel Pro Color Grading + Tonal Creative FX (branch-hoisted fast path!)
  const expMul = Math.pow(2, g.exposure * 1.25);
  const brightAdd = g.brightness * 0.45;
  const contrastMul = 1 + g.contrast * 0.95;
  const temp = g.temperature * 0.24;
  const tint = g.tint * 0.2;
  const satMul = Math.max(0, 1 + g.saturation);
  const gammaR = clamp(1 - g.gamma[0] * 0.85, 0.35, 2.4);
  const gammaG = clamp(1 - g.gamma[1] * 0.85, 0.35, 2.4);
  const gammaB = clamp(1 - g.gamma[2] * 0.85, 0.35, 2.4);
  const hasCurve = g.curveStrength > 0.005;
  const lut = g.curveLut;
  const cs = g.curveStrength;
  const mode = g.specialMode;
  const ms = g.specialStrength;

  const hasExpOrBright = Math.abs(g.exposure) > 0.002 || Math.abs(brightAdd) > 0.001;
  const hasGainOrLift =
    Math.abs(g.gain[0]) > 0.002 || Math.abs(g.gain[1]) > 0.002 || Math.abs(g.gain[2]) > 0.002 ||
    Math.abs(g.lift[0]) > 0.002 || Math.abs(g.lift[1]) > 0.002 || Math.abs(g.lift[2]) > 0.002;
  const hasGamma =
    Math.abs(gammaR - 1) > 0.003 || Math.abs(gammaG - 1) > 0.003 || Math.abs(gammaB - 1) > 0.003;
  const hasToneShadowHigh = Math.abs(g.shadows) > 0.002 || Math.abs(g.highlights) > 0.002;
  const hasContrast = Math.abs(g.contrast) > 0.002;
  const hasTempTint = Math.abs(temp) > 0.001 || Math.abs(tint) > 0.001;
  const hasSat = Math.abs(g.saturation) > 0.002;
  const hasVibrance = Math.abs(g.vibrance) > 0.005;
  const hasLut3d = g.lut3dStrength > 0.005 && g.lut3dSize >= 2;
  const hasSpecialTonal = (mode === 1 || mode === 2 || mode === 6 || mode === 10 || mode === 11) && ms > 0.01;
  const hasPosterize = g.posterize > 0.01;
  const hasGlow = g.glow > 0.01;
  const hasHalftone = g.halftone > 0.01;
  const hasScanlines = g.vhs > 0.01 || mode === 2 || mode === 9;
  const hasVignette = g.vignette > 0.01;
  const hasLetterbox = g.letterbox > 0.01;
  const hasSpatialOverlay = hasSpatial && (hasHalftone || hasScanlines || hasVignette || hasLetterbox);

  if (
    !hasExpOrBright && !hasGainOrLift && !hasGamma && !hasToneShadowHigh &&
    !hasContrast && !hasTempTint && !hasSat && !hasVibrance && !g.hslActive &&
    !hasCurve && !hasLut3d && !hasSpecialTonal && !hasPosterize && !hasGlow && !hasSpatialOverlay
  ) {
    return;
  }

  const posterLevels = hasPosterize ? Math.max(2, Math.round(14 - g.posterize * 10.5)) : 1;
  const scanAmt = hasScanlines ? Math.max(g.vhs * 0.22, mode === 2 ? 0.18 * ms : 0, mode === 9 ? 0.24 * ms : 0) : 0;
  const letterBarH = hasLetterbox ? 0.125 * g.letterbox : 0;
  const invW1 = w > 1 ? 1 / (w - 1) : 0;
  const invH1 = h > 1 ? 1 / (h - 1) : 0;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i] / 255;
    let gr = data[i + 1] / 255;
    let b = data[i + 2] / 255;

    if (hasExpOrBright) {
      r = r * expMul + brightAdd;
      gr = gr * expMul + brightAdd;
      b = b * expMul + brightAdd;
    }

    if (hasGainOrLift) {
      r = r * (1 + g.gain[0]) + g.lift[0] * (1 - clamp(r, 0, 1));
      gr = gr * (1 + g.gain[1]) + g.lift[1] * (1 - clamp(gr, 0, 1));
      b = b * (1 + g.gain[2]) + g.lift[2] * (1 - clamp(b, 0, 1));
    }

    if (hasGamma) {
      r = Math.pow(Math.max(0.0001, r), gammaR);
      gr = Math.pow(Math.max(0.0001, gr), gammaG);
      b = Math.pow(Math.max(0.0001, b), gammaB);
    }

    if (hasToneShadowHigh) {
      const l0 = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      const sMask = 1 - clamp(l0 / 0.55, 0, 1);
      const hMask = clamp((l0 - 0.45) / 0.55, 0, 1);
      const toneAdj = g.shadows * 0.35 * sMask + g.highlights * 0.35 * hMask;
      r += toneAdj;
      gr += toneAdj;
      b += toneAdj;
    }

    if (hasContrast) {
      r = (r - 0.5) * contrastMul + 0.5;
      gr = (gr - 0.5) * contrastMul + 0.5;
      b = (b - 0.5) * contrastMul + 0.5;
    }

    if (hasTempTint) {
      r += temp + tint * 0.5;
      gr -= tint * 0.75;
      b -= temp - tint * 0.5;
    }

    if (hasSat) {
      const l1 = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      r = l1 + (r - l1) * satMul;
      gr = l1 + (gr - l1) * satMul;
      b = l1 + (b - l1) * satMul;
    }

    if (hasVibrance) {
      const mx = Math.max(r, gr, b);
      const mn = Math.min(r, gr, b);
      const boost = 1 + g.vibrance * (1 - clamp((mx - mn) * 1.4, 0, 1)) * 0.75;
      const l2 = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      r = l2 + (r - l2) * boost;
      gr = l2 + (gr - l2) * boost;
      b = l2 + (b - l2) * boost;
    }

    if (g.hslActive) {
      const [hr, hg, hb] = applyHslSecondaryRgb(r, gr, b, g.hslBands, g.hslSoloBand);
      r = hr;
      gr = hg;
      b = hb;
    }

    if (hasCurve) {
      const ri = clamp(Math.round(r * 255), 0, 255);
      const gi = clamp(Math.round(gr * 255), 0, 255);
      const bi = clamp(Math.round(b * 255), 0, 255);
      const cr = lut[ri * 4] / 255;
      const cg = lut[gi * 4 + 1] / 255;
      const cb = lut[bi * 4 + 2] / 255;
      r = r + (cr - r) * cs;
      gr = gr + (cg - gr) * cs;
      b = b + (cb - b) * cs;
    }

    if (hasLut3d) {
      const [lr, lg, lb] = samplePackedLut3D(g.lut3dData, g.lut3dSize, r, gr, b);
      r = r + (lr - r) * g.lut3dStrength;
      gr = gr + (lg - gr) * g.lut3dStrength;
      b = b + (lb - b) * g.lut3dStrength;
    }

    if (hasSpecialTonal) {
      if (mode === 1) {
        const lum = clamp(0.2126 * r + 0.7152 * gr + 0.0722 * b, 0, 1);
        const [tr, tg, tb] = thermalPalette(lum);
        r = r + (tr - r) * ms;
        gr = gr + (tg - gr) * ms;
        b = b + (tb - b) * ms;
      } else if (mode === 2) {
        const lum = clamp((0.2126 * r + 0.7152 * gr + 0.0722 * b) * 1.28, 0, 1);
        const nr = lum * 0.14;
        const ng = Math.pow(lum, 0.8) * 1.05;
        const nb = lum * 0.24;
        r = r + (nr - r) * ms;
        gr = gr + (ng - gr) * ms;
        b = b + (nb - b) * ms;
      } else if (mode === 6) {
        const irR = clamp(gr * 1.25 + r * 0.15, 0, 1);
        const irG = clamp(b * 0.85 + r * 0.22, 0, 1);
        const irB = clamp(b * 0.72 + gr * 0.15, 0, 1);
        r = r + (irR - r) * ms;
        gr = gr + (irG - gr) * ms;
        b = b + (irB - b) * ms;
      } else if (mode === 10) {
        const lum = clamp(1 - (0.2126 * r + 0.7152 * gr + 0.0722 * b), 0, 1);
        const xr = Math.pow(lum, 1.25) * 0.52;
        const xg = Math.pow(lum, 0.95) * 0.92;
        const xb = Math.pow(lum, 0.82) * 1.08;
        r = r + (xr - r) * ms;
        gr = gr + (xg - gr) * ms;
        b = b + (xb - b) * ms;
      } else if (mode === 11) {
        const sr = r > 0.5 ? (1 - r) * 2 : r * 2;
        const sg = gr > 0.5 ? (1 - gr) * 2 : gr * 2;
        const sb = b > 0.5 ? (1 - b) * 2 : b * 2;
        r = r + (sr - r) * ms;
        gr = gr + (sg - gr) * ms;
        b = b + (sb - b) * ms;
      }
    }

    if (hasPosterize) {
      r = Math.round(clamp(r, 0, 1) * posterLevels) / posterLevels;
      gr = Math.round(clamp(gr, 0, 1) * posterLevels) / posterLevels;
      b = Math.round(clamp(b, 0, 1) * posterLevels) / posterLevels;
    }

    if (hasGlow) {
      const lum = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      const hi = clamp((lum - 0.45) / 0.55, 0, 1) * g.glow * 0.42;
      r = 1 - (1 - clamp(r, 0, 1)) * (1 - hi);
      gr = 1 - (1 - clamp(gr, 0, 1)) * (1 - hi);
      b = 1 - (1 - clamp(b, 0, 1)) * (1 - hi);
    }

    if (hasSpatialOverlay) {
      const pIdx = i >> 2;
      const px = pIdx % w;
      const py = (pIdx - px) / w;

      if (hasHalftone) {
        const lum = clamp(0.2126 * r + 0.7152 * gr + 0.0722 * b, 0, 1);
        const dot = (Math.sin(px * 1.45) * Math.sin(py * 1.45)) * 0.5 + 0.5;
        const ink = lum > dot * 0.92 ? 1.05 : 0.16;
        const mixK = g.halftone * 0.82;
        r = r * (1 - mixK) + r * ink * mixK;
        gr = gr * (1 - mixK) + gr * ink * mixK;
        b = b * (1 - mixK) + b * ink * mixK;
      }

      if (hasScanlines && (py & 1) === 0) {
        const dim = 1 - scanAmt;
        r *= dim;
        gr *= dim;
        b *= dim;
      }

      if (hasVignette) {
        const u = px * invW1;
        const v = py * invH1;
        const d = Math.hypot(u - 0.5, v - 0.5);
        const vig = clamp((d - 0.3) / 0.55, 0, 1) * g.vignette * 0.82;
        r *= 1 - vig;
        gr *= 1 - vig;
        b *= 1 - vig;
      }

      if (hasLetterbox) {
        const v = py * invH1;
        if (v < letterBarH || v > 1 - letterBarH) {
          r = 0.02;
          gr = 0.02;
          b = 0.02;
        }
      }
    }

    data[i] = clamp(Math.round(r * 255), 0, 255);
    data[i + 1] = clamp(Math.round(gr * 255), 0, 255);
    data[i + 2] = clamp(Math.round(b * 255), 0, 255);
  }
}

/**
 * DaVinci Resolve-style "Generate 3D LUT": bakes the current color grade (wheels, curves,
 * exposure, contrast, temp/tint, saturation, vibrance, active 3D LUT) into a portable 33^3 .cube file.
 */
export function exportGradeAsCubeLut(
  clip: TimelineClip,
  currentTime: number,
  size = 33
): string {
  const grade = aggregateEffectsAtTime([clip], currentTime);
  const pixel = new Uint8ClampedArray(4);
  return serializeCubeLut(clip.name || clip.effect?.label || 'Concat Grade', size, (r, g, b) => {
    pixel[0] = Math.round(r * 255);
    pixel[1] = Math.round(g * 255);
    pixel[2] = Math.round(b * 255);
    pixel[3] = 255;
    applyGradeToPixelBuffer(pixel, grade);
    return [pixel[0] / 255, pixel[1] / 255, pixel[2] / 255];
  });
}

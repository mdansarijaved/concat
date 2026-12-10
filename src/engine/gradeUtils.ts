import { EffectProps, TimelineClip } from '../types/editor';
import { clamp } from '../utils/timecode';
import { evaluateClipEffectIntensity } from './keyframes';
import { buildCombinedCurveLutRGBA, isIdentityCurves, ToneCurves } from './toneCurve';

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
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  curveLut: Uint8Array; // 256*4 RGBA8
  curveStrength: number; // 0..1
  curveHash: string;
}

const IDENTITY_LUT = buildCombinedCurveLutRGBA();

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
    lift: [0, 0, 0],
    gamma: [0, 0, 0],
    gain: [0, 0, 0],
    curveLut: IDENTITY_LUT,
    curveStrength: 0,
    curveHash: 'id',
  };

  let activeCurves: ToneCurves | undefined;
  let activeCurveIntensity = 0;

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
    if (fx.curves && !isIdentityCurves(fx.curves)) {
      activeCurves = fx.curves;
      activeCurveIntensity = k;
    }
  }

  if (activeCurves && activeCurveIntensity > 0.005) {
    out.curveLut = buildCombinedCurveLutRGBA(activeCurves);
    out.curveStrength = activeCurveIntensity;
    out.curveHash = JSON.stringify(activeCurves);
  }

  return out;
}

// CPU-side exact parity color grade used for Live Histogram, RGB Parade & Vectorscope!
export function applyGradeToPixelBuffer(data: Uint8ClampedArray, g: AggregatedGrade) {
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

  for (let i = 0; i < data.length; i += 4) {
    let r = (data[i] / 255) * expMul + brightAdd;
    let gr = (data[i + 1] / 255) * expMul + brightAdd;
    let b = (data[i + 2] / 255) * expMul + brightAdd;

    // 3-way Lift / Gamma / Gain
    r = r * (1 + g.gain[0]) + g.lift[0] * (1 - clamp(r, 0, 1));
    gr = gr * (1 + g.gain[1]) + g.lift[1] * (1 - clamp(gr, 0, 1));
    b = b * (1 + g.gain[2]) + g.lift[2] * (1 - clamp(b, 0, 1));

    r = Math.pow(Math.max(0.0001, r), gammaR);
    gr = Math.pow(Math.max(0.0001, gr), gammaG);
    b = Math.pow(Math.max(0.0001, b), gammaB);

    // Highlights & Shadows
    const l0 = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
    const sMask = 1 - clamp(l0 / 0.55, 0, 1);
    const hMask = clamp((l0 - 0.45) / 0.55, 0, 1);
    const toneAdj = g.shadows * 0.35 * sMask + g.highlights * 0.35 * hMask;
    r += toneAdj;
    gr += toneAdj;
    b += toneAdj;

    // Contrast
    r = (r - 0.5) * contrastMul + 0.5;
    gr = (gr - 0.5) * contrastMul + 0.5;
    b = (b - 0.5) * contrastMul + 0.5;

    // Temperature & Tint
    r += temp + tint * 0.5;
    gr -= tint * 0.75;
    b -= temp - tint * 0.5;

    // Saturation + Vibrance
    const l1 = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
    r = l1 + (r - l1) * satMul;
    gr = l1 + (gr - l1) * satMul;
    b = l1 + (b - l1) * satMul;

    if (Math.abs(g.vibrance) > 0.005) {
      const mx = Math.max(r, gr, b);
      const mn = Math.min(r, gr, b);
      const boost = 1 + g.vibrance * (1 - clamp((mx - mn) * 1.4, 0, 1)) * 0.75;
      const l2 = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      r = l2 + (r - l2) * boost;
      gr = l2 + (gr - l2) * boost;
      b = l2 + (b - l2) * boost;
    }

    // 256-entry RGB Tone Curve LUT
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

    data[i] = clamp(Math.round(r * 255), 0, 255);
    data[i + 1] = clamp(Math.round(gr * 255), 0, 255);
    data[i + 2] = clamp(Math.round(b * 255), 0, 255);
  }
}

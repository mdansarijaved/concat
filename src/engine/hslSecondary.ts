import { clamp } from '../utils/timecode';

export type HslBandId =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'aqua'
  | 'blue'
  | 'purple'
  | 'magenta';

export interface HslBandAdjustment {
  hue: number; // -100..100 (maps to -45..+45 deg)
  sat: number; // -100..100
  lum: number; // -100..100
}

export type HslMixerState = Record<HslBandId, HslBandAdjustment>;

export interface HslBandMeta {
  id: HslBandId;
  index: number;
  label: string;
  shortLabel: string;
  centerDeg: number; // 0..360 perceptual center
  swatch: string;
  hint: string;
}

// Perceptual 8-band spacing matching Adobe Lightroom / Camera Raw / DaVinci HSL Secondary
export const HSL_BANDS: HslBandMeta[] = [
  { id: 'red', index: 0, label: 'Red', shortLabel: 'R', centerDeg: 0, swatch: '#ef4444', hint: 'Reds & warm accents' },
  { id: 'orange', index: 1, label: 'Orange', shortLabel: 'O', centerDeg: 30, swatch: '#f97316', hint: 'Skin tones & sunset' },
  { id: 'yellow', index: 2, label: 'Yellow', shortLabel: 'Y', centerDeg: 60, swatch: '#eab308', hint: 'Warm foliage & gold' },
  { id: 'green', index: 3, label: 'Green', shortLabel: 'G', centerDeg: 120, swatch: '#22c55e', hint: 'Nature & emerald' },
  { id: 'aqua', index: 4, label: 'Aqua', shortLabel: 'A', centerDeg: 180, swatch: '#06b6d4', hint: 'Ocean, ice & cyan' },
  { id: 'blue', index: 5, label: 'Blue', shortLabel: 'B', centerDeg: 225, swatch: '#3b82f6', hint: 'Skies & deep water' },
  { id: 'purple', index: 6, label: 'Violet', shortLabel: 'V', centerDeg: 275, swatch: '#7c83f7', hint: 'Twilight & neon' },
  { id: 'magenta', index: 7, label: 'Magenta', shortLabel: 'M', centerDeg: 320, swatch: '#ec4899', hint: 'Florals & highlights' },
];

export const HSL_CENTERS_NORM = HSL_BANDS.map((b) => b.centerDeg / 360);

export function createDefaultHslMixer(): HslMixerState {
  return {
    red: { hue: 0, sat: 0, lum: 0 },
    orange: { hue: 0, sat: 0, lum: 0 },
    yellow: { hue: 0, sat: 0, lum: 0 },
    green: { hue: 0, sat: 0, lum: 0 },
    aqua: { hue: 0, sat: 0, lum: 0 },
    blue: { hue: 0, sat: 0, lum: 0 },
    purple: { hue: 0, sat: 0, lum: 0 },
    magenta: { hue: 0, sat: 0, lum: 0 },
  };
}

export function isIdentityHslMixer(hsl?: Partial<HslMixerState>): boolean {
  if (!hsl) return true;
  for (const band of HSL_BANDS) {
    const b = hsl[band.id];
    if (!b) continue;
    if (Math.abs(b.hue) > 0.5 || Math.abs(b.sat) > 0.5 || Math.abs(b.lum) > 0.5) {
      return false;
    }
  }
  return true;
}

export function isBandModified(adj?: HslBandAdjustment): boolean {
  if (!adj) return false;
  return Math.abs(adj.hue) > 0.5 || Math.abs(adj.sat) > 0.5 || Math.abs(adj.lum) > 0.5;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d < 1e-5) return [0, 0, l];
  const s = l > 0.5 ? d / Math.max(1e-5, 2 - max - min) : d / Math.max(1e-5, max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}

function hue2rgb(p: number, q: number, tIn: number): number {
  let t = tIn;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s < 1e-5) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Exact CPU parity with WebGPU WGSL & WebGL2 GLSL 8-band perceptual HSL Secondary shader.
 * bandsData: Float32Array(32) — 8 x vec4(hueShiftNorm, satShiftNorm, lumShiftNorm, 0)
 * soloBand: -1 = off, 0..7 = highlight matte for that band
 */
export function applyHslSecondaryRgb(
  r: number,
  g: number,
  b: number,
  bandsData: Float32Array,
  soloBand: number
): [number, number, number] {
  const cr = clamp(r, 0, 1);
  const cg = clamp(g, 0, 1);
  const cb = clamp(b, 0, 1);
  const [h, s, l] = rgbToHsl(cr, cg, cb);

  // Neutral-safe saturation gate so pure whites/grays/blacks stay clean
  const satGate = smoothstep(0.04, 0.16, s);

  // Compute piecewise linear-cosine triangular weights between adjacent perceptual centers
  // Centers (normalized 0..1): 0/360, 30/360, 60/360, 120/360, 180/360, 225/360, 275/360, 320/360
  let dHue = 0;
  let dSat = 0;
  let dLum = 0;
  let soloWeight = 0;

  for (let i = 0; i < 8; i++) {
    const c = HSL_CENTERS_NORM[i];
    const prev = HSL_CENTERS_NORM[(i + 7) % 8];
    const next = HSL_CENTERS_NORM[(i + 1) % 8];

    // Circular signed distance from c to h in [-0.5, 0.5]
    let diff = h - c;
    if (diff > 0.5) diff -= 1;
    if (diff < -0.5) diff += 1;

    let leftSpan = c - prev;
    if (leftSpan <= 0) leftSpan += 1;
    let rightSpan = next - c;
    if (rightSpan <= 0) rightSpan += 1;

    let w = 0;
    if (diff < 0 && -diff < leftSpan) {
      w = 0.5 + 0.5 * Math.cos((Math.PI * -diff) / leftSpan);
    } else if (diff >= 0 && diff < rightSpan) {
      w = 0.5 + 0.5 * Math.cos((Math.PI * diff) / rightSpan);
    }

    if (w > 0.0001) {
      const base = i * 4;
      dHue += bandsData[base] * w;
      dSat += bandsData[base + 1] * w;
      dLum += bandsData[base + 2] * w;
      if (soloBand === i) soloWeight = w;
    }
  }

  let nh = (h + dHue * 0.125 * satGate) % 1;
  if (nh < 0) nh += 1;
  const ns = clamp(s * (1 + dSat * satGate), 0, 1);
  const nl = clamp(l + dLum * 0.35 * satGate * (1 - Math.abs(2 * l - 1) * 0.55), 0, 1);

  const [or, og, ob] = hslToRgb(nh, ns, nl);

  if (soloBand >= 0 && soloBand < 8) {
    const keep = clamp(soloWeight * satGate, 0, 1);
    const mono = (0.2126 * or + 0.7152 * og + 0.0722 * ob) * 0.42;
    return [
      mono + (or - mono) * keep,
      mono + (og - mono) * keep,
      mono + (ob - mono) * keep,
    ];
  }

  return [or, og, ob];
}

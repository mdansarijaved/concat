import { clamp } from '../utils/timecode';

export interface CubeLutData {
  id: string;
  title: string;
  size: number; // e.g., 2 (identity), 17, 33
  rgbaData: Uint8Array; // width = size * size, height = size, RGBA8 packed (x = b * size + r, y = g)
  hash: string;
}

export interface BuiltinLutMeta {
  id: string;
  title: string;
  category: 'Log Transform' | 'Film Print' | 'Cinema Look';
  description: string;
}

export const BUILTIN_3D_LUTS: BuiltinLutMeta[] = [
  {
    id: 'arri-logc-709',
    title: 'ARRI LogC3 → Rec.709',
    category: 'Log Transform',
    description: 'Standard ARRI Alexa LogC3 curve to Rec.709 with filmic highlight roll-off',
  },
  {
    id: 'slog3-cinema',
    title: 'Sony S-Log3 → Cinema 709',
    category: 'Log Transform',
    description: 'Sony S-Log3 / S-Gamut3.Cine conversion with rich blacks & natural skin',
  },
  {
    id: 'kodak-2383-d65',
    title: 'Kodak 2383 Print D65',
    category: 'Film Print',
    description: 'Theatrical 35mm print emulation: teal shadows, warm ivory highlights, deep crimson',
  },
  {
    id: 'fuji-3513-film',
    title: 'Fuji Eterna 3513',
    category: 'Film Print',
    description: 'Emerald-cyan shadow tint, creamy highlights, refined skin fidelity',
  },
  {
    id: 'bleach-bypass-3d',
    title: 'Silver Bleach Bypass 3D',
    category: 'Cinema Look',
    description: 'High-contrast silver-retention luminance matrix with cool graphite shadows',
  },
  {
    id: 'moonlight-obsidian-3d',
    title: 'Moonlight Obsidian 3D',
    category: 'Cinema Look',
    description: 'Deep steel-blue nocturnal shadows with crisp neutral highlights',
  },
];

// Pack a 3D float generator (r, g, b in 0..1 -> [outR, outG, outB]) into a 2D RGBA8 strip:
// Texture dimensions: width = size * size, height = size
// Pixel (x = b * size + r, y = g) stores RGB for lattice coordinate (r, g, b).
function buildPackedLut(
  id: string,
  title: string,
  size: number,
  fn: (r: number, g: number, b: number) => [number, number, number]
): CubeLutData {
  const width = size * size;
  const height = size;
  const rgba = new Uint8Array(width * height * 4);
  const inv = 1 / Math.max(1, size - 1);

  for (let b = 0; b < size; b++) {
    const bf = b * inv;
    for (let g = 0; g < size; g++) {
      const gf = g * inv;
      for (let r = 0; r < size; r++) {
        const rf = r * inv;
        const [or, og, ob] = fn(rf, gf, bf);
        const x = b * size + r;
        const idx = (g * width + x) * 4;
        rgba[idx] = Math.round(clamp(or, 0, 1) * 255);
        rgba[idx + 1] = Math.round(clamp(og, 0, 1) * 255);
        rgba[idx + 2] = Math.round(clamp(ob, 0, 1) * 255);
        rgba[idx + 3] = 255;
      }
    }
  }

  return {
    id,
    title,
    size,
    rgbaData: rgba,
    hash: `builtin:${id}:${size}`,
  };
}

// Identity 2x2x2 LUT (4x2 RGBA8) so GPU binding is always valid with zero overhead
export const IDENTITY_3D_LUT: CubeLutData = buildPackedLut(
  'identity',
  'Identity',
  2,
  (r, g, b) => [r, g, b]
);

function sCurve(x: number, toe: number, shoulder: number): number {
  const c = clamp(x, 0, 1);
  // Smooth parametric film S-curve
  const t = c * c * (3 - 2 * c);
  const blended = c * (1 - toe) + t * toe;
  // Soft highlight compression shoulder
  return blended / (1 + shoulder * Math.max(0, blended - 0.65) * 0.45);
}

function filmicToneMap(x: number): number {
  const v = Math.max(0, x);
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0, 1);
}

function createBuiltinLut(id: string): CubeLutData | null {
  switch (id) {
    case 'arri-logc-709':
      return buildPackedLut(id, 'ARRI LogC3 → Rec.709', 17, (r, g, b) => {
        // ARRI LogC3 EI 800 inverse -> linear -> Rec.709 display transform
        const logcToLin = (v: number) =>
          v > 0.1496582
            ? (Math.pow(10, (v - 0.385537) / 0.2471896) - 0.052272) / 5.555556
            : (v - 0.092809) / 5.367655;
        let lr = Math.max(0, logcToLin(r) * 1.18);
        let lg = Math.max(0, logcToLin(g) * 1.18);
        let lb = Math.max(0, logcToLin(b) * 1.18);
        // Subtle Alexa Wide Gamut -> Rec.709 color matrix
        const mr = lr * 1.14 - lg * 0.09 - lb * 0.05;
        const mg = -lr * 0.04 + lg * 1.09 - lb * 0.05;
        const mb = -lr * 0.02 - lg * 0.06 + lb * 1.08;
        // Filmic Rec.709 gamma display
        lr = Math.pow(filmicToneMap(Math.max(0, mr) * 1.15), 1 / 2.2);
        lg = Math.pow(filmicToneMap(Math.max(0, mg) * 1.15), 1 / 2.2);
        lb = Math.pow(filmicToneMap(Math.max(0, mb) * 1.15), 1 / 2.2);
        return [clamp(lr, 0, 1), clamp(lg, 0, 1), clamp(lb, 0, 1)];
      });

    case 'slog3-cinema':
      return buildPackedLut(id, 'Sony S-Log3 → Cinema 709', 17, (r, g, b) => {
        const slog3ToLin = (v: number) =>
          v >= 171.2102946929 / 1023
            ? Math.pow(10, (v * 1023 - 420) / 261.5) * (0.18 + 0.01) - 0.01
            : ((v * 1023 - 95) * 0.01125) / (171.2102946929 - 95);
        const lr = Math.max(0, slog3ToLin(r) * 1.32);
        const lg = Math.max(0, slog3ToLin(g) * 1.32);
        const lb = Math.max(0, slog3ToLin(b) * 1.32);
        const mr = lr * 1.18 - lg * 0.12 - lb * 0.06;
        const mg = -lr * 0.05 + lg * 1.12 - lb * 0.07;
        const mb = -lr * 0.03 - lg * 0.08 + lb * 1.11;
        return [
          Math.pow(filmicToneMap(Math.max(0, mr) * 1.2), 1 / 2.22),
          Math.pow(filmicToneMap(Math.max(0, mg) * 1.2), 1 / 2.22),
          Math.pow(filmicToneMap(Math.max(0, mb) * 1.2), 1 / 2.22),
        ];
      });

    case 'kodak-2383-d65':
      return buildPackedLut(id, 'Kodak 2383 Print D65', 17, (r, g, b) => {
        // Print density S-curve per channel with characteristic 2383 cross-talk
        let cr = sCurve(r, 0.52, 0.14);
        let cg = sCurve(g, 0.48, 0.12);
        let cb = sCurve(b, 0.46, 0.18);
        const luma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        const shadowW = Math.pow(1 - luma, 2.2);
        const highW = Math.pow(luma, 1.8);
        // Teal shadows + warm D65 ivory highlights + rich crimson red separation
        cr = cr * 1.05 - cg * 0.02 - shadowW * 0.055 + highW * 0.042;
        cg = cg * 1.01 + shadowW * 0.018 + highW * 0.014;
        cb = cb * 0.96 + shadowW * 0.058 - highW * 0.048;
        // Soft print toe floor (prevents harsh digital 0)
        cr = cr * 0.97 + 0.014;
        cg = cg * 0.97 + 0.016;
        cb = cb * 0.97 + 0.018;
        return [clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1)];
      });

    case 'fuji-3513-film':
      return buildPackedLut(id, 'Fuji Eterna 3513', 17, (r, g, b) => {
        let cr = sCurve(r, 0.42, 0.22);
        let cg = sCurve(g, 0.4, 0.18);
        let cb = sCurve(b, 0.42, 0.24);
        const luma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        const sh = Math.pow(1 - luma, 2.0);
        const hi = Math.pow(luma, 1.9);
        // Signature Fuji emerald-cyan shadows + gentle cream roll-off
        cr = cr * 1.02 - sh * 0.048 + hi * 0.025;
        cg = cg * 1.03 + sh * 0.032 + hi * 0.018;
        cb = cb * 0.98 + sh * 0.022 - hi * 0.036;
        return [clamp(cr * 0.96 + 0.018, 0, 1), clamp(cg * 0.96 + 0.02, 0, 1), clamp(cb * 0.96 + 0.02, 0, 1)];
      });

    case 'bleach-bypass-3d':
      return buildPackedLut(id, 'Silver Bleach Bypass 3D', 17, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        // Overlay-blend monochrome silver pass onto desaturated color pass
        const overlay = (base: number, blend: number) =>
          base < 0.5 ? 2 * base * blend : 1 - 2 * (1 - base) * (1 - blend);
        const desatR = luma + (r - luma) * 0.48;
        const desatG = luma + (g - luma) * 0.48;
        const desatB = luma + (b - luma) * 0.48;
        const cr = desatR * 0.42 + overlay(desatR, luma) * 0.58;
        const cg = desatG * 0.42 + overlay(desatG, luma) * 0.58;
        const cb = desatB * 0.42 + overlay(desatB, luma) * 0.58;
        const sh = Math.pow(1 - luma, 2.1);
        return [
          clamp(cr - sh * 0.028, 0, 1),
          clamp(cg - sh * 0.012, 0, 1),
          clamp(cb + sh * 0.024, 0, 1),
        ];
      });

    case 'moonlight-obsidian-3d':
      return buildPackedLut(id, 'Moonlight Obsidian 3D', 17, (r, g, b) => {
        let cr = sCurve(r, 0.44, 0.16);
        let cg = sCurve(g, 0.44, 0.16);
        let cb = sCurve(b, 0.4, 0.12);
        const luma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        // Desaturate midtones while pushing cold steel blue into shadows
        cr = luma + (cr - luma) * 0.56;
        cg = luma + (cg - luma) * 0.62;
        cb = luma + (cb - luma) * 0.78;
        const sh = Math.pow(1 - luma, 1.8);
        cr = cr * 0.92 - sh * 0.04;
        cg = cg * 0.96 - sh * 0.01;
        cb = cb * 1.04 + sh * 0.052;
        return [clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1)];
      });

    default:
      return null;
  }
}

const lutCache = new Map<string, CubeLutData>();

function hashStringFast(str: string): string {
  let h = 2166136261;
  const step = Math.max(1, Math.floor(str.length / 512));
  for (let i = 0; i < str.length; i += step) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${str.length}_${(h >>> 0).toString(36)}`;
}

/**
 * Parses an industry-standard Adobe / Iridas .cube LUT (3D or 1D).
 * Supports LUT_3D_SIZE (e.g. 17, 33, 65), LUT_1D_SIZE, TITLE, DOMAIN_MIN, DOMAIN_MAX.
 * Resamples >33^3 cubes down to 33^3 trilinearly for universal 4K60 WebGPU/WebGL2 compatibility.
 */
export function parseCubeLut(cubeText: string, fallbackTitle = 'Custom 3D LUT', id?: string): CubeLutData {
  const lines = cubeText.split(/\r?\n/);
  let title = fallbackTitle;
  let size3D = 0;
  let size1D = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const entries: number[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('TITLE')) {
      const m = line.match(/TITLE\s+"?([^"]+)"?/i);
      if (m && m[1]) title = m[1].trim();
      continue;
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      size3D = parseInt(line.split(/\s+/)[1] || '0', 10);
      continue;
    }
    if (line.startsWith('LUT_1D_SIZE')) {
      size1D = parseInt(line.split(/\s+/)[1] || '0', 10);
      continue;
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length >= 3 && p.every(Number.isFinite)) domainMin = [p[0], p[1], p[2]];
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length >= 3 && p.every(Number.isFinite)) domainMax = [p[0], p[1], p[2]];
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = Number(parts[0]);
      const g = Number(parts[1]);
      const b = Number(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        entries.push(r, g, b);
      }
    }
  }

  const lutId = id || `custom-${hashStringFast(cubeText)}`;

  // Handle 1D .cube LUTs cleanly by expanding to 17^3 3D LUT
  if (size3D === 0 && size1D > 1 && entries.length >= size1D * 3) {
    const spanR = Math.max(0.0001, domainMax[0] - domainMin[0]);
    const spanG = Math.max(0.0001, domainMax[1] - domainMin[1]);
    const spanB = Math.max(0.0001, domainMax[2] - domainMin[2]);
    const sample1D = (val: number, ch: number, minV: number, span: number) => {
      const norm = clamp((val - minV) / span, 0, 1) * (size1D - 1);
      const i0 = Math.floor(norm);
      const i1 = Math.min(size1D - 1, i0 + 1);
      const frac = norm - i0;
      const v0 = entries[i0 * 3 + ch];
      const v1 = entries[i1 * 3 + ch];
      return v0 + (v1 - v0) * frac;
    };
    const data = buildPackedLut(lutId, title, 17, (r, g, b) => [
      sample1D(r, 0, domainMin[0], spanR),
      sample1D(g, 1, domainMin[1], spanG),
      sample1D(b, 2, domainMin[2], spanB),
    ]);
    data.hash = `custom:${lutId}:17`;
    lutCache.set(lutId, data);
    return data;
  }

  // Infer cube size if header omitted
  if (size3D === 0 && entries.length >= 24) {
    const inferred = Math.round(Math.cbrt(entries.length / 3));
    if (inferred * inferred * inferred * 3 === entries.length) {
      size3D = inferred;
    }
  }

  if (size3D < 2 || entries.length < size3D * size3D * size3D * 3) {
    throw new Error('Invalid .cube LUT: expected LUT_3D_SIZE N with N³ RGB triplets.');
  }

  const sampleRaw = (ri: number, gi: number, bi: number): [number, number, number] => {
    const idx = ((bi * size3D + gi) * size3D + ri) * 3;
    return [entries[idx], entries[idx + 1], entries[idx + 2]];
  };

  // Trilinear helper for resampling >33^3 cubes or remapping domain
  const sampleTrilinearRaw = (rf: number, gf: number, bf: number): [number, number, number] => {
    const rN = clamp((rf - domainMin[0]) / Math.max(0.0001, domainMax[0] - domainMin[0]), 0, 1) * (size3D - 1);
    const gN = clamp((gf - domainMin[1]) / Math.max(0.0001, domainMax[1] - domainMin[1]), 0, 1) * (size3D - 1);
    const bN = clamp((bf - domainMin[2]) / Math.max(0.0001, domainMax[2] - domainMin[2]), 0, 1) * (size3D - 1);
    const r0 = Math.floor(rN), r1 = Math.min(size3D - 1, r0 + 1), fr = rN - r0;
    const g0 = Math.floor(gN), g1 = Math.min(size3D - 1, g0 + 1), fg = gN - g0;
    const b0 = Math.floor(bN), b1 = Math.min(size3D - 1, b0 + 1), fb = bN - b0;

    const c000 = sampleRaw(r0, g0, b0);
    const c100 = sampleRaw(r1, g0, b0);
    const c010 = sampleRaw(r0, g1, b0);
    const c110 = sampleRaw(r1, g1, b0);
    const c001 = sampleRaw(r0, g0, b1);
    const c101 = sampleRaw(r1, g0, b1);
    const c011 = sampleRaw(r0, g1, b1);
    const c111 = sampleRaw(r1, g1, b1);

    const out: [number, number, number] = [0, 0, 0];
    for (let ch = 0; ch < 3; ch++) {
      const c00 = c000[ch] * (1 - fr) + c100[ch] * fr;
      const c10 = c010[ch] * (1 - fr) + c110[ch] * fr;
      const c01 = c001[ch] * (1 - fr) + c101[ch] * fr;
      const c11 = c011[ch] * (1 - fr) + c111[ch] * fr;
      const c0 = c00 * (1 - fg) + c10 * fg;
      const c1 = c01 * (1 - fg) + c11 * fg;
      out[ch] = c0 * (1 - fb) + c1 * fb;
    }
    return out;
  };

  const targetSize = Math.min(size3D, 33);
  const customDomain =
    domainMin[0] !== 0 || domainMin[1] !== 0 || domainMin[2] !== 0 ||
    domainMax[0] !== 1 || domainMax[1] !== 1 || domainMax[2] !== 1;

  let packed: CubeLutData;
  if (targetSize === size3D && !customDomain) {
    const width = size3D * size3D;
    const rgba = new Uint8Array(width * size3D * 4);
    for (let b = 0; b < size3D; b++) {
      for (let g = 0; g < size3D; g++) {
        for (let r = 0; r < size3D; r++) {
          const [or, og, ob] = sampleRaw(r, g, b);
          const x = b * size3D + r;
          const dst = (g * width + x) * 4;
          rgba[dst] = Math.round(clamp(or, 0, 1) * 255);
          rgba[dst + 1] = Math.round(clamp(og, 0, 1) * 255);
          rgba[dst + 2] = Math.round(clamp(ob, 0, 1) * 255);
          rgba[dst + 3] = 255;
        }
      }
    }
    packed = { id: lutId, title, size: size3D, rgbaData: rgba, hash: `custom:${lutId}:${size3D}` };
  } else {
    packed = buildPackedLut(lutId, title, targetSize, (r, g, b) => sampleTrilinearRaw(r, g, b));
    packed.hash = `custom:${lutId}:${targetSize}`;
  }

  lutCache.set(lutId, packed);
  return packed;
}

export function registerCustomCubeLut(lut: CubeLutData) {
  lutCache.set(lut.id, lut);
}

export function resolveCubeLut(id?: string, customCubeText?: string, fallbackTitle?: string): CubeLutData | null {
  if (!id || id === 'none') return null;
  const cached = lutCache.get(id);
  if (cached) return cached;

  const builtin = createBuiltinLut(id);
  if (builtin) {
    lutCache.set(id, builtin);
    return builtin;
  }

  if (customCubeText) {
    try {
      return parseCubeLut(customCubeText, fallbackTitle || 'Custom 3D LUT', id);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Exact CPU Trilinear 3D LUT lookup matching the WebGPU WGSL & WebGL2 GLSL shader sampler.
 */
export function samplePackedLut3D(
  rgbaData: Uint8Array,
  size: number,
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const maxIdx = size - 1;
  const rCoord = clamp(r, 0, 1) * maxIdx;
  const gCoord = clamp(g, 0, 1) * maxIdx;
  const bCoord = clamp(b, 0, 1) * maxIdx;

  const r0 = Math.floor(rCoord), r1 = Math.min(maxIdx, r0 + 1), fr = rCoord - r0;
  const g0 = Math.floor(gCoord), g1 = Math.min(maxIdx, g0 + 1), fg = gCoord - g0;
  const b0 = Math.floor(bCoord), b1 = Math.min(maxIdx, b0 + 1), fb = bCoord - b0;

  const width = size * size;
  const read = (ri: number, gi: number, bi: number, ch: number) =>
    rgbaData[(gi * width + (bi * size + ri)) * 4 + ch] / 255;

  const out: [number, number, number] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c000 = read(r0, g0, b0, ch);
    const c100 = read(r1, g0, b0, ch);
    const c010 = read(r0, g1, b0, ch);
    const c110 = read(r1, g1, b0, ch);
    const c001 = read(r0, g0, b1, ch);
    const c101 = read(r1, g0, b1, ch);
    const c011 = read(r0, g1, b1, ch);
    const c111 = read(r1, g1, b1, ch);

    const c00 = c000 + (c100 - c000) * fr;
    const c10 = c010 + (c110 - c010) * fr;
    const c01 = c001 + (c101 - c001) * fr;
    const c11 = c011 + (c111 - c011) * fr;
    const c0 = c00 + (c10 - c00) * fg;
    const c1 = c01 + (c11 - c01) * fg;
    out[ch] = c0 + (c1 - c0) * fb;
  }
  return out;
}

/**
 * Generates an industry-standard Adobe/Iridas 33^3 .cube file from any pixel transform function
 * (DaVinci Resolve "Generate 3D LUT" parity — imports cleanly into Resolve, Premiere, FCP, Photoshop).
 */
export function serializeCubeLut(
  title: string,
  size: number,
  evalPixel: (r: number, g: number, b: number) => [number, number, number]
): string {
  const safeTitle = title.replace(/["\r\n]/g, '').trim() || 'Concat Studio Grade';
  const lines: string[] = [
    '# Created by Concat Web Studio (4K 60fps WebGPU Color Engine)',
    `TITLE "${safeTitle}"`,
    `LUT_3D_SIZE ${size}`,
    'DOMAIN_MIN 0.0 0.0 0.0',
    'DOMAIN_MAX 1.0 1.0 1.0',
    '',
  ];
  const inv = 1 / Math.max(1, size - 1);
  for (let b = 0; b < size; b++) {
    const bf = b * inv;
    for (let g = 0; g < size; g++) {
      const gf = g * inv;
      for (let r = 0; r < size; r++) {
        const rf = r * inv;
        const [or, og, ob] = evalPixel(rf, gf, bf);
        lines.push(
          `${clamp(or, 0, 1).toFixed(6)} ${clamp(og, 0, 1).toFixed(6)} ${clamp(ob, 0, 1).toFixed(6)}`
        );
      }
    }
  }
  return lines.join('\n') + '\n';
}

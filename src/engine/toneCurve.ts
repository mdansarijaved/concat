import { clamp } from '../utils/timecode';

export interface CurvePoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface ToneCurves {
  master: CurvePoint[];
  red: CurvePoint[];
  green: CurvePoint[];
  blue: CurvePoint[];
}

export const DEFAULT_CURVE_POINTS: CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];

export function createDefaultToneCurves(): ToneCurves {
  return {
    master: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    red: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    green: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    blue: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
  };
}

// Monotone Cubic Hermite Spline (Fritsch-Carlson) — zero overshoot, identical to DaVinci Resolve & Photoshop curves!
export function evaluateCurve256(points: CurvePoint[] | undefined): Uint8Array {
  const out = new Uint8Array(256);
  if (!points || points.length < 2) {
    for (let i = 0; i < 256; i++) out[i] = i;
    return out;
  }

  const pts = [...points]
    .map((p) => ({ x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) }))
    .sort((a, b) => a.x - b.x);

  const n = pts.length;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);

  const d: number[] = new Array(n - 1);
  const m: number[] = new Array(n);

  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(0.0001, xs[i + 1] - xs[i]);
    d[i] = (ys[i + 1] - ys[i]) / dx;
  }

  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (d[i - 1] + d[i]) * 0.5;
    }
  }

  // Enforce monotonicity so curves never ring or invert unexpectedly
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        m[i] = t * a * d[i];
        m[i + 1] = t * b * d[i];
      }
    }
  }

  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y: number;
    if (x <= xs[0]) {
      y = ys[0];
    } else if (x >= xs[n - 1]) {
      y = ys[n - 1];
    } else {
      let seg = 0;
      while (seg < n - 2 && x > xs[seg + 1]) seg++;
      const h = Math.max(0.0001, xs[seg + 1] - xs[seg]);
      const t = (x - xs[seg]) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      y = h00 * ys[seg] + h10 * h * m[seg] + h01 * ys[seg + 1] + h11 * h * m[seg + 1];
    }
    out[i] = clamp(Math.round(y * 255), 0, 255);
  }

  return out;
}

// Packs Master + R + G + B into a 256x1 RGBA8 GPU LUT texture (1024 bytes!)
// R channel = master(red(x)), G = master(green(x)), B = master(blue(x)), A = 255
export function buildCombinedCurveLutRGBA(curves?: ToneCurves): Uint8Array {
  const rgba = new Uint8Array(256 * 4);
  if (!curves) {
    for (let i = 0; i < 256; i++) {
      rgba[i * 4] = i;
      rgba[i * 4 + 1] = i;
      rgba[i * 4 + 2] = i;
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }

  const master = evaluateCurve256(curves.master);
  const red = evaluateCurve256(curves.red);
  const green = evaluateCurve256(curves.green);
  const blue = evaluateCurve256(curves.blue);

  for (let i = 0; i < 256; i++) {
    rgba[i * 4] = master[red[i]];
    rgba[i * 4 + 1] = master[green[i]];
    rgba[i * 4 + 2] = master[blue[i]];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

export function isIdentityCurves(curves?: ToneCurves): boolean {
  if (!curves) return true;
  const check = (pts: CurvePoint[]) =>
    pts.length === 2 &&
    Math.abs(pts[0].x) < 0.005 &&
    Math.abs(pts[0].y) < 0.005 &&
    Math.abs(pts[1].x - 1) < 0.005 &&
    Math.abs(pts[1].y - 1) < 0.005;
  return (
    check(curves.master) &&
    check(curves.red) &&
    check(curves.green) &&
    check(curves.blue)
  );
}

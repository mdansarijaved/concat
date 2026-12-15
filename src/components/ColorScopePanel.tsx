'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, RotateCcw } from 'lucide-react';
import { MediaItem, Sequence } from '../types/editor';
import { sampleGradedScopePixels } from '../engine/webgpuCompositor';
import {
  createDefaultToneCurves,
  CurvePoint,
  evaluateCurve256,
  ToneCurves,
} from '../engine/toneCurve';
import {
  createDefaultHslMixer,
  HSL_BANDS,
  HslBandAdjustment,
  HslBandId,
  HslMixerState,
  isBandModified,
  isIdentityHslMixer,
} from '../engine/hslSecondary';
import { clamp } from '../utils/timecode';

interface LiveHistogramScopeProps {
  sequence: Sequence;
  currentTime: number;
  mediaMap: Map<string, MediaItem>;
}

type ScopeMode = 'histogram' | 'parade' | 'vector';

export function LiveHistogramScope({
  sequence,
  currentTime,
  mediaMap,
}: LiveHistogramScopeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<ScopeMode>('histogram');

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const frame = sampleGradedScopePixels(sequence, currentTime, mediaMap);
      const w = canvas.width;
      const h = canvas.height;

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#121214';
      ctx.fillRect(0, 0, w, h);

      if (!frame) return;
      const { data, width: sw, height: sh } = frame;

      if (mode === 'histogram') {
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        for (const frac of [0.25, 0.5, 0.75]) {
          const y = Math.round(h * frac) + 0.5;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }

        const bins = 32;
        const rB = new Uint32Array(bins);
        const gB = new Uint32Array(bins);
        const bB = new Uint32Array(bins);
        const yB = new Uint32Array(bins);
        let maxV = 1;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) | 0;
          const ri = r >> 3;
          const gi = g >> 3;
          const bi = b >> 3;
          const yi = y >> 3;
          if (++rB[ri] > maxV) maxV = rB[ri];
          if (++gB[gi] > maxV) maxV = gB[gi];
          if (++bB[bi] > maxV) maxV = bB[bi];
          if (++yB[yi] > maxV) maxV = yB[yi];
        }

        const drawCurve = (arr: Uint32Array, fill: string, stroke: string) => {
          ctx.beginPath();
          ctx.moveTo(0, h);
          for (let i = 0; i < bins; i++) {
            ctx.lineTo((i / (bins - 1)) * w, h - (arr[i] / maxV) * (h - 6) - 2);
          }
          ctx.lineTo(w, h);
          ctx.closePath();
          ctx.fillStyle = fill;
          ctx.fill();

          ctx.beginPath();
          for (let i = 0; i < bins; i++) {
            const x = (i / (bins - 1)) * w;
            const y = h - (arr[i] / maxV) * (h - 6) - 2;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        };

        ctx.globalCompositeOperation = 'screen';
        drawCurve(rB, 'rgba(244, 63, 94, 0.26)', 'rgba(251, 113, 133, 0.9)');
        drawCurve(gB, 'rgba(34, 197, 94, 0.24)', 'rgba(74, 222, 128, 0.9)');
        drawCurve(bB, 'rgba(59, 130, 246, 0.28)', 'rgba(96, 165, 250, 0.92)');
        drawCurve(yB, 'rgba(255, 255, 255, 0.08)', 'rgba(235, 235, 245, 0.65)');
        ctx.globalCompositeOperation = 'source-over';
      } else if (mode === 'parade') {
        // Direct ImageData RGB Parade (15x faster than thousands of fillRect calls!)
        const out = ctx.createImageData(w, h);
        const dst = out.data;
        for (let i = 0; i < dst.length; i += 4) {
          dst[i] = 13; dst[i + 1] = 13; dst[i + 2] = 15; dst[i + 3] = 255;
        }
        const colW = w / 3;
        const innerW = colW - 4;
        const hSpan = h - 6;

        for (let y = 0; y < sh; y++) {
          const rowBase = y * sw;
          for (let x = 0; x < sw; x++) {
            const idx = (rowBase + x) * 4;
            const relX = (x / sw) * innerW + 2;
            const rY = (h - 3 - (data[idx] / 255) * hSpan) | 0;
            const gY = (h - 3 - (data[idx + 1] / 255) * hSpan) | 0;
            const bY = (h - 3 - (data[idx + 2] / 255) * hSpan) | 0;

            const rx = relX | 0;
            const gx = (colW + relX) | 0;
            const bx = (colW * 2 + relX) | 0;

            if (rY >= 0 && rY < h && rx >= 0 && rx < w) {
              const p = (rY * w + rx) * 4;
              dst[p] = Math.min(255, dst[p] + 46);
              dst[p + 1] = Math.min(255, dst[p + 1] + 16);
              dst[p + 2] = Math.min(255, dst[p + 2] + 22);
            }
            if (gY >= 0 && gY < h && gx >= 0 && gx < w) {
              const p = (gY * w + gx) * 4;
              dst[p] = Math.min(255, dst[p] + 14);
              dst[p + 1] = Math.min(255, dst[p + 1] + 44);
              dst[p + 2] = Math.min(255, dst[p + 2] + 20);
            }
            if (bY >= 0 && bY < h && bx >= 0 && bx < w) {
              const p = (bY * w + bx) * 4;
              dst[p] = Math.min(255, dst[p] + 18);
              dst[p + 1] = Math.min(255, dst[p + 1] + 30);
              dst[p + 2] = Math.min(255, dst[p + 2] + 52);
            }
          }
        }
        ctx.putImageData(out, 0, 0);

        // Crisp IRE grid & channel dividers
        ctx.strokeStyle = 'rgba(255,255,255,0.07)';
        ctx.lineWidth = 1;
        for (const frac of [0.25, 0.5, 0.75]) {
          const y = Math.round(h * frac) + 0.5;
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(Math.round(colW) + 0.5, 0); ctx.lineTo(Math.round(colW) + 0.5, h);
        ctx.moveTo(Math.round(colW * 2) + 0.5, 0); ctx.lineTo(Math.round(colW * 2) + 0.5, h);
        ctx.stroke();
      } else {
        // Direct ImageData Broadcast Vectorscope with Skin Tone I-Line (zero string GC!)
        const out = ctx.createImageData(w, h);
        const dst = out.data;
        for (let i = 0; i < dst.length; i += 4) {
          dst[i] = 13; dst[i + 1] = 13; dst[i + 2] = 15; dst[i + 3] = 255;
        }
        const cx = w * 0.5;
        const cy = h * 0.5;
        const radius = Math.min(cx, cy) - 5;
        const scale = radius * 1.45;

        for (let i = 0; i < data.length; i += 4) {
          const r8 = data[i];
          const g8 = data[i + 1];
          const b8 = data[i + 2];
          const r = r8 / 255;
          const g = g8 / 255;
          const b = b8 / 255;
          const y = 0.299 * r + 0.587 * g + 0.114 * b;
          const cb = (b - y) * 1.15;
          const cr = (r - y) * 1.15;
          const px = (cx + cb * scale) | 0;
          const py = (cy - cr * scale) | 0;
          if (px >= 0 && px < w && py >= 0 && py < h) {
            const p = (py * w + px) * 4;
            dst[p] = Math.min(255, dst[p] + (r8 >> 2));
            dst[p + 1] = Math.min(255, dst[p + 1] + (g8 >> 2));
            dst[p + 2] = Math.min(255, dst[p + 2] + (b8 >> 2));
          }
        }
        ctx.putImageData(out, 0, 0);

        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy, radius * 0.55, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy);
        ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius);
        ctx.stroke();

        // Skin-tone I-line (~123 degrees)
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx - Math.cos(0.58) * radius, cy - Math.sin(0.58) * radius);
        ctx.stroke();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [sequence, currentTime, mediaMap, mode]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="scope-tabs">
          {(
            [
              ['histogram', 'Histogram'],
              ['parade', 'Parade'],
              ['vector', 'Vector'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`scope-tab-btn ${mode === id ? 'active' : ''}`}
              onClick={() => setMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <span style={{ fontSize: 9.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
          {mode === 'vector' ? 'BT.709' : '0–100 IRE'}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        width={264}
        height={mode === 'vector' ? 92 : 68}
        style={{
          width: '100%',
          height: mode === 'vector' ? 92 : 68,
          borderRadius: 5,
          border: '1px solid var(--border-card)',
          display: 'block',
        }}
      />
    </div>
  );
}

interface ColorWheelProps {
  label: string;
  value: [number, number, number];
  onChange: (rgb: [number, number, number]) => void;
}

export function ColorWheelControl({ label, value, onChange }: ColorWheelProps) {
  const wheelRef = useRef<HTMLDivElement>(null);

  const dx = clamp((value[0] - value[2]) * 2.4, -1, 1);
  const dy = clamp(((value[0] + value[2]) * 0.5 - value[1]) * 2.8, -1, 1);

  const handlePointer = (clientX: number, clientY: number) => {
    const el = wheelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const r = rect.width / 2;
    let nx = (clientX - (rect.left + r)) / r;
    let ny = (clientY - (rect.top + r)) / r;
    const mag = Math.hypot(nx, ny);
    if (mag > 1) {
      nx /= mag;
      ny /= mag;
    }

    const strength = 0.28;
    const rOff = clamp(nx * strength + ny * strength * 0.35, -0.35, 0.35);
    const gOff = clamp(-ny * strength * 0.85, -0.35, 0.35);
    const bOff = clamp(-nx * strength + ny * strength * 0.35, -0.35, 0.35);
    onChange([
      Number(rOff.toFixed(3)),
      Number(gOff.toFixed(3)),
      Number(bOff.toFixed(3)),
    ]);
  };

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    handlePointer(e.clientX, e.clientY);
    const onMove = (ev: MouseEvent) => handlePointer(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: 'var(--text-secondary)' }}>
        <span>{label}</span>
        <button
          title={`Reset ${label}`}
          style={{ color: 'var(--text-muted)', display: 'inline-flex' }}
          onClick={() => onChange([0, 0, 0])}
        >
          <RotateCcw size={9.5} />
        </button>
      </div>
      <div
        ref={wheelRef}
        className="color-wheel-disc"
        onMouseDown={startDrag}
        onDoubleClick={() => onChange([0, 0, 0])}
        title={`Drag to grade ${label} · Double-click to reset`}
      >
        <div
          className="color-wheel-puck"
          style={{
            left: `${50 + dx * 42}%`,
            top: `${50 + dy * 42}%`,
          }}
        />
      </div>
    </div>
  );
}

// ============================================================================
// Interactive 4-Channel RGB Tone Curve Editor (Master / Red / Green / Blue)
// ============================================================================
type CurveChannel = keyof ToneCurves;

const CHANNEL_COLOR: Record<CurveChannel, string> = {
  master: '#e8e8e8',
  red: '#fb7185',
  green: '#4ade80',
  blue: '#60a5fa',
};

interface ToneCurveEditorProps {
  curves?: ToneCurves;
  onChange: (next: ToneCurves) => void;
}

export function ToneCurveEditor({ curves, onChange }: ToneCurveEditorProps) {
  const [channel, setChannel] = useState<CurveChannel>('master');
  const svgRef = useRef<SVGSVGElement>(null);

  const safeCurves = useMemo<ToneCurves>(
    () => curves || createDefaultToneCurves(),
    [curves]
  );
  const points = safeCurves[channel];

  const pathD = useMemo(() => {
    const lut = evaluateCurve256(points);
    const parts: string[] = [];
    for (let i = 0; i < 256; i += 4) {
      const x = (i / 255) * 200;
      const y = (1 - lut[i] / 255) * 116;
      parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const lastY = (1 - lut[255] / 255) * 116;
    parts.push(`L200,${lastY.toFixed(1)}`);
    return parts.join(' ');
  }, [points]);

  const updateChannelPoints = (nextPts: CurvePoint[]) => {
    onChange({
      ...safeCurves,
      [channel]: nextPts.sort((a, b) => a.x - b.x),
    });
  };

  const clientToCurve = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0.5, y: 0.5 };
    const rect = svg.getBoundingClientRect();
    return {
      x: clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      y: clamp(1 - (clientY - rect.top) / Math.max(1, rect.height), 0, 1),
    };
  };

  const handleSvgMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = clientToCurve(e.clientX, e.clientY);
    // Avoid adding on top of an existing point
    if (points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 0.06)) return;
    const nextPts = [...points, { x: Number(pt.x.toFixed(3)), y: Number(pt.y.toFixed(3)) }].sort(
      (a, b) => a.x - b.x
    );
    updateChannelPoints(nextPts);
  };

  const startDragPoint = (e: React.MouseEvent, idx: number) => {
    e.stopPropagation();
    e.preventDefault();
    const isEndpoint = idx === 0 || idx === points.length - 1;
    const minX = idx === 0 ? 0 : points[idx - 1].x + 0.03;
    const maxX = idx === points.length - 1 ? 1 : points[idx + 1].x - 0.03;

    const onMove = (ev: MouseEvent) => {
      const pt = clientToCurve(ev.clientX, ev.clientY);
      const next = points.map((p, i) =>
        i === idx
          ? {
              x: isEndpoint ? p.x : Number(clamp(pt.x, minX, maxX).toFixed(3)),
              y: Number(clamp(pt.y, 0, 1).toFixed(3)),
            }
          : p
      );
      updateChannelPoints(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="scope-tabs">
          {(
            [
              ['master', 'Y'],
              ['red', 'R'],
              ['green', 'G'],
              ['blue', 'B'],
            ] as const
          ).map(([ch, label]) => (
            <button
              key={ch}
              type="button"
              className={`scope-tab-btn ${channel === ch ? 'active' : ''}`}
              style={{ color: channel === ch ? CHANNEL_COLOR[ch] : undefined, minWidth: 26 }}
              onClick={() => setChannel(ch)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 20, height: 20 }}
          title="Reset channel curve"
          onClick={() => updateChannelPoints([{ x: 0, y: 0 }, { x: 1, y: 1 }])}
        >
          <RotateCcw size={11} />
        </button>
      </div>

      <svg
        ref={svgRef}
        viewBox="0 0 200 116"
        style={{
          width: '100%',
          height: 116,
          background: '#121214',
          borderRadius: 5,
          border: '1px solid var(--border-card)',
          cursor: 'crosshair',
          display: 'block',
        }}
        onMouseDown={handleSvgMouseDown}
      >
        {/* Grid lines */}
        {[29, 58, 87].map((y) => (
          <line key={`h-${y}`} x1="0" y1={y} x2="200" y2={y} stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
        ))}
        {[50, 100, 150].map((x) => (
          <line key={`v-${x}`} x1={x} y1="0" x2={x} y2="116" stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
        ))}
        {/* Identity diagonal */}
        <line x1="0" y1="116" x2="200" y2="0" stroke="rgba(255,255,255,0.16)" strokeDasharray="3 3" strokeWidth="1" />

        {/* Evaluated Monotone Cubic Spline Curve */}
        <path d={pathD} fill="none" stroke={CHANNEL_COLOR[channel]} strokeWidth="2" />

        {/* Interactive Control Points */}
        {points.map((pt, idx) => (
          <circle
            key={idx}
            cx={pt.x * 200}
            cy={(1 - pt.y) * 116}
            r={4.2}
            fill="#1c1c1e"
            stroke={CHANNEL_COLOR[channel]}
            strokeWidth="1.8"
            style={{ cursor: 'grab' }}
            onMouseDown={(e) => startDragPoint(e, idx)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (idx > 0 && idx < points.length - 1) {
                updateChannelPoints(points.filter((_, i) => i !== idx));
              }
            }}
          />
        ))}
      </svg>
    </div>
  );
}

// ============================================================================
// DaVinci / Lightroom / Photoshop 8-Band HSL Secondary Color Mixer
// ============================================================================
interface HslSecondaryMixerProps {
  hsl?: Partial<HslMixerState>;
  soloBand?: number;
  onChange: (nextHsl: HslMixerState, recordHistory?: boolean) => void;
  onChangeSoloBand: (bandIndex: number | undefined) => void;
}

export function HslSecondaryMixer({
  hsl,
  soloBand,
  onChange,
  onChangeSoloBand,
}: HslSecondaryMixerProps) {
  const [activeBandId, setActiveBandId] = useState<HslBandId>('orange');
  const fullState = useMemo<HslMixerState>(
    () => ({ ...createDefaultHslMixer(), ...(hsl || {}) }),
    [hsl]
  );

  const activeMeta = HSL_BANDS.find((b) => b.id === activeBandId) || HSL_BANDS[1];
  const activeAdj = fullState[activeBandId];
  const isSolo = soloBand === activeMeta.index;
  const hasAny = !isIdentityHslMixer(fullState);

  const patchBand = (patch: Partial<HslBandAdjustment>, record = false) => {
    onChange(
      {
        ...fullState,
        [activeBandId]: { ...activeAdj, ...patch },
      },
      record
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '2px 0 4px' }}>
      {/* 8-Band Perceptual Hue Swatch Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, 1fr)',
          gap: 3,
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border-card)',
          borderRadius: 6,
          padding: 4,
        }}
      >
        {HSL_BANDS.map((band) => {
          const selected = band.id === activeBandId;
          const modified = isBandModified(fullState[band.id]);
          const bandSolo = soloBand === band.index;
          return (
            <button
              key={band.id}
              type="button"
              title={`${band.label} (${band.hint})`}
              onClick={() => {
                setActiveBandId(band.id);
                if (typeof soloBand === 'number' && soloBand >= 0) {
                  onChangeSoloBand(band.index);
                }
              }}
              style={{
                position: 'relative',
                height: 22,
                borderRadius: 4,
                border: selected
                  ? '1.5px solid var(--fcp-blue-bright)'
                  : '1px solid var(--rule-hairline)',
                background: selected ? 'var(--bg-hover)' : 'transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                padding: 0,
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: band.swatch,
                  boxShadow: bandSolo ? `0 0 0 1.5px var(--bg-secondary), 0 0 0 3px ${band.swatch}` : 'none',
                }}
              />
              {modified && (
                <span
                  style={{
                    position: 'absolute',
                    top: 1.5,
                    right: 1.5,
                    width: 4,
                    height: 4,
                    borderRadius: '50%',
                    background: 'var(--fcp-blue-bright)',
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Band Title + Qualifier Highlight Matte + Reset */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: 2,
              background: activeMeta.swatch,
              flexShrink: 0,
            }}
          />
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-primary)' }}>
            {activeMeta.label}
          </span>
          <span
            style={{
              fontSize: 10,
              color: 'var(--ink-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activeMeta.hint}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            className={`anim-preset-chip ${isSolo ? 'active' : ''}`}
            style={{
              padding: '2px 7px',
              fontSize: 10,
              borderColor: isSolo ? 'var(--fcp-blue)' : undefined,
              color: isSolo ? 'var(--fcp-blue-bright)' : undefined,
              background: isSolo ? 'var(--fcp-blue-dim)' : undefined,
            }}
            title="Qualifier Highlight Matte: isolate pixels targeted by this hue band"
            onClick={() => onChangeSoloBand(isSolo ? undefined : activeMeta.index)}
          >
            <Eye size={10} />
            <span>Matte</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            title={
              isBandModified(activeAdj)
                ? `Reset ${activeMeta.label} band`
                : hasAny
                ? 'Reset all 8 HSL bands'
                : 'Reset HSL'
            }
            onClick={() => {
              if (isBandModified(activeAdj)) {
                patchBand({ hue: 0, sat: 0, lum: 0 }, true);
              } else {
                onChange(createDefaultHslMixer(), true);
                onChangeSoloBand(undefined);
              }
            }}
          >
            <RotateCcw size={10.5} />
          </button>
        </div>
      </div>

      {/* Hue / Saturation / Luminance Sliders */}
      <div className="prop-row">
        <span className="prop-label">Hue Shift</span>
        <div className="prop-control">
          <input
            type="range"
            className="studio-range"
            min={-100}
            max={100}
            value={Math.round(activeAdj.hue)}
            title="Double-click to reset Hue Shift"
            onDoubleClick={() => patchBand({ hue: 0 }, true)}
            onChange={(e) => patchBand({ hue: Number(e.target.value) }, false)}
          />
          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
            {activeAdj.hue > 0 ? `+${Math.round(activeAdj.hue * 0.45)}°` : `${Math.round(activeAdj.hue * 0.45)}°`}
          </span>
        </div>
      </div>

      <div className="prop-row">
        <span className="prop-label">Saturation</span>
        <div className="prop-control">
          <input
            type="range"
            className="studio-range"
            min={-100}
            max={100}
            value={Math.round(activeAdj.sat)}
            title="Double-click to reset Saturation"
            onDoubleClick={() => patchBand({ sat: 0 }, true)}
            onChange={(e) => patchBand({ sat: Number(e.target.value) }, false)}
          />
          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
            {activeAdj.sat > 0 ? `+${Math.round(activeAdj.sat)}` : Math.round(activeAdj.sat)}
          </span>
        </div>
      </div>

      <div className="prop-row">
        <span className="prop-label">Luminance</span>
        <div className="prop-control">
          <input
            type="range"
            className="studio-range"
            min={-100}
            max={100}
            value={Math.round(activeAdj.lum)}
            title="Double-click to reset Luminance"
            onDoubleClick={() => patchBand({ lum: 0 }, true)}
            onChange={(e) => patchBand({ lum: Number(e.target.value) }, false)}
          />
          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
            {activeAdj.lum > 0 ? `+${Math.round(activeAdj.lum)}` : Math.round(activeAdj.lum)}
          </span>
        </div>
      </div>
    </div>
  );
}

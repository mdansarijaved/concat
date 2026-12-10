'use client';

import React, { useEffect, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { MediaItem, Sequence } from '../types/editor';
import { sampleLiveHistogram } from '../engine/webgpuCompositor';
import { clamp } from '../utils/timecode';

interface LiveHistogramScopeProps {
  sequence: Sequence;
  currentTime: number;
  mediaMap: Map<string, MediaItem>;
}

export function LiveHistogramScope({
  sequence,
  currentTime,
  mediaMap,
}: LiveHistogramScopeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scope = sampleLiveHistogram(sequence, currentTime, mediaMap);
    const w = canvas.width;
    const h = canvas.height;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#111116';
    ctx.fillRect(0, 0, w, h);

    // Subtle IRE grid lines (25%, 50%, 75%)
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = Math.round(h * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const drawCurve = (bins: number[], fill: string, stroke: string) => {
      const n = bins.length;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w;
        const y = h - bins[i] * (h - 6) - 2;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w;
        const y = h - bins[i] * (h - 6) - 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    };

    ctx.globalCompositeOperation = 'screen';
    drawCurve(scope.red, 'rgba(244, 63, 94, 0.25)', 'rgba(251, 113, 133, 0.85)');
    drawCurve(scope.green, 'rgba(34, 197, 94, 0.24)', 'rgba(74, 222, 128, 0.85)');
    drawCurve(scope.blue, 'rgba(59, 130, 246, 0.26)', 'rgba(96, 165, 250, 0.9)');
    drawCurve(scope.luma, 'rgba(255, 255, 255, 0.08)', 'rgba(235, 235, 245, 0.65)');
    ctx.globalCompositeOperation = 'source-over';
  }, [sequence, currentTime, mediaMap]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
        <span>RGB / Luma Scope</span>
        <span>0 — 100 IRE</span>
      </div>
      <canvas
        ref={canvasRef}
        width={256}
        height={64}
        style={{
          width: '100%',
          height: 64,
          borderRadius: 6,
          border: '1px solid var(--border-subtle)',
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

  // Convert RGB offset back into polar 2D handle coordinates (-1..1)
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

    // Map 2D chromatic vector onto balanced RGB lift/gamma/gain offset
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

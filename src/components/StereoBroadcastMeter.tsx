'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { audioEngine } from '../utils/audioEngine';

interface StereoBroadcastMeterProps {
  isPlaying: boolean;
  muted?: boolean;
  onToggleMute?: () => void;
}

const SEGMENTS = 16;

export function StereoBroadcastMeter({
  isPlaying,
  muted: controlledMuted,
  onToggleMute,
}: StereoBroadcastMeterProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [localMuted, setLocalMuted] = useState(false);
  const muted = controlledMuted ?? localMuted;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let smoothL = 0;
    let smoothR = 0;
    let peakL = 0;
    let peakR = 0;
    let peakHoldL = 0;
    let peakHoldR = 0;

    const draw = () => {
      const { left, right } = audioEngine.getMeterLevels();
      const targetL = muted ? 0 : left;
      const targetR = muted ? 0 : right;

      // Broadcast PPM ballistics: fast attack, smooth release
      smoothL = targetL > smoothL ? smoothL + (targetL - smoothL) * 0.62 : smoothL * 0.84;
      smoothR = targetR > smoothR ? smoothR + (targetR - smoothR) * 0.62 : smoothR * 0.84;

      if (smoothL >= peakL) {
        peakL = smoothL;
        peakHoldL = 28;
      } else if (peakHoldL > 0) {
        peakHoldL--;
      } else {
        peakL = Math.max(0, peakL - 0.018);
      }

      if (smoothR >= peakR) {
        peakR = smoothR;
        peakHoldR = 28;
      } else if (peakHoldR > 0) {
        peakHoldR--;
      } else {
        peakR = Math.max(0, peakR - 0.018);
      }

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const segGap = 1.5;
      const segW = (w - segGap * (SEGMENTS - 1)) / SEGMENTS;
      const barH = 4;
      const ys = [2, 8];
      const vals = [smoothL, smoothR];
      const peaks = [peakL, peakR];

      for (let ch = 0; ch < 2; ch++) {
        const activeCount = Math.round(vals[ch] * SEGMENTS);
        const peakIdx = Math.min(SEGMENTS - 1, Math.floor(peaks[ch] * SEGMENTS));
        const y = ys[ch];

        for (let i = 0; i < SEGMENTS; i++) {
          const x = i * (segW + segGap);
          const frac = (i + 1) / SEGMENTS;
          const color =
            frac > 0.88
              ? '#ff453a'
              : frac > 0.72
              ? '#ffd60a'
              : frac > 0.42
              ? '#30d158'
              : '#28a745';

          if (i < activeCount) {
            ctx.fillStyle = color;
          } else if (peaks[ch] > 0.04 && i === peakIdx) {
            ctx.fillStyle = color;
          } else {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
          }
          ctx.fillRect(x, y, segW, barH);
        }
      }

      if (isPlaying || smoothL > 0.005 || smoothR > 0.005 || peakL > 0.005 || peakR > 0.005) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, muted]);

  const toggleMute = () => {
    if (onToggleMute) {
      onToggleMute();
    } else {
      const next = !localMuted;
      setLocalMuted(next);
      audioEngine.setMasterMuted(next);
    }
  };

  return (
    <div
      className="vu-meter-pill"
      title={muted ? 'Master Audio Muted — Click to unmute' : 'Stereo L/R Broadcast Peak Meter — Click to mute'}
      onClick={toggleMute}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleMute();
        }
      }}
    >
      <span style={{ display: 'inline-flex', color: muted ? 'var(--fcp-red)' : 'var(--ink-muted)' }}>
        {muted ? <VolumeX size={11.5} /> : <Volume2 size={11.5} />}
      </span>
      <canvas
        ref={canvasRef}
        width={68}
        height={14}
        style={{ width: 68, height: 14, display: 'block' }}
      />
    </div>
  );
}

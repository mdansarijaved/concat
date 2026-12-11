'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, X } from 'lucide-react';
import { Sequence, Track } from '../types/editor';
import { audioEngine } from '../utils/audioEngine';
import { clamp } from '../utils/timecode';

interface AudioMixerDrawerProps {
  sequence: Sequence;
  masterMuted: boolean;
  onToggleMasterMute: () => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>, recordHistory?: boolean) => void;
  onClose: () => void;
}

function formatDb(db: number): string {
  if (db <= -35.5) return '-∞';
  const rounded = Number(db.toFixed(1));
  return rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1);
}

function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.03) return 'C';
  const pct = Math.round(Math.abs(pan) * 100);
  return pan < 0 ? `L${pct}` : `R${pct}`;
}

export function AudioMixerDrawer({
  sequence,
  masterMuted,
  onToggleMasterMute,
  onUpdateTrack,
  onClose,
}: AudioMixerDrawerProps) {
  const [masterDb, setMasterDb] = useState<number>(() => audioEngine.getMasterGainDb());
  const [meter, setMeter] = useState<{ left: number; right: number; peakDb: number }>({
    left: 0,
    right: 0,
    peakDb: -Infinity,
  });
  const rafRef = useRef<number | null>(null);

  const mixerTracks = sequence.tracks.filter((t) => t.type === 'audio' || t.type === 'video');
  const anySolo = mixerTracks.some((t) => Boolean(t.solo));

  useEffect(() => {
    let alive = true;
    const tick = () => {
      if (!alive) return;
      const m = audioEngine.getMeterLevels();
      setMeter((prev) => ({
        left: m.left > prev.left ? m.left : prev.left * 0.86,
        right: m.right > prev.right ? m.right : prev.right * 0.86,
        peakDb: m.peakDb,
      }));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      alive = false;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const handleMasterDb = (db: number) => {
    const next = clamp(db, -36, 12);
    setMasterDb(next);
    audioEngine.setMasterGainDb(next);
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        borderBottom: '1px solid var(--border-panel)',
        background: '#0d0d10',
        flexShrink: 0,
      }}
    >
      {/* Fairlight / Premiere Mixer Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: '#131316',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: '#34d399',
            }}
          >
            Audio Track Mixer
          </span>
          <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            {mixerTracks.length} {mixerTracks.length === 1 ? 'bus' : 'buses'} · Stereo Master · Real-Time WebAudio
          </span>
        </div>

        <button
          type="button"
          className="icon-btn"
          style={{ width: 22, height: 22 }}
          title="Close Audio Track Mixer"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      {/* Console Channel Strips */}
      <div
        style={{
          display: 'flex',
          gap: 8,
          padding: '8px 10px',
          overflowX: 'auto',
          alignItems: 'stretch',
        }}
      >
        {mixerTracks.map((track, idx) => {
          const gainDb = track.gainDb ?? 0;
          const pan = track.pan ?? 0;
          const isMuted = Boolean(track.muted) || (anySolo && !track.solo);
          const dbNorm = clamp((gainDb + 36) / 48, 0, 1);
          const trackActivity = isMuted ? 0 : clamp((meter.left + meter.right) * 0.5 * dbNorm, 0, 1);

          return (
            <div
              key={track.id}
              style={{
                width: 112,
                flexShrink: 0,
                background: '#141418',
                border: '1px solid var(--border-subtle)',
                borderRadius: 6,
                padding: '7px 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {/* Track Label & Badge */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '1px 4px',
                    borderRadius: 3,
                    background: track.type === 'audio' ? 'rgba(52, 211, 153, 0.14)' : 'rgba(56, 189, 248, 0.14)',
                    color: track.type === 'audio' ? '#34d399' : '#38bdf8',
                  }}
                >
                  {track.type === 'audio' ? `A${idx + 1}` : `V${idx + 1}`}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 500,
                    color: 'var(--text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={track.name}
                >
                  {track.name}
                </span>
              </div>

              {/* Solo & Mute Console Buttons */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                <button
                  type="button"
                  onClick={() => onUpdateTrack(track.id, { solo: !track.solo }, true)}
                  title="Solo Track (isolate audio bus)"
                  style={{
                    height: 20,
                    borderRadius: 4,
                    border: track.solo ? '1px solid #f59e0b' : '1px solid rgba(255,255,255,0.1)',
                    background: track.solo ? 'rgba(245, 158, 11, 0.22)' : '#1c1c21',
                    color: track.solo ? '#fbbf24' : 'var(--text-muted)',
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  S
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateTrack(track.id, { muted: !track.muted }, true)}
                  title="Mute Track"
                  style={{
                    height: 20,
                    borderRadius: 4,
                    border: track.muted ? '1px solid #ef4444' : '1px solid rgba(255,255,255,0.1)',
                    background: track.muted ? 'rgba(239, 68, 68, 0.22)' : '#1c1c21',
                    color: track.muted ? '#f87171' : 'var(--text-muted)',
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  M
                </button>
              </div>

              {/* Stereo Pan Slider */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)' }}>
                  <span>Pan</span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: Math.abs(pan) > 0.03 ? '#38bdf8' : 'var(--text-secondary)' }}>
                    {formatPan(pan)}
                  </span>
                </div>
                <input
                  type="range"
                  className="studio-range"
                  min={-100}
                  max={100}
                  value={Math.round(pan * 100)}
                  title="Stereo Pan (Double-click for Center)"
                  onDoubleClick={() => onUpdateTrack(track.id, { pan: 0 }, true)}
                  onChange={(e) => onUpdateTrack(track.id, { pan: Number(e.target.value) / 100 }, false)}
                />
              </div>

              {/* Track dB Gain Fader + Level Bar */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)' }}>
                  <span>Gain</span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: gainDb > 0 ? '#f59e0b' : 'var(--text-primary)' }}>
                    {formatDb(gainDb)} dB
                  </span>
                </div>
                <input
                  type="range"
                  className="studio-range"
                  min={-36}
                  max={12}
                  step={0.5}
                  value={gainDb}
                  title="Track Gain dB (Double-click for 0.0 dB unity)"
                  onDoubleClick={() => onUpdateTrack(track.id, { gainDb: 0 }, true)}
                  onChange={(e) => onUpdateTrack(track.id, { gainDb: Number(e.target.value) }, false)}
                />
                {/* Compact Horizontal Peak Meter */}
                <div style={{ height: 4, borderRadius: 2, background: '#09090b', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.round(trackActivity * 100)}%`,
                      height: '100%',
                      background: trackActivity > 0.85 ? '#ef4444' : trackActivity > 0.65 ? '#f59e0b' : '#22c55e',
                      transition: 'width 40ms linear',
                    }}
                  />
                </div>
              </div>
            </div>
          );
        })}

        {/* Dedicated Master Output Bus Strip */}
        <div
          style={{
            marginLeft: 'auto',
            width: 138,
            flexShrink: 0,
            background: '#17171c',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            borderRadius: 6,
            padding: '7px 9px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.05em', color: '#38bdf8' }}>
              MASTER BUS
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 20, height: 20, color: masterMuted ? '#f87171' : '#34d399' }}
              title={masterMuted ? 'Unmute Master Bus' : 'Mute Master Bus'}
              onClick={onToggleMasterMute}
            >
              {masterMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, fontFamily: 'var(--font-mono)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Output</span>
            <span style={{ color: masterDb > 0 ? '#f59e0b' : 'var(--text-primary)' }}>
              {formatDb(masterDb)} dB
            </span>
          </div>

          <input
            type="range"
            className="studio-range"
            min={-36}
            max={12}
            step={0.5}
            value={masterDb}
            title="Master Bus Fader (Double-click for 0.0 dB)"
            onDoubleClick={() => handleMasterDb(0)}
            onChange={(e) => handleMasterDb(Number(e.target.value))}
          />

          {/* Stereo L/R Master PPM Bars */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
            {[
              ['L', meter.left],
              ['R', meter.right],
            ].map(([ch, val]) => {
              const v = masterMuted ? 0 : (val as number);
              return (
                <div key={String(ch)} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontSize: 8.5, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', width: 8 }}>
                    {ch}
                  </span>
                  <div style={{ flex: 1, height: 5, borderRadius: 2, background: '#09090b', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${Math.round(clamp(v, 0, 1) * 100)}%`,
                        height: '100%',
                        background:
                          v > 0.88
                            ? '#ef4444'
                            : v > 0.68
                            ? 'linear-gradient(90deg, #22c55e, #f59e0b)'
                            : '#22c55e',
                      }}
                    />
                  </div>
                </div>
              );
            })}
            <div style={{ fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', textAlign: 'right' }}>
              Peak {Number.isFinite(meter.peakDb) ? `${meter.peakDb.toFixed(1)} dBFS` : '-∞ dBFS'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

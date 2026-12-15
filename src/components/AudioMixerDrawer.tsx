'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  const trackBarRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const masterBarLRef = useRef<HTMLDivElement>(null);
  const masterBarRRef = useRef<HTMLDivElement>(null);
  const masterPeakRef = useRef<HTMLDivElement>(null);
  const smoothTrackRef = useRef<Map<string, number>>(new Map());
  const smoothMasterRef = useRef({ l: 0, r: 0 });
  const masterMutedRef = useRef(masterMuted);
  masterMutedRef.current = masterMuted;

  const mixerTracks = useMemo(
    () => sequence.tracks.filter((t) => t.type === 'audio' || t.type === 'video'),
    [sequence.tracks]
  );
  const mixerTracksRef = useRef(mixerTracks);
  mixerTracksRef.current = mixerTracks;

  // Zero-React-rerender 60fps direct-DOM PPM metering (independent per-track AnalyserNodes!)
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const muted = masterMutedRef.current;
      const tracks = mixerTracksRef.current;
      const anySolo = tracks.some((t) => Boolean(t.solo));

      for (const trk of tracks) {
        const el = trackBarRefs.current.get(trk.id);
        if (!el) continue;
        const trkMuted = muted || Boolean(trk.muted) || (anySolo && !trk.solo);
        const raw = trkMuted ? 0 : audioEngine.getTrackMeterLevel(trk.id);
        const prev = smoothTrackRef.current.get(trk.id) ?? 0;
        const val = raw > prev ? raw : prev * 0.86;
        smoothTrackRef.current.set(trk.id, val);
        const pct = Math.round(clamp(val, 0, 1) * 100);
        el.style.width = `${pct}%`;
        el.style.background =
          val > 0.88 ? '#ff453a' : val > 0.72 ? '#ffd60a' : val > 0.42 ? '#30d158' : '#28a745';
      }

      const m = muted ? { left: 0, right: 0, peakDb: -Infinity } : audioEngine.getMeterLevels();
      const sm = smoothMasterRef.current;
      sm.l = m.left > sm.l ? m.left : sm.l * 0.86;
      sm.r = m.right > sm.r ? m.right : sm.r * 0.86;

      if (masterBarLRef.current) {
        masterBarLRef.current.style.width = `${Math.round(clamp(sm.l, 0, 1) * 100)}%`;
        masterBarLRef.current.style.background =
          sm.l > 0.88
            ? '#ff453a'
            : sm.l > 0.72
            ? 'linear-gradient(90deg, #30d158, #ffd60a)'
            : '#30d158';
      }
      if (masterBarRRef.current) {
        masterBarRRef.current.style.width = `${Math.round(clamp(sm.r, 0, 1) * 100)}%`;
        masterBarRRef.current.style.background =
          sm.r > 0.88
            ? '#ff453a'
            : sm.r > 0.72
            ? 'linear-gradient(90deg, #30d158, #ffd60a)'
            : '#30d158';
      }
      if (masterPeakRef.current) {
        masterPeakRef.current.textContent = `Peak ${
          Number.isFinite(m.peakDb) ? `${m.peakDb.toFixed(1)} dBFS` : '-∞ dBFS'
        }`;
      }

      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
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
        borderBottom: '1px solid var(--rule-hairline)',
        background: 'var(--bg-primary)',
        flexShrink: 0,
      }}
    >
      {/* Mixer Console Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 10px',
          borderBottom: '1px solid var(--rule-hairline)',
          background: 'var(--bg-rail)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--ink-primary)',
            }}
          >
            Audio Mixer
          </span>
          <span style={{ width: 1, height: 11, background: 'var(--rule-hairline)' }} />
          <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
            {mixerTracks.length} {mixerTracks.length === 1 ? 'Bus' : 'Buses'} · Stereo Master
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

          return (
            <div
              key={track.id}
              style={{
                width: 120,
                flexShrink: 0,
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-card)',
                borderRadius: 6,
                padding: '7px 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {/* Track Label & Badge */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <span className={`track-role-badge role-${track.type}`}>
                  {track.type === 'audio' ? `A${idx + 1}` : `V${idx + 1}`}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: 'var(--ink-primary)',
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
                    border: track.solo ? '1px solid var(--fcp-yellow)' : '1px solid var(--border-card)',
                    background: track.solo ? 'var(--fcp-yellow)' : 'var(--bg-primary)',
                    color: track.solo ? '#121213' : 'var(--ink-muted)',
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
                    border: track.muted ? '1px solid var(--fcp-red)' : '1px solid var(--border-card)',
                    background: track.muted ? 'var(--fcp-red)' : 'var(--bg-primary)',
                    color: track.muted ? '#ffffff' : 'var(--ink-muted)',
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
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--ink-muted)' }}>
                  <span>Pan</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: Math.abs(pan) > 0.03 ? 'var(--fcp-blue-bright)' : 'var(--ink-secondary)' }}>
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

              {/* Track dB Gain Fader + Zero-Rerender Live Track Meter */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--ink-muted)' }}>
                  <span>Gain</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: gainDb > 0 ? 'var(--fcp-red)' : 'var(--ink-primary)' }}>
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
                <div style={{ height: 4, borderRadius: 2, background: 'var(--bg-primary)', border: '1px solid var(--rule-soft)', overflow: 'hidden' }}>
                  <div
                    ref={(el) => {
                      if (el) trackBarRefs.current.set(track.id, el);
                      else trackBarRefs.current.delete(track.id);
                    }}
                    style={{ width: '0%', height: '100%', background: '#30d158' }}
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
            width: 150,
            flexShrink: 0,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-card)',
            borderTop: '2px solid var(--fcp-blue)',
            borderRadius: 6,
            padding: '6px 9px 7px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-primary)' }}>
              Master Bus
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 20, height: 20, color: masterMuted ? 'var(--fcp-red)' : 'var(--ink-secondary)' }}
              title={masterMuted ? 'Unmute Master Bus' : 'Mute Master Bus'}
              onClick={onToggleMasterMute}
            >
              {masterMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10 }}>
            <span style={{ color: 'var(--ink-muted)' }}>Out</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: masterDb > 0 ? 'var(--fcp-red)' : 'var(--ink-primary)' }}>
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

          {/* Stereo L/R Master PPM Bars (Zero React Rerenders!) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--ink-muted)', width: 8 }}>L</span>
              <div style={{ flex: 1, height: 5, borderRadius: 2.5, background: 'var(--bg-primary)', border: '1px solid var(--rule-soft)', overflow: 'hidden' }}>
                <div ref={masterBarLRef} style={{ width: '0%', height: '100%', background: '#30d158' }} />
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--ink-muted)', width: 8 }}>R</span>
              <div style={{ flex: 1, height: 5, borderRadius: 2.5, background: 'var(--bg-primary)', border: '1px solid var(--rule-soft)', overflow: 'hidden' }}>
                <div ref={masterBarRRef} style={{ width: '0%', height: '100%', background: '#30d158' }} />
              </div>
            </div>
            <div
              ref={masterPeakRef}
              style={{ fontSize: 9, fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--ink-muted)', textAlign: 'right' }}
            >
              Peak -∞ dBFS
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Diamond, Plus, Trash2, X } from 'lucide-react';
import { AnimatableProp, EasingType, Keyframe, TimelineClip } from '../types/editor';
import {
  evaluateClipEffectIntensity,
  evaluateClipTransform,
  evaluateClipVolume,
  evaluateTrackKeyframes,
  upsertOrRemoveKeyframe,
} from '../engine/keyframes';
import { playbackClock } from '../engine/playbackClock';
import { clamp } from '../utils/timecode';

interface PropMeta {
  prop: AnimatableProp;
  label: string;
  min: number;
  max: number;
  unit: string;
  color: string;
  step: number;
}

const PROP_DEFS: Record<AnimatableProp, PropMeta> = {
  scale: { prop: 'scale', label: 'Scale', min: 10, max: 250, unit: '%', color: '#409cff', step: 1 },
  opacity: { prop: 'opacity', label: 'Opacity', min: 0, max: 100, unit: '%', color: '#e5e5ea', step: 1 },
  rotation: { prop: 'rotation', label: 'Rotation', min: -180, max: 180, unit: '°', color: '#30d158', step: 1 },
  x: { prop: 'x', label: 'Position X', min: -0.5, max: 0.5, unit: '', color: '#ff453a', step: 0.01 },
  y: { prop: 'y', label: 'Position Y', min: -0.5, max: 0.5, unit: '', color: '#ffd60a', step: 0.01 },
  effectIntensity: { prop: 'effectIntensity', label: 'Effect Amount', min: 0, max: 100, unit: '%', color: '#64d2ff', step: 1 },
  volume: { prop: 'volume', label: 'Volume', min: 0, max: 200, unit: '%', color: '#30d158', step: 1 },
};

const EASING_OPTIONS: { id: EasingType; label: string; path: string }[] = [
  { id: 'linear', label: 'Linear', path: 'M 2 12 L 14 2' },
  { id: 'ease-in', label: 'Ease In', path: 'M 2 12 C 10 12 12 10 14 2' },
  { id: 'ease-out', label: 'Ease Out', path: 'M 2 12 C 4 4 6 2 14 2' },
  { id: 'ease-in-out', label: 'Bezier', path: 'M 2 12 C 8 12 8 2 14 2' },
  { id: 'spring', label: 'Spring', path: 'M 2 12 C 5 0 8 5 11 1.5 C 12.5 3 13.3 2 14 2' },
];

interface KeyframeGraphDrawerProps {
  clip: TimelineClip | null;
  currentTime: number;
  onSeek: (time: number) => void;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onCommitDragHistory: () => void;
  onClose: () => void;
}

export function KeyframeGraphDrawer({
  clip,
  currentTime,
  onSeek,
  onUpdateClip,
  onCommitDragHistory,
  onClose,
}: KeyframeGraphDrawerProps) {
  const graphWrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const playheadLineRef = useRef<SVGLineElement>(null);
  const [graphWidth, setGraphWidth] = useState(720);
  const [selectedKfId, setSelectedKfId] = useState<string | null>(null);

  useEffect(() => {
    const el = graphWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width || 720);
      if (w > 120) setGraphWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [clip?.id]);
  const [dragHud, setDragHud] = useState<{ x: number; y: number; text: string } | null>(null);

  const availableProps = useMemo<PropMeta[]>(() => {
    if (!clip) return [];
    if (clip.type === 'video' || clip.type === 'text') {
      return [PROP_DEFS.scale, PROP_DEFS.opacity, PROP_DEFS.rotation, PROP_DEFS.x, PROP_DEFS.y];
    }
    if (clip.type === 'effect') {
      return [PROP_DEFS.effectIntensity];
    }
    return [PROP_DEFS.volume];
  }, [clip]);

  const [activeProp, setActiveProp] = useState<AnimatableProp>('scale');

  // Auto-select first animated property (or default property) whenever clip changes
  useEffect(() => {
    if (!clip || availableProps.length === 0) return;
    const withKeys = availableProps.find((p) => (clip.keyframes?.[p.prop]?.length ?? 0) > 0);
    if (withKeys) {
      setActiveProp(withKeys.prop);
    } else if (!availableProps.some((p) => p.prop === activeProp)) {
      setActiveProp(availableProps[0].prop);
    }
    setSelectedKfId(null);
  }, [clip?.id, availableProps]);

  const meta = PROP_DEFS[activeProp] || PROP_DEFS.scale;
  const keyframes: Keyframe[] = useMemo(() => {
    const list = clip?.keyframes?.[activeProp] || [];
    return [...list].sort((a, b) => a.time - b.time);
  }, [clip?.keyframes, activeProp]);

  const fallbackVal = useMemo(() => {
    if (!clip) return 100;
    if (activeProp === 'effectIntensity') return evaluateClipEffectIntensity(clip, currentTime);
    if (activeProp === 'volume') return evaluateClipVolume(clip, currentTime);
    const tr = evaluateClipTransform(clip, currentTime);
    return tr[activeProp as 'x' | 'y' | 'scale' | 'rotation' | 'opacity'] ?? 100;
  }, [clip, activeProp, currentTime]);

  const selectedKf = keyframes.find((k) => k.id === selectedKfId) || keyframes[keyframes.length - 1] || null;

  const duration = Math.max(0.2, clip?.duration || 1);
  const localTime = clip ? clamp(currentTime - clip.startTime, 0, duration) : 0;

  // Dynamic Y-range that accommodates spring overshoot or custom scale values cleanly
  const [yMin, yMax] = useMemo(() => {
    let lo = meta.min;
    let hi = meta.max;
    for (const k of keyframes) {
      if (k.value < lo) lo = k.value;
      if (k.value > hi) hi = k.value;
    }
    const pad = (hi - lo) * 0.08;
    return [lo - pad, hi + pad];
  }, [meta.min, meta.max, keyframes]);

  const W = graphWidth;
  const H = 124;
  const padL = 42;
  const padR = 16;
  const padT = 12;
  const padB = 18;
  const plotW = Math.max(60, W - padL - padR);
  const plotH = H - padT - padB;

  const timeToX = (t: number) => padL + clamp(t / duration, 0, 1) * plotW;
  const valToY = (v: number) => padT + (1 - clamp((v - yMin) / Math.max(0.0001, yMax - yMin), 0, 1)) * plotH;

  // Sample exact interpolated curve across 140 steps (shows real Spring overshoot, Cubic Bezier, Ease In/Out!)
  const curvePath = useMemo(() => {
    if (!clip) return '';
    const steps = 140;
    let d = '';
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * duration;
      const v = evaluateTrackKeyframes(keyframes, t, fallbackVal);
      const x = timeToX(t);
      const y = valToY(v);
      d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
  }, [clip, duration, keyframes, fallbackVal, yMin, yMax]);

  const formatVal = (v: number) => {
    if (meta.step < 1) return `${v.toFixed(2)}${meta.unit}`;
    return `${Math.round(v)}${meta.unit}`;
  };

  const addKeyframeAt = (tLocal: number, val?: number) => {
    if (!clip) return;
    const targetVal = val ?? evaluateTrackKeyframes(keyframes, tLocal, fallbackVal);
    onUpdateClip(clip.id, (c) => {
      const nextClip = upsertOrRemoveKeyframe(
        c,
        activeProp,
        tLocal,
        Number(targetVal.toFixed(meta.step < 1 ? 3 : 1)),
        'upsert',
        'ease-in-out'
      );
      const created = nextClip.keyframes?.[activeProp]?.find((k) => Math.abs(k.time - tLocal) <= 0.05);
      if (created) setSelectedKfId(created.id);
      return nextClip;
    });
  };

  const deleteKeyframe = (kfId: string) => {
    if (!clip) return;
    onUpdateClip(clip.id, (c) => {
      const nextList = (c.keyframes?.[activeProp] || []).filter((k) => k.id !== kfId);
      const nextKf = { ...(c.keyframes || {}) };
      if (nextList.length === 0) delete nextKf[activeProp];
      else nextKf[activeProp] = nextList;
      return { ...c, keyframes: Object.keys(nextKf).length > 0 ? nextKf : undefined };
    });
    if (selectedKfId === kfId) setSelectedKfId(null);
  };

  const setKeyframeEasing = (kfId: string, easing: EasingType) => {
    if (!clip) return;
    onUpdateClip(clip.id, (c) => {
      const list = (c.keyframes?.[activeProp] || []).map((k) =>
        k.id === kfId ? { ...k, easing } : k
      );
      return { ...c, keyframes: { ...(c.keyframes || {}), [activeProp]: list } };
    });
  };

  const clientToGraph = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { t: 0, v: fallbackVal };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * W;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * H;
    const t = clamp(((sx - padL) / plotW) * duration, 0, duration);
    const normY = 1 - clamp((sy - padT) / plotH, 0, 1);
    const v = clamp(yMin + normY * (yMax - yMin), meta.min, meta.max);
    return { t, v };
  };

  const startDragKeyframe = (e: React.MouseEvent, kf: Keyframe) => {
    if (!clip) return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedKfId(kf.id);
    onCommitDragHistory();

    const clipId = clip.id;
    const onMove = (ev: MouseEvent) => {
      const { t, v } = clientToGraph(ev.clientX, ev.clientY);
      const snappedT = Number(t.toFixed(3));
      const snappedV = Number(v.toFixed(meta.step < 1 ? 3 : 1));
      setDragHud({
        x: ev.clientX,
        y: ev.clientY - 30,
        text: `${snappedT.toFixed(2)}s · ${formatVal(snappedV)}`,
      });
      onUpdateClip(
        clipId,
        (c) => {
          const list = [...(c.keyframes?.[activeProp] || [])]
            .map((k) => (k.id === kf.id ? { ...k, time: snappedT, value: snappedV } : k))
            .sort((a, b) => a.time - b.time);
          return { ...c, keyframes: { ...(c.keyframes || {}), [activeProp]: list } };
        },
        false
      );
      onSeek(clip.startTime + snappedT);
    };

    const onUp = () => {
      setDragHud(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleSvgMouseDown = (e: React.MouseEvent) => {
    if (!clip) return;
    const { t } = clientToGraph(e.clientX, e.clientY);
    onSeek(clip.startTime + t);
  };

  const handleSvgDoubleClick = (e: React.MouseEvent) => {
    if (!clip) return;
    const { t, v } = clientToGraph(e.clientX, e.clientY);
    addKeyframeAt(t, v);
    onSeek(clip.startTime + t);
  };

  const playheadX = timeToX(localTime);

  // Zero-React-rerender 60fps SVG playhead line synced straight to playbackClock!
  const clipStartRef = useRef(clip?.startTime ?? 0);
  const durationRef = useRef(duration);
  clipStartRef.current = clip?.startTime ?? 0;
  durationRef.current = duration;

  useEffect(() => {
    const unsub = playbackClock.subscribeFrame((globalT) => {
      const el = playheadLineRef.current;
      if (!el) return;
      const lt = clamp(globalT - clipStartRef.current, 0, durationRef.current);
      const x = padL + clamp(lt / durationRef.current, 0, 1) * plotW;
      const xs = x.toFixed(1);
      el.setAttribute('x1', xs);
      el.setAttribute('x2', xs);
    });
    return unsub;
  }, [padL, plotW]);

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
      {/* Graph Editor Studio Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 10px',
          borderBottom: '1px solid var(--rule-hairline)',
          background: 'var(--bg-rail)',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--ink-primary)',
            }}
          >
            Video Animation
          </span>
          <span style={{ width: 1, height: 11, background: 'var(--rule-hairline)' }} />
          {clip ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--ink-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {clip.name}
              <span style={{ color: 'var(--ink-muted)', marginLeft: 6, fontSize: 10.5, fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                ({keyframes.length} {keyframes.length === 1 ? 'key' : 'keys'})
              </span>
            </span>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
              Select a clip to edit animation curves
            </span>
          )}
        </div>

        {/* Easing Curve Presets for Selected Keyframe */}
        {clip && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 10.5, color: 'var(--ink-muted)', marginRight: 2 }}>
              Easing
            </span>
            {EASING_OPTIONS.map((opt) => {
              const active = selectedKf?.easing === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!selectedKf}
                  className={`anim-preset-chip ${active ? 'active' : ''}`}
                  style={{
                    padding: '2px 7px',
                    fontSize: 10.5,
                    opacity: selectedKf ? 1 : 0.42,
                  }}
                  title={`Set incoming segment easing to ${opt.label}`}
                  onClick={() => selectedKf && setKeyframeEasing(selectedKf.id, opt.id)}
                >
                  <svg width="13" height="11" viewBox="0 0 16 14" style={{ flexShrink: 0, color: active ? 'var(--fcp-blue-bright)' : 'currentColor' }}>
                    <path d={opt.path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                  <span>{opt.label}</span>
                </button>
              );
            })}

            <div className="toolbar-sep" style={{ height: 14, margin: '0 2px' }} />

            <button
              type="button"
              className="anim-preset-chip"
              style={{ padding: '2px 8px', fontSize: 10.5 }}
              title="Insert keyframe at current playhead (or double-click curve)"
              onClick={() => addKeyframeAt(localTime)}
            >
              <Plus size={10.5} />
              <span>Add Keyframe</span>
            </button>

            <button
              type="button"
              className="icon-btn"
              style={{ width: 22, height: 22 }}
              disabled={!selectedKf}
              title="Delete selected keyframe"
              onClick={() => selectedKf && deleteKeyframe(selectedKf.id)}
            >
              <Trash2 size={11.5} />
            </button>
          </div>
        )}

        <button
          type="button"
          className="icon-btn"
          style={{ width: 22, height: 22 }}
          title="Close Graph Editor"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      {/* Main Split: Channel List + Interactive SVG Curve */}
      {clip && (
        <div style={{ display: 'flex', height: 132 }}>
          <div
            style={{
              width: 152,
              borderRight: '1px solid var(--rule-hairline)',
              padding: '6px 6px',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              overflowY: 'auto',
              background: 'var(--bg-secondary)',
            }}
          >
            {availableProps.map((p) => {
              const count = clip.keyframes?.[p.prop]?.length ?? 0;
              const isSelected = p.prop === activeProp;
              return (
                <button
                  key={p.prop}
                  type="button"
                  onClick={() => {
                    setActiveProp(p.prop);
                    setSelectedKfId(null);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '5px 8px',
                    borderRadius: 5,
                    border: 'none',
                    background: isSelected ? 'var(--fcp-blue-dim)' : 'transparent',
                    color: isSelected ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                    fontSize: 11,
                    fontWeight: isSelected ? 600 : 500,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: p.color,
                        opacity: count > 0 || isSelected ? 1 : 0.4,
                      }}
                    />
                    {p.label}
                  </span>
                  {count > 0 && (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 2,
                        fontSize: 10,
                        color: 'var(--fcp-yellow)',
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      <Diamond size={8} fill="currentColor" />
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div
            ref={graphWrapRef}
            style={{
              flex: 1,
              position: 'relative',
              overflow: 'hidden',
              padding: '4px 6px',
              background: '#121214',
            }}
          >
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              style={{
                width: '100%',
                height: '100%',
                display: 'block',
                cursor: 'crosshair',
                userSelect: 'none',
              }}
              onMouseDown={handleSvgMouseDown}
              onDoubleClick={handleSvgDoubleClick}
            >
              {/* Horizontal Value Grid & Labels */}
              {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                const y = padT + f * plotH;
                const val = yMax - f * (yMax - yMin);
                return (
                  <g key={`h-${f}`}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={W - padR}
                      y2={y}
                      stroke="rgba(255, 255, 255, 0.07)"
                      strokeWidth="1"
                    />
                    {(f === 0 || f === 0.5 || f === 1) && (
                      <text
                        x={padL - 5}
                        y={y + 3}
                        fill="rgba(235, 235, 245, 0.52)"
                        fontSize="8.5"
                        textAnchor="end"
                        fontFamily="var(--font-mono), monospace"
                      >
                        {formatVal(val)}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Vertical Time Grid */}
              {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                const x = padL + f * plotW;
                const t = f * duration;
                return (
                  <g key={`v-${f}`}>
                    <line
                      x1={x}
                      y1={padT}
                      x2={x}
                      y2={H - padB}
                      stroke="rgba(255, 255, 255, 0.06)"
                      strokeWidth="1"
                    />
                    <text
                      x={x}
                      y={H - 4}
                      fill="rgba(235, 235, 245, 0.45)"
                      fontSize="8.5"
                      textAnchor="middle"
                      fontFamily="var(--font-mono), monospace"
                    >
                      {t.toFixed(1)}s
                    </text>
                  </g>
                );
              })}

              {/* Evaluated Interpolation Curve */}
              <path
                d={curvePath}
                fill="none"
                stroke={meta.color}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />

              {/* Live 60fps Direct-DOM Playhead Indicator */}
              <line
                ref={playheadLineRef}
                x1={playheadX}
                y1={padT - 4}
                x2={playheadX}
                y2={H - padB}
                stroke="#f2f2f7"
                strokeWidth="1.2"
                strokeDasharray="3 2"
                vectorEffect="non-scaling-stroke"
              />

              {/* Interactive Keyframe Diamonds */}
              {keyframes.map((kf) => {
                const cx = timeToX(kf.time);
                const cy = valToY(kf.value);
                const isSel = selectedKf?.id === kf.id;
                return (
                  <g
                    key={kf.id}
                    transform={`translate(${cx}, ${cy})`}
                    style={{ cursor: 'grab' }}
                    onMouseDown={(e) => startDragKeyframe(e, kf)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      deleteKeyframe(kf.id);
                    }}
                  >
                    <circle r="10" fill="transparent" />
                    <polygon
                      points="0,-5.5 5.5,0 0,5.5 -5.5,0"
                      fill={isSel ? '#f5c518' : '#1c1c1e'}
                      stroke={isSel ? '#ffffff' : meta.color}
                      strokeWidth={isSel ? '1.8' : '1.6'}
                    />
                  </g>
                );
              })}
            </svg>

            {keyframes.length === 0 && (
              <div
                style={{
                  position: 'absolute',
                  right: 14,
                  top: 8,
                  fontSize: 10.5,
                  color: '#8e8e93',
                  pointerEvents: 'none',
                }}
              >
                Double-click anywhere on the graph to add keyframes
              </div>
            )}
          </div>
        </div>
      )}

      {dragHud && (
        <div
          className="timeline-drag-hud"
          style={{ position: 'fixed', left: dragHud.x, top: dragHud.y, zIndex: 9999 }}
        >
          {dragHud.text}
        </div>
      )}
    </div>
  );
}

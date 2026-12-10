'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Frame,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
} from 'lucide-react';
import { MediaItem, Sequence, TimelineClip } from '../types/editor';
import { measureTextClipBox, renderCompositeFrame, TextBoxMetrics } from '../utils/compositor';
import { mediaCache } from '../utils/mediaLoader';
import { clamp, formatTimecode, parseTimecode } from '../utils/timecode';

interface PreviewPanelProps {
  sequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  selectedClip: TimelineClip | null;
  safeGuides: boolean;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSelectClip: (clipId: string | null) => void;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onCommitDragHistory: () => void;
  onSetSequenceFormat: (width: number, height: number, fps?: number) => void;
  onToggleSafeGuides: () => void;
}

type QualityMode = 'Full' | 'Half' | 'Quarter';

const QUALITY_SCALE: Record<QualityMode, number> = {
  Full: 1,
  Half: 0.65,
  Quarter: 0.4,
};

export function PreviewPanel({
  sequence,
  mediaMap,
  currentTime,
  totalDuration,
  isPlaying,
  selectedClip,
  safeGuides,
  onTogglePlay,
  onSeek,
  onSelectClip,
  onUpdateClip,
  onCommitDragHistory,
  onSetSequenceFormat,
  onToggleSafeGuides,
}: PreviewPanelProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [stageSize, setStageSize] = useState({ width: 640, height: 360 });
  const [quality, setQuality] = useState<QualityMode>('Half');
  const [openMenu, setOpenMenu] = useState<'res' | 'guides' | 'aspect' | 'quality' | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mediaRevision, setMediaRevision] = useState(0);
  const [timeInput, setTimeInput] = useState(() => formatTimecode(currentTime, sequence.fps));
  const [isEditingTime, setIsEditingTime] = useState(false);
  const [inlineEditingText, setInlineEditingText] = useState(false);
  const [snapGuide, setSnapGuide] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });
  const [textMetrics, setTextMetrics] = useState<TextBoxMetrics | null>(null);

  // Sync timecode box when not actively typing
  useEffect(() => {
    if (!isEditingTime) {
      setTimeInput(formatTimecode(currentTime, sequence.fps));
    }
  }, [currentTime, sequence.fps, isEditingTime]);

  // Trigger re-render when media assets finish loading or fonts finish loading
  useEffect(() => {
    const unsub = mediaCache.subscribe(() => setMediaRevision((r) => r + 1));
    if (typeof document !== 'undefined' && document.fonts) {
      document.fonts.ready.then(() => setMediaRevision((r) => r + 1));
    }
    return unsub;
  }, []);

  // Measure available stage container
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Close menus on outside click
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Compute exact fitted display rectangle for the canvas
  const displayBox = useMemo(() => {
    const aspect = sequence.width / Math.max(1, sequence.height);
    const padW = Math.max(120, stageSize.width - 40);
    const padH = Math.max(100, stageSize.height - 28);
    let w = padW;
    let h = w / aspect;
    if (h > padH) {
      h = padH;
      w = h * aspect;
    }
    return {
      width: Math.max(160, Math.round(w)),
      height: Math.max(90, Math.round(h)),
    };
  }, [stageSize, sequence.width, sequence.height]);

  // Determine whether selected text clip is visible at playhead
  const activeSelectedTextClip = useMemo(() => {
    if (!selectedClip || selectedClip.type !== 'text' || selectedClip.disabled) return null;
    const track = sequence.tracks.find((t) => t.id === selectedClip.trackId);
    if (track?.hidden) return null;
    if (
      currentTime >= selectedClip.startTime &&
      currentTime <= selectedClip.startTime + selectedClip.duration
    ) {
      return selectedClip;
    }
    return null;
  }, [selectedClip, sequence.tracks, currentTime]);

  // Render composite frame to canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const q = QUALITY_SCALE[quality];
    const renderW = Math.max(320, Math.round(displayBox.width * dpr * q));
    const renderH = Math.max(180, Math.round(displayBox.height * dpr * q));

    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }

    renderCompositeFrame(ctx, renderW, renderH, sequence, currentTime, mediaMap, {
      isPlaying,
      safeGuides,
    });

    if (activeSelectedTextClip) {
      const m = measureTextClipBox(ctx, activeSelectedTextClip, displayBox.width, displayBox.height);
      setTextMetrics(m);
    } else {
      setTextMetrics(null);
    }
  }, [
    sequence,
    currentTime,
    mediaMap,
    displayBox.width,
    displayBox.height,
    quality,
    isPlaying,
    safeGuides,
    mediaRevision,
    activeSelectedTextClip,
  ]);

  // Direct Canvas Hit-Test for selecting visible text clips
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    setInlineEditingText(false);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
    const textClips = sequence.clips.filter(
      (c) =>
        c.type === 'text' &&
        !c.disabled &&
        visibleTrackIds.has(c.trackId) &&
        currentTime >= c.startTime &&
        currentTime <= c.startTime + c.duration
    );

    for (const clip of textClips) {
      const m = measureTextClipBox(ctx, clip, displayBox.width, displayBox.height);
      if (
        Math.abs(clickX - m.centerX) <= m.width / 2 + 8 &&
        Math.abs(clickY - m.centerY) <= m.height / 2 + 8
      ) {
        onSelectClip(clip.id);
        return;
      }
    }
  };

  // Drag to move caption box
  const startMoveOverlay = (e: React.MouseEvent) => {
    if (!activeSelectedTextClip || inlineEditingText) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const startX = e.clientX;
    const startY = e.clientY;
    const baseTr = activeSelectedTextClip.transform || {
      x: 0,
      y: 0.37,
      scale: 69,
      rotation: 0,
      opacity: 100,
    };

    const onMove = (ev: MouseEvent) => {
      const dx = (ev.clientX - startX) / displayBox.width;
      const dy = (ev.clientY - startY) / displayBox.height;
      let nextX = clamp(baseTr.x + dx, -0.48, 0.48);
      let nextY = clamp(baseTr.y + dy, -0.48, 0.48);

      const snapV = Math.abs(nextX) < 0.018;
      const snapH = Math.abs(nextY) < 0.018;
      if (snapV) nextX = 0;
      if (snapH) nextY = 0;
      setSnapGuide({ v: snapV, h: snapH });

      onUpdateClip(
        activeSelectedTextClip.id,
        (c) => ({ ...c, transform: { ...baseTr, x: nextX, y: nextY } }),
        false
      );
    };

    const onUp = () => {
      setSnapGuide({ v: false, h: false });
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Drag corner/edge handle to resize caption scale
  const startResizeOverlay = (e: React.MouseEvent, signX: number, signY: number) => {
    if (!activeSelectedTextClip || !textMetrics) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const startX = e.clientX;
    const startY = e.clientY;
    const baseTr = activeSelectedTextClip.transform || {
      x: 0,
      y: 0.37,
      scale: 69,
      rotation: 0,
      opacity: 100,
    };

    const onMove = (ev: MouseEvent) => {
      const dx = (ev.clientX - startX) * (signX || 0);
      const dy = (ev.clientY - startY) * (signY || 0);
      const delta = (dx + dy) / 2.2;
      const nextScale = clamp(Math.round(baseTr.scale + delta), 18, 250);
      onUpdateClip(
        activeSelectedTextClip.id,
        (c) => ({ ...c, transform: { ...baseTr, scale: nextScale } }),
        false
      );
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Drag top knob to rotate caption
  const startRotateOverlay = (e: React.MouseEvent) => {
    if (!activeSelectedTextClip || !textMetrics || !canvasRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const rect = canvasRef.current.getBoundingClientRect();
    const cx = rect.left + textMetrics.centerX;
    const cy = rect.top + textMetrics.centerY;
    const baseTr = activeSelectedTextClip.transform || {
      x: 0,
      y: 0.37,
      scale: 69,
      rotation: 0,
      opacity: 100,
    };

    const onMove = (ev: MouseEvent) => {
      const angleRad = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      let deg = Math.round((angleRad * 180) / Math.PI + 90);
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;
      // Soft snap to cardinal angles
      for (const snapDeg of [-90, -45, 0, 45, 90]) {
        if (Math.abs(deg - snapDeg) <= 3) {
          deg = snapDeg;
          break;
        }
      }
      onUpdateClip(
        activeSelectedTextClip.id,
        (c) => ({ ...c, transform: { ...baseTr, rotation: deg } }),
        false
      );
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleFullscreen = () => {
    if (!panelRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      panelRef.current.requestFullscreen().catch(() => {});
    }
  };

  const frameStep = 1 / sequence.fps;

  return (
    <section className="studio-panel preview-panel" ref={panelRef}>
      {/* Top Preview Header */}
      <div className="preview-header">
        <span className="preview-label">Preview</span>

        {/* Center Resolution & FPS Dropdown */}
        <div className="preview-res-wrap">
          <button
            className="preview-res-btn"
            onClick={() => setOpenMenu(openMenu === 'res' ? null : 'res')}
            title="Change sequence resolution & frame rate"
          >
            {sequence.width} × {sequence.height} · {sequence.fps} fps
          </button>
          {openMenu === 'res' && (
            <div className="dropdown-menu" style={{ left: '50%', transform: 'translateX(-50%)', minWidth: 196 }}>
              {(
                [
                  [3840, 2160, '4K UHD (16:9)'],
                  [1920, 1080, 'Full HD (16:9)'],
                  [1080, 1920, 'Vertical Reel (9:16)'],
                  [1080, 1080, 'Square Post (1:1)'],
                  [1080, 1350, 'Portrait Feed (4:5)'],
                ] as const
              ).map(([w, h, label]) => (
                <button
                  key={label}
                  className="dropdown-item"
                  onClick={() => {
                    onSetSequenceFormat(w, h);
                    setOpenMenu(null);
                  }}
                >
                  <span>{label}</span>
                  <span className="dropdown-shortcut">
                    {w}×{h}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Framing / Guides Toggle */}
        <div style={{ position: 'relative' }}>
          <button
            className="compact-select-btn"
            style={{ background: 'transparent', border: 'none' }}
            onClick={() => setOpenMenu(openMenu === 'guides' ? null : 'guides')}
            title="Preview Overlay Guides"
          >
            <Frame size={14} />
            <ChevronDown size={11} />
          </button>
          {openMenu === 'guides' && (
            <div className="dropdown-menu align-right" style={{ minWidth: 168 }}>
              <button
                className="dropdown-item"
                onClick={() => {
                  onToggleSafeGuides();
                  setOpenMenu(null);
                }}
              >
                <span>Title Safe Guides</span>
                <span style={{ color: safeGuides ? '#a89bff' : 'var(--text-muted)', fontSize: 10 }}>
                  {safeGuides ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Center Video Monitor Stage */}
      <div className="preview-stage" ref={stageRef}>
        <div
          className="preview-canvas-shell"
          style={{ width: displayBox.width, height: displayBox.height }}
        >
          <canvas
            ref={canvasRef}
            className="preview-canvas"
            onClick={handleCanvasClick}
          />

          {/* Center Magnetic Snap Guides */}
          {snapGuide.v && <div className="snap-guide-v" />}
          {snapGuide.h && <div className="snap-guide-h" />}

          {/* Interactive Purple Transform Box around Selected Active Caption */}
          {activeSelectedTextClip && textMetrics && (
            <div
              className="transform-overlay-box"
              style={{
                left: textMetrics.centerX - textMetrics.width / 2,
                top: textMetrics.centerY - textMetrics.height / 2,
                width: textMetrics.width,
                height: textMetrics.height,
                transform: `rotate(${textMetrics.rotation}deg)`,
              }}
              onMouseDown={startMoveOverlay}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setInlineEditingText(true);
              }}
              title="Drag to move · Drag handles to scale · Double-click to edit caption"
            >
              {/* Top Rotation Stem + Handle */}
              <div className="transform-rotate-stem" />
              <div
                className="transform-rotate-knob"
                onMouseDown={startRotateOverlay}
                title="Drag to rotate"
              />

              {/* 8 Resize Handles */}
              {(
                [
                  ['0%', '0%', -1, -1, 'nwse-resize'],
                  ['50%', '0%', 0, -1, 'ns-resize'],
                  ['100%', '0%', 1, -1, 'nesw-resize'],
                  ['100%', '50%', 1, 0, 'ew-resize'],
                  ['100%', '100%', 1, 1, 'nwse-resize'],
                  ['50%', '100%', 0, 1, 'ns-resize'],
                  ['0%', '100%', -1, 1, 'nesw-resize'],
                  ['0%', '50%', -1, 0, 'ew-resize'],
                ] as const
              ).map(([left, top, sx, sy, cursor], i) => (
                <div
                  key={i}
                  className="transform-handle"
                  style={{ left, top, cursor }}
                  onMouseDown={(e) => startResizeOverlay(e, sx, sy)}
                />
              ))}

              {/* Signature Purple Scale & Rotation Pill Badge ("69% · 0°") */}
              <div className="transform-badge-pill">
                {Math.round(textMetrics.scale)}% · {Math.round(textMetrics.rotation)}°
              </div>
            </div>
          )}

          {/* Inline Double-Click Text Editor */}
          {inlineEditingText && activeSelectedTextClip && textMetrics && (
            <input
              className="inline-caption-editor"
              autoFocus
              value={activeSelectedTextClip.text ?? activeSelectedTextClip.name}
              style={{
                left: textMetrics.centerX,
                top: textMetrics.centerY,
                transform: 'translate(-50%, -50%)',
                width: Math.max(200, textMetrics.width + 40),
              }}
              onChange={(e) => {
                const val = e.target.value;
                onUpdateClip(activeSelectedTextClip.id, (c) => ({
                  ...c,
                  text: val,
                  name: val || 'Text',
                }));
              }}
              onBlur={() => setInlineEditingText(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  setInlineEditingText(false);
                }
              }}
            />
          )}
        </div>
      </div>

      {/* Bottom Playback Transport Controls */}
      <div className="preview-transport">
        {/* Left: Current Timecode + Total Duration */}
        <div className="timecode-group">
          <input
            className="timecode-box"
            value={timeInput}
            aria-label="Current timecode"
            onFocus={() => setIsEditingTime(true)}
            onChange={(e) => setTimeInput(e.target.value)}
            onBlur={() => {
              setIsEditingTime(false);
              const parsed = parseTimecode(timeInput, sequence.fps);
              if (parsed !== null) {
                onSeek(clamp(parsed, 0, Math.max(totalDuration, 35)));
              } else {
                setTimeInput(formatTimecode(currentTime, sequence.fps));
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          <span className="timecode-total">
            / {formatTimecode(totalDuration, sequence.fps)}
          </span>
        </div>

        {/* Center: Jump / Step / Play-Pause */}
        <div className="transport-controls">
          <button
            className="transport-btn"
            title="Jump to Start (Home)"
            onClick={() => onSeek(0)}
          >
            <SkipBack size={14} />
          </button>
          <button
            className="transport-btn"
            title="Previous Frame (←)"
            onClick={() => onSeek(Math.max(0, currentTime - frameStep))}
          >
            <StepBack size={14} />
          </button>
          <button
            className="transport-btn play-main"
            title="Play / Pause (Space)"
            onClick={onTogglePlay}
          >
            {isPlaying ? (
              <Pause size={16} fill="currentColor" />
            ) : (
              <Play size={16} fill="currentColor" style={{ marginLeft: 1 }} />
            )}
          </button>
          <button
            className="transport-btn"
            title="Next Frame (→)"
            onClick={() => onSeek(currentTime + frameStep)}
          >
            <StepForward size={14} />
          </button>
          <button
            className="transport-btn"
            title="Jump to End (End)"
            onClick={() => onSeek(totalDuration)}
          >
            <SkipForward size={14} />
          </button>
        </div>

        {/* Right: Aspect Ratio, Quality ("Half"), Fullscreen */}
        <div className="preview-right-controls">
          <div style={{ position: 'relative' }}>
            <button
              className="compact-select-btn"
              title="Aspect Ratio"
              onClick={() => setOpenMenu(openMenu === 'aspect' ? null : 'aspect')}
            >
              <Monitor size={12} />
              <ChevronDown size={11} />
            </button>
            {openMenu === 'aspect' && (
              <div className="dropdown-menu align-right" style={{ bottom: 'calc(100% + 4px)', top: 'auto', minWidth: 150 }}>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetSequenceFormat(3840, 2160);
                    setOpenMenu(null);
                  }}
                >
                  <span>16:9 Widescreen</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetSequenceFormat(1080, 1920);
                    setOpenMenu(null);
                  }}
                >
                  <span>9:16 Vertical</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetSequenceFormat(1080, 1080);
                    setOpenMenu(null);
                  }}
                >
                  <span>1:1 Square</span>
                </button>
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button
              className="compact-select-btn"
              title="Preview Playback Quality"
              onClick={() => setOpenMenu(openMenu === 'quality' ? null : 'quality')}
            >
              <span>{quality}</span>
              <ChevronDown size={11} />
            </button>
            {openMenu === 'quality' && (
              <div className="dropdown-menu align-right" style={{ bottom: 'calc(100% + 4px)', top: 'auto', minWidth: 112 }}>
                {(['Full', 'Half', 'Quarter'] as QualityMode[]).map((q) => (
                  <button
                    key={q}
                    className="dropdown-item"
                    onClick={() => {
                      setQuality(q);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{q}</span>
                    {quality === q && <span style={{ color: '#a89bff', fontSize: 10 }}>●</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            className="transport-btn"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Preview'}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>
    </section>
  );
}

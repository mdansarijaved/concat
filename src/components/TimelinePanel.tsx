'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Film,
  Flag,
  Hand,
  Layers,
  Link2,
  List,
  Lock,
  Magnet,
  Maximize2,
  Minus,
  Plus,
  Redo2,
  Scissors,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DragPayload,
  EffectPresetId,
  MediaItem,
  Sequence,
  TimelineClip,
  Track,
  TrackType,
} from '../types/editor';
import { clamp, formatRulerTime, formatTimecode } from '../utils/timecode';

interface TimelinePanelProps {
  sequences: Sequence[];
  activeSequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  currentTime: number;
  totalDuration: number;
  selectedClipIds: string[];
  zoom: number; // pixels per second
  snapping: boolean;
  masterMuted: boolean;
  canUndo: boolean;
  canRedo: boolean;
  height: number;
  onSeek: (time: number) => void;
  onSelectClips: (ids: string[]) => void;
  onSelectSequence: (seqId: string) => void;
  onAddSequence: () => void;
  onAddTrack: (type: TrackType) => void;
  onToggleTrackProp: (trackId: string, prop: 'locked' | 'hidden' | 'muted') => void;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onCommitDragHistory: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtTime: (time: number, clipId?: string) => void;
  onDeleteClips: (ids: string[]) => void;
  onDuplicateClips: (ids: string[]) => void;
  onToggleSnapping: () => void;
  onToggleMasterMute: () => void;
  onQuickAddText: () => void;
  onSetZoom: (zoom: number) => void;
  onFitTimeline: () => void;
  onDropLibraryItem: (payload: DragPayload, dropTime: number, trackId?: string) => void;
}

type ToolMode = 'select' | 'blade' | 'hand';
type TrackDensity = 'compact' | 'standard' | 'expanded';

const TRACK_HEIGHTS: Record<TrackDensity, Record<TrackType, number>> = {
  compact: { text: 36, effect: 36, video: 62, audio: 38 },
  standard: { text: 44, effect: 44, video: 78, audio: 48 },
  expanded: { text: 54, effect: 54, video: 98, audio: 62 },
};

export function TimelinePanel({
  sequences,
  activeSequence,
  mediaMap,
  currentTime,
  totalDuration,
  selectedClipIds,
  zoom,
  snapping,
  masterMuted,
  canUndo,
  canRedo,
  height,
  onSeek,
  onSelectClips,
  onSelectSequence,
  onAddSequence,
  onAddTrack,
  onToggleTrackProp,
  onUpdateClip,
  onCommitDragHistory,
  onUndo,
  onRedo,
  onSplitAtTime,
  onDeleteClips,
  onDuplicateClips,
  onToggleSnapping,
  onToggleMasterMute,
  onQuickAddText,
  onSetZoom,
  onFitTimeline,
  onDropLibraryItem,
}: TimelinePanelProps) {
  const lanesViewportRef = useRef<HTMLDivElement>(null);
  const headersScrollRef = useRef<HTMLDivElement>(null);

  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [rippleMode, setRippleMode] = useState(false);
  const [density, setDensity] = useState<TrackDensity>('standard');
  const [markers, setMarkers] = useState<number[]>([]);
  const [snapLineTime, setSnapLineTime] = useState<number | null>(null);
  const [openMenu, setOpenMenu] = useState<'addTrack' | 'density' | 'markers' | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; clipId: string } | null>(
    null
  );

  const timelineSeconds = Math.max(40, Math.ceil(totalDuration + 18));
  const canvasWidth = Math.max(1180, Math.round(timelineSeconds * zoom));

  const majorStepSec = useMemo(() => {
    if (zoom >= 85) return 1;
    if (zoom >= 50) return 2;
    if (zoom >= 22) return 5;
    return 10;
  }, [zoom]);

  const rulerTicks = useMemo(() => {
    const arr: number[] = [];
    for (let t = 0; t <= timelineSeconds; t += majorStepSec) {
      arr.push(t);
    }
    return arr;
  }, [timelineSeconds, majorStepSec]);

  const handleLanesScroll = () => {
    if (lanesViewportRef.current && headersScrollRef.current) {
      headersScrollRef.current.scrollTop = lanesViewportRef.current.scrollTop;
    }
  };

  const clientXToTime = (clientX: number): number => {
    const vp = lanesViewportRef.current;
    if (!vp) return 0;
    const rect = vp.getBoundingClientRect();
    const x = clientX - rect.left + vp.scrollLeft;
    return Math.max(0, x / zoom);
  };

  const findSnapTime = (rawTime: number, ignoreClipId: string): { time: number; snapped: boolean } => {
    if (!snapping) return { time: Math.max(0, rawTime), snapped: false };
    const thresholdSec = 8 / zoom;
    const targets = [0, currentTime, ...markers];
    for (const c of activeSequence.clips) {
      if (c.id === ignoreClipId) continue;
      targets.push(c.startTime, c.startTime + c.duration);
    }
    let best = rawTime;
    let bestDist = thresholdSec;
    let didSnap = false;
    for (const target of targets) {
      const dist = Math.abs(rawTime - target);
      if (dist <= bestDist) {
        bestDist = dist;
        best = target;
        didSnap = true;
      }
    }
    return { time: Math.max(0, best), snapped: didSnap };
  };

  // Ruler scrubbing
  const startScrubRuler = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu(null);
    onSeek(clientXToTime(e.clientX));
    const onMove = (ev: MouseEvent) => {
      onSeek(clientXToTime(ev.clientX));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Hand tool panning
  const startHandPan = (e: React.MouseEvent) => {
    if (toolMode !== 'hand' || !lanesViewportRef.current) return;
    const vp = lanesViewportRef.current;
    const startX = e.clientX;
    const startScroll = vp.scrollLeft;
    const onMove = (ev: MouseEvent) => {
      vp.scrollLeft = startScroll - (ev.clientX - startX);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Move clip horizontally (and across compatible tracks)
  const startMoveClip = (e: React.MouseEvent, clip: TimelineClip, track: Track) => {
    e.stopPropagation();
    setContextMenu(null);
    if (track.locked) return;

    if (toolMode === 'blade') {
      const clickTime = clientXToTime(e.clientX);
      onSplitAtTime(clickTime, clip.id);
      return;
    }

    if (toolMode === 'hand') {
      startHandPan(e);
      return;
    }

    if (e.shiftKey) {
      if (selectedClipIds.includes(clip.id)) {
        onSelectClips(selectedClipIds.filter((id) => id !== clip.id));
      } else {
        onSelectClips([...selectedClipIds, clip.id]);
      }
    } else if (!selectedClipIds.includes(clip.id)) {
      onSelectClips([clip.id]);
    }

    const startMouseX = e.clientX;
    const origStart = clip.startTime;
    const origDuration = clip.duration;
    let didMove = false;

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startMouseX;
      if (!didMove && Math.abs(dx) < 3) return;
      if (!didMove) {
        didMove = true;
        onCommitDragHistory();
      }

      const rawStart = Math.max(0, origStart + dx / zoom);
      const snapStart = findSnapTime(rawStart, clip.id);
      const snapEnd = findSnapTime(rawStart + origDuration, clip.id);

      let nextStart = rawStart;
      let snapIndicator: number | null = null;

      if (snapStart.snapped && Math.abs(snapStart.time - rawStart) <= Math.abs(snapEnd.time - (rawStart + origDuration))) {
        nextStart = snapStart.time;
        snapIndicator = snapStart.time;
      } else if (snapEnd.snapped) {
        nextStart = Math.max(0, snapEnd.time - origDuration);
        snapIndicator = snapEnd.time;
      }

      setSnapLineTime(snapIndicator);

      // Check vertical track reassignment if pointer is over a compatible unlocked lane
      let nextTrackId = clip.trackId;
      const under = document.elementsFromPoint(ev.clientX, ev.clientY);
      const laneEl = under.find((el) => el.getAttribute('data-track-id'));
      if (laneEl) {
        const hoveredId = laneEl.getAttribute('data-track-id');
        const hoveredTrack = activeSequence.tracks.find((t) => t.id === hoveredId);
        if (hoveredTrack && hoveredTrack.type === clip.type && !hoveredTrack.locked) {
          nextTrackId = hoveredTrack.id;
        }
      }

      onUpdateClip(
        clip.id,
        (c) => ({ ...c, startTime: Number(nextStart.toFixed(3)), trackId: nextTrackId }),
        false
      );
    };

    const onUp = () => {
      setSnapLineTime(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Trim left or right edge of clip
  const startTrimClip = (e: React.MouseEvent, clip: TimelineClip, track: Track, edge: 'left' | 'right') => {
    e.stopPropagation();
    e.preventDefault();
    if (track.locked) return;
    onSelectClips([clip.id]);
    onCommitDragHistory();

    const startMouseX = e.clientX;
    const origStart = clip.startTime;
    const origDur = clip.duration;
    const origTrim = clip.trimStart;
    const maxSource = clip.type === 'video' || clip.type === 'audio' ? Math.max(clip.sourceDuration, origTrim + origDur) : 120;

    const onMove = (ev: MouseEvent) => {
      const dt = (ev.clientX - startMouseX) / zoom;
      if (edge === 'right') {
        const rawEnd = origStart + origDur + dt;
        const snapped = findSnapTime(rawEnd, clip.id);
        setSnapLineTime(snapped.snapped ? snapped.time : null);
        const maxDur = maxSource - origTrim;
        const nextDur = clamp(snapped.time - origStart, 0.35, maxDur);
        onUpdateClip(clip.id, (c) => ({ ...c, duration: Number(nextDur.toFixed(3)) }), false);
      } else {
        const rawStart = origStart + dt;
        const snapped = findSnapTime(rawStart, clip.id);
        setSnapLineTime(snapped.snapped ? snapped.time : null);
        const origEnd = origStart + origDur;
        const minStart = Math.max(0, origStart - origTrim);
        const nextStart = clamp(snapped.time, minStart, origEnd - 0.35);
        const shift = nextStart - origStart;
        onUpdateClip(
          clip.id,
          (c) => ({
            ...c,
            startTime: Number(nextStart.toFixed(3)),
            duration: Number((origDur - shift).toFixed(3)),
            trimStart: Number(Math.max(0, origTrim + shift).toFixed(3)),
          }),
          false
        );
      }
    };

    const onUp = () => {
      setSnapLineTime(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Drag-and-drop from Left Library onto Timeline Lane
  const handleLaneDrop = (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData('application/x-concat-item');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw) as DragPayload;
      const dropTime = clientXToTime(e.clientX);
      onDropLibraryItem(payload, dropTime, track.id);
    } catch {
      // ignore invalid drag data
    }
  };

  const renderTrackTypeIcon = (type: TrackType) => {
    switch (type) {
      case 'text':
        return <Layers size={12} />;
      case 'effect':
        return <Sparkles size={12} />;
      case 'video':
        return <Film size={12} />;
      case 'audio':
        return <Volume2 size={12} />;
    }
  };

  return (
    <section
      className="studio-panel timeline-panel"
      style={{ height }}
      onClick={() => {
        setOpenMenu(null);
        setContextMenu(null);
      }}
    >
      {/* Sequence Tabs Bar (Core | Timeline 3 | +) */}
      <div className="sequence-tabs-bar">
        <div className="sequence-tabs-list">
          {sequences.map((seq) => (
            <button
              key={seq.id}
              className={`sequence-tab ${seq.id === activeSequence.id ? 'active' : ''}`}
              onClick={() => onSelectSequence(seq.id)}
            >
              <span>{seq.name}</span>
            </button>
          ))}
          <button
            className="sequence-add-btn"
            title="New Timeline Sequence"
            onClick={onAddSequence}
          >
            <Plus size={13} />
          </button>
        </div>

        {/* Right Track Density Dropdown */}
        <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
          <button
            className="compact-select-btn"
            style={{ background: 'transparent', border: 'none' }}
            title="Track Display Height"
            onClick={() => setOpenMenu(openMenu === 'density' ? null : 'density')}
          >
            <List size={13} />
            <ChevronDown size={11} />
          </button>
          {openMenu === 'density' && (
            <div className="dropdown-menu align-right" style={{ minWidth: 140 }}>
              {(['compact', 'standard', 'expanded'] as TrackDensity[]).map((d) => (
                <button
                  key={d}
                  className="dropdown-item"
                  onClick={() => {
                    setDensity(d);
                    setOpenMenu(null);
                  }}
                >
                  <span style={{ textTransform: 'capitalize' }}>{d} Tracks</span>
                  {density === d && <span style={{ color: '#a89bff', fontSize: 10 }}>●</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Timeline Editing Toolbar */}
      <div className="timeline-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="toolbar-group">
          {/* Add Track */}
          <div style={{ position: 'relative' }}>
            <button
              className={`tool-btn ${openMenu === 'addTrack' ? 'active' : ''}`}
              title="Add Track"
              onClick={() => setOpenMenu(openMenu === 'addTrack' ? null : 'addTrack')}
            >
              <Plus size={14} />
            </button>
            {openMenu === 'addTrack' && (
              <div className="dropdown-menu" style={{ minWidth: 150 }}>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onAddTrack('text');
                    setOpenMenu(null);
                  }}
                >
                  <span>Add Text Track</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onAddTrack('effect');
                    setOpenMenu(null);
                  }}
                >
                  <span>Add Effects Track</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onAddTrack('video');
                    setOpenMenu(null);
                  }}
                >
                  <span>Add Video Track</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onAddTrack('audio');
                    setOpenMenu(null);
                  }}
                >
                  <span>Add Audio Track</span>
                </button>
              </div>
            )}
          </div>

          <div className="toolbar-sep" />

          <button className="tool-btn" title="Undo (⌘Z)" disabled={!canUndo} onClick={onUndo}>
            <Undo2 size={13.5} />
          </button>
          <button className="tool-btn" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={onRedo}>
            <Redo2 size={13.5} />
          </button>

          <div className="toolbar-sep" />

          <button
            className="tool-btn"
            title="Split Clip at Playhead (⌘B)"
            onClick={() => onSplitAtTime(currentTime)}
          >
            <SplitSquareHorizontal size={13.5} />
          </button>
          <button
            className={`tool-btn ${toolMode === 'blade' ? 'active' : ''}`}
            title="Blade Tool (Click any clip to split)"
            onClick={() => setToolMode(toolMode === 'blade' ? 'select' : 'blade')}
          >
            <Scissors size={13.5} />
          </button>
          <button
            className="tool-btn"
            title="Delete Selected Clip (⌫)"
            disabled={selectedClipIds.length === 0}
            onClick={() => onDeleteClips(selectedClipIds)}
          >
            <Trash2 size={13.5} />
          </button>

          <div className="toolbar-sep" />

          <button
            className={`tool-btn ${toolMode === 'hand' ? 'active' : ''}`}
            title="Hand Pan Tool"
            onClick={() => setToolMode(toolMode === 'hand' ? 'select' : 'hand')}
          >
            <Hand size={13.5} />
          </button>
          <button
            className={`tool-btn ${snapping ? 'active' : ''}`}
            title="Magnetic Snapping"
            onClick={onToggleSnapping}
          >
            <Magnet size={13.5} />
          </button>
          <button
            className={`tool-btn ${rippleMode ? 'active' : ''}`}
            title="Linked Track Ripple"
            onClick={() => setRippleMode((v) => !v)}
          >
            <Link2 size={13.5} />
          </button>

          <div className="toolbar-sep" />

          <button
            className="tool-btn"
            title="Quick Add Caption at Playhead"
            onClick={onQuickAddText}
          >
            <Type size={13.5} />
          </button>
          <button
            className={`tool-btn ${masterMuted ? 'active' : ''}`}
            title={masterMuted ? 'Unmute Master Audio' : 'Mute Master Audio'}
            onClick={onToggleMasterMute}
          >
            {masterMuted ? <VolumeX size={13.5} /> : <Volume2 size={13.5} />}
          </button>
        </div>

        {/* Right Zoom & Marker Controls */}
        <div className="toolbar-group">
          <div style={{ position: 'relative' }}>
            <button
              className="compact-select-btn"
              style={{ background: 'transparent', border: 'none', padding: '0 6px' }}
              title="Timeline Markers"
              onClick={() => setOpenMenu(openMenu === 'markers' ? null : 'markers')}
            >
              <Flag size={13} />
              <ChevronDown size={10} />
            </button>
            {openMenu === 'markers' && (
              <div className="dropdown-menu align-right" style={{ minWidth: 165 }}>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setMarkers((m) => [...m, currentTime]);
                    setOpenMenu(null);
                  }}
                >
                  <span>Add Marker at Playhead</span>
                </button>
                {markers.length > 0 && <div className="dropdown-divider" />}
                {markers.map((mt, idx) => (
                  <button
                    key={`${mt}-${idx}`}
                    className="dropdown-item"
                    onClick={() => {
                      onSeek(mt);
                      setOpenMenu(null);
                    }}
                  >
                    <span>Marker {idx + 1}</span>
                    <span className="dropdown-shortcut">
                      {formatTimecode(mt, activeSequence.fps)}
                    </span>
                  </button>
                ))}
                {markers.length > 0 && (
                  <>
                    <div className="dropdown-divider" />
                    <button
                      className="dropdown-item danger"
                      onClick={() => {
                        setMarkers([]);
                        setOpenMenu(null);
                      }}
                    >
                      <span>Clear All Markers</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <button className="tool-btn" title="Fit Timeline to View" onClick={onFitTimeline}>
            <Maximize2 size={13} />
          </button>
          <button
            className="tool-btn"
            title="Zoom Out (-)"
            onClick={() => onSetZoom(clamp(zoom * 0.78, 12, 160))}
          >
            <Minus size={13.5} />
          </button>
          <button
            className="tool-btn"
            title="Zoom In (+)"
            onClick={() => onSetZoom(clamp(zoom * 1.28, 12, 160))}
          >
            <Plus size={13.5} />
          </button>
        </div>
      </div>

      {/* Multi-Track Body */}
      <div className="timeline-body">
        {/* Left Fixed Track Header Column */}
        <div className="track-headers-col">
          <div className="ruler-corner" />
          <div className="track-headers-scroll" ref={headersScrollRef}>
            {activeSequence.tracks.map((track) => {
              const rowH = TRACK_HEIGHTS[density][track.type];
              return (
                <div
                  key={track.id}
                  className="track-header-cell"
                  style={{ height: rowH }}
                  title={track.name}
                >
                  <span style={{ display: 'inline-flex', color: '#787889', marginRight: 2 }}>
                    {renderTrackTypeIcon(track.type)}
                  </span>
                  <button
                    className={`track-ctrl-btn ${track.locked ? 'on' : ''}`}
                    title={track.locked ? 'Unlock Track' : 'Lock Track'}
                    onClick={() => onToggleTrackProp(track.id, 'locked')}
                  >
                    {track.locked ? <Lock size={11.5} /> : <Unlock size={11.5} />}
                  </button>
                  <button
                    className={`track-ctrl-btn ${track.hidden ? 'on' : ''}`}
                    title={track.hidden ? 'Show Track' : 'Hide Track'}
                    onClick={() => onToggleTrackProp(track.id, 'hidden')}
                  >
                    {track.hidden ? <EyeOff size={11.5} /> : <Eye size={11.5} />}
                  </button>
                  <button
                    className={`track-ctrl-btn ${track.muted ? 'on' : ''}`}
                    title={track.muted ? 'Unmute Track' : 'Mute Track'}
                    onClick={() => onToggleTrackProp(track.id, 'muted')}
                  >
                    {track.muted ? <VolumeX size={11.5} /> : <Volume2 size={11.5} />}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Scrollable Ruler & Track Lanes */}
        <div
          className="timeline-lanes-viewport"
          ref={lanesViewportRef}
          onScroll={handleLanesScroll}
          onMouseDown={(e) => {
            if (toolMode === 'hand') {
              startHandPan(e);
            } else if (e.target === e.currentTarget) {
              onSelectClips([]);
            }
          }}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 0.87;
              onSetZoom(clamp(zoom * factor, 12, 160));
            }
          }}
          style={{ cursor: toolMode === 'hand' ? 'grab' : toolMode === 'blade' ? 'crosshair' : 'default' }}
        >
          <div className="timeline-canvas-inner" style={{ width: canvasWidth }}>
            {/* Timecode Ruler */}
            <div className="time-ruler" onMouseDown={startScrubRuler}>
              {rulerTicks.map((t) => (
                <div
                  key={t}
                  className="ruler-tick"
                  style={{ left: t * zoom }}
                >
                  <span className="ruler-label">{formatRulerTime(t)}</span>
                </div>
              ))}

              {/* User Markers */}
              {markers.map((mt, idx) => (
                <div
                  key={`${mt}-${idx}`}
                  style={{
                    position: 'absolute',
                    left: mt * zoom - 4,
                    bottom: 2,
                    width: 8,
                    height: 8,
                    background: '#f59e0b',
                    clipPath: 'polygon(50% 100%, 0 0, 100% 0)',
                    cursor: 'pointer',
                  }}
                  title={`Marker ${idx + 1} (${formatTimecode(mt, activeSequence.fps)})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek(mt);
                  }}
                />
              ))}
            </div>

            {/* Vertical Gridlines */}
            {rulerTicks.map((t) => (
              <div key={`grid-${t}`} className="grid-line-v" style={{ left: t * zoom }} />
            ))}

            {/* Track Lanes */}
            {activeSequence.tracks.map((track) => {
              const rowH = TRACK_HEIGHTS[density][track.type];
              const laneClips = activeSequence.clips.filter((c) => c.trackId === track.id);

              return (
                <div
                  key={track.id}
                  data-track-id={track.id}
                  className={`track-lane ${track.locked ? 'locked' : ''} ${track.hidden ? 'hidden-track' : ''}`}
                  style={{ height: rowH }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => handleLaneDrop(e, track)}
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget && toolMode === 'select') {
                      onSelectClips([]);
                    }
                  }}
                >
                  {laneClips.map((clip) => {
                    const leftPx = clip.startTime * zoom;
                    const widthPx = Math.max(22, clip.duration * zoom);
                    const isSelected = selectedClipIds.includes(clip.id);
                    const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;

                    // Calculate crisp video filmstrip frame count
                    const frameW = Math.max(46, Math.round((rowH - 22) * 1.48));
                    const frameCount =
                      clip.type === 'video' ? Math.max(1, Math.ceil(widthPx / frameW)) : 0;

                    return (
                      <div
                        key={clip.id}
                        className={`timeline-clip clip-${clip.type} ${isSelected ? 'selected' : ''} ${
                          clip.disabled ? 'disabled' : ''
                        }`}
                        style={{ left: leftPx, width: widthPx }}
                        onMouseDown={(e) => startMoveClip(e, clip, track)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectClips([clip.id]);
                          setContextMenu({ x: e.clientX, y: e.clientY, clipId: clip.id });
                        }}
                      >
                        {/* Trim Handles */}
                        {!track.locked && toolMode === 'select' && (
                          <>
                            <div
                              className="clip-trim-handle left"
                              onMouseDown={(e) => startTrimClip(e, clip, track, 'left')}
                            />
                            <div
                              className="clip-trim-handle right"
                              onMouseDown={(e) => startTrimClip(e, clip, track, 'right')}
                            />
                          </>
                        )}

                        {/* TEXT CLIP BODY */}
                        {clip.type === 'text' && (
                          <>
                            <Type size={11} style={{ flexShrink: 0, opacity: 0.9 }} />
                            <span
                              style={{
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {clip.text || clip.name}
                            </span>
                          </>
                        )}

                        {/* EFFECT CLIP BODY */}
                        {clip.type === 'effect' && (
                          <>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                minWidth: 0,
                                overflow: 'hidden',
                              }}
                            >
                              <Sparkles size={11.5} style={{ flexShrink: 0 }} />
                              <span
                                style={{
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {clip.name}
                              </span>
                            </div>
                            <span className="fx-pill-badge">fx</span>
                          </>
                        )}

                        {/* VIDEO CLIP BODY (Blue header + continuous filmstrip) */}
                        {clip.type === 'video' && (
                          <>
                            <div className="video-clip-header">{clip.name}</div>
                            <div className="video-clip-filmstrip">
                              {Array.from({ length: frameCount }).map((_, idx) => {
                                const frames = media?.filmstripFrames;
                                const src =
                                  frames && frames.length > 0
                                    ? frames[idx % frames.length]
                                    : media?.thumbnailUrl || media?.url || '';
                                return src ? (
                                  <img
                                    key={idx}
                                    src={src}
                                    alt=""
                                    className="video-filmstrip-frame"
                                    style={{ width: frameW }}
                                    draggable={false}
                                  />
                                ) : (
                                  <div
                                    key={idx}
                                    className="video-filmstrip-frame"
                                    style={{ width: frameW, background: '#172130' }}
                                  />
                                );
                              })}
                            </div>
                          </>
                        )}

                        {/* AUDIO CLIP BODY (Emerald header + waveform) */}
                        {clip.type === 'audio' && (
                          <>
                            <div className="audio-clip-header">{clip.name}</div>
                            <div className="audio-waveform-wrap">
                              {(() => {
                                const bars = Math.max(10, Math.min(90, Math.floor(widthPx / 3.5)));
                                const wf = media?.waveform || [];
                                return Array.from({ length: bars }).map((_, idx) => {
                                  const wfIdx = wf.length
                                    ? Math.floor((idx / bars) * wf.length)
                                    : 0;
                                  const amp = wf[wfIdx] ?? 0.35 + ((idx * 17) % 10) / 16;
                                  return (
                                    <span
                                      key={idx}
                                      className="audio-wave-bar"
                                      style={{ height: `${Math.max(14, Math.round(amp * 92))}%` }}
                                    />
                                  );
                                });
                              })()}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* Magnetic Snap Guide Line */}
            {snapLineTime !== null && (
              <div className="snap-indicator-line" style={{ left: snapLineTime * zoom }} />
            )}

            {/* Violet Playhead Spanning Ruler + All Tracks */}
            <div className="playhead-line" style={{ left: currentTime * zoom }}>
              <div className="playhead-cap" onMouseDown={startScrubRuler} />
            </div>
          </div>
        </div>
      </div>

      {/* Right-Click Clip Context Menu */}
      {contextMenu && (() => {
        const target = activeSequence.clips.find((c) => c.id === contextMenu.clipId);
        if (!target) return null;
        return (
          <div
            className="dropdown-menu"
            style={{
              position: 'fixed',
              left: Math.min(contextMenu.x, window.innerWidth - 210),
              top: Math.min(contextMenu.y, window.innerHeight - 170),
              zIndex: 140,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="dropdown-item"
              onClick={() => {
                onSplitAtTime(currentTime, target.id);
                setContextMenu(null);
              }}
            >
              <span>Split at Playhead</span>
              <span className="dropdown-shortcut">⌘B</span>
            </button>
            <button
              className="dropdown-item"
              onClick={() => {
                onDuplicateClips([target.id]);
                setContextMenu(null);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Copy size={12} /> Duplicate
              </span>
              <span className="dropdown-shortcut">⌘D</span>
            </button>
            <button
              className="dropdown-item"
              onClick={() => {
                onUpdateClip(target.id, (c) => ({ ...c, disabled: !c.disabled }));
                setContextMenu(null);
              }}
            >
              <span>{target.disabled ? 'Enable Clip' : 'Disable Clip'}</span>
            </button>
            <div className="dropdown-divider" />
            <button
              className="dropdown-item danger"
              onClick={() => {
                onDeleteClips([target.id]);
                setContextMenu(null);
              }}
            >
              <span>Delete Clip</span>
              <span className="dropdown-shortcut">⌫</span>
            </button>
          </div>
        );
      })()}
    </section>
  );
}

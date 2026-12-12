'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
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
  Mic,
  Minus,
  Plus,
  Redo2,
  Scissors,
  SlidersHorizontal,
  SplitSquareHorizontal,
  Square,
  Subtitles,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DragPayload,
  MediaItem,
  Sequence,
  TimelineClip,
  Track,
  TrackType,
} from '../types/editor';
import { getAllClipKeyframeTimes } from '../engine/keyframes';
import { playbackClock } from '../engine/playbackClock';
import { clamp, formatRulerTime, formatTimecode } from '../utils/timecode';
import { KeyframeGraphDrawer } from './KeyframeGraphDrawer';
import { AudioMixerDrawer } from './AudioMixerDrawer';

interface TimelinePanelProps {
  sequences: Sequence[];
  activeSequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  currentTime: number;
  totalDuration: number;
  selectedClipIds: string[];
  zoom: number;
  snapping: boolean;
  masterMuted: boolean;
  canUndo: boolean;
  canRedo: boolean;
  height: number;
  isRecordingVoice: boolean;
  showGraphEditor: boolean;
  showAudioMixer: boolean;
  onToggleGraphEditor: () => void;
  onToggleAudioMixer: () => void;
  onSeek: (time: number) => void;
  onSelectClips: (ids: string[]) => void;
  onSelectSequence: (seqId: string) => void;
  onAddSequence: () => void;
  onAddTrack: (type: TrackType) => void;
  onToggleTrackProp: (trackId: string, prop: 'locked' | 'hidden' | 'muted') => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>, recordHistory?: boolean) => void;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onCommitDragHistory: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtTime: (time: number, clipId?: string) => void;
  onDeleteClips: (ids: string[], ripple?: boolean) => void;
  onDuplicateClips: (ids: string[]) => void;
  onDetachAudio: (clipId: string) => void;
  onInsertFreezeFrame: (clipId: string) => void;
  onToggleSnapping: () => void;
  onToggleMasterMute: () => void;
  onQuickAddText: () => void;
  onAutoCaptions: () => void;
  onToggleVoiceRecord: () => void;
  onAddMarker: (time: number) => void;
  onClearMarkers: () => void;
  onSetWorkArea: (inPoint: number | null, outPoint: number | null) => void;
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

function buildWaveformSvgPath(wf: number[] | undefined, barCount: number): string {
  const len = wf?.length ?? 0;
  let d = '';
  for (let i = 0; i < barCount; i++) {
    const wfIdx = len ? Math.floor((i / barCount) * len) : 0;
    const amp = len ? (wf![wfIdx] ?? 0.35) : 0.35 + ((i * 17) % 10) / 16;
    const h = clamp(amp * 92, 14, 96);
    const x = i * 4 + 0.6;
    d += `M${x} 100V${(100 - h).toFixed(1)}`;
  }
  return d;
}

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
  isRecordingVoice,
  showGraphEditor,
  showAudioMixer,
  onToggleGraphEditor,
  onToggleAudioMixer,
  onSeek,
  onSelectClips,
  onSelectSequence,
  onAddSequence,
  onAddTrack,
  onToggleTrackProp,
  onUpdateTrack,
  onUpdateClip,
  onCommitDragHistory,
  onUndo,
  onRedo,
  onSplitAtTime,
  onDeleteClips,
  onDuplicateClips,
  onDetachAudio,
  onInsertFreezeFrame,
  onToggleSnapping,
  onToggleMasterMute,
  onQuickAddText,
  onAutoCaptions,
  onToggleVoiceRecord,
  onAddMarker,
  onClearMarkers,
  onSetWorkArea,
  onSetZoom,
  onFitTimeline,
  onDropLibraryItem,
}: TimelinePanelProps) {
  const lanesViewportRef = useRef<HTMLDivElement>(null);
  const headersScrollRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const skimmerBadgeRef = useRef<HTMLDivElement>(null);
  const skimmerLineRef = useRef<HTMLDivElement>(null);
  const dragHudRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [rippleMode, setRippleMode] = useState(false);
  const [density, setDensity] = useState<TrackDensity>('standard');
  const [snapLineTime, setSnapLineTime] = useState<number | null>(null);
  const [openMenu, setOpenMenu] = useState<'addTrack' | 'density' | 'markers' | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; clipId: string } | null>(
    null
  );
  const [marquee, setMarquee] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [viewportRange, setViewportRange] = useState<{ startPx: number; endPx: number }>({
    startPx: 0,
    endPx: 1400,
  });
  const scrollRafRef = useRef<number>(0);

  useEffect(() => {
    const vp = lanesViewportRef.current;
    if (!vp) return;
    const syncRange = () => {
      const startPx = vp.scrollLeft;
      const endPx = startPx + Math.max(800, vp.clientWidth);
      setViewportRange((prev) =>
        Math.abs(prev.startPx - startPx) < 40 && Math.abs(prev.endPx - endPx) < 40
          ? prev
          : { startPx, endPx }
      );
    };
    syncRange();
    const ro = new ResizeObserver(syncRange);
    ro.observe(vp);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    };
  }, [zoom, totalDuration]);

  const updateDragHud = (hud: { x: number; y: number; text: string } | null) => {
    const el = dragHudRef.current;
    if (!el) return;
    if (!hud) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.left = `${Math.min(window.innerWidth - 180, Math.max(12, hud.x - 55))}px`;
    el.style.top = `${Math.max(12, hud.y)}px`;
    el.textContent = hud.text;
  };

  const selectedClipIdSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);
  const clipsByTrack = useMemo(() => {
    const map = new Map<string, TimelineClip[]>();
    for (const c of activeSequence.clips) {
      let arr = map.get(c.trackId);
      if (!arr) {
        arr = [];
        map.set(c.trackId, arr);
      }
      arr.push(c);
    }
    return map;
  }, [activeSequence.clips]);

  const markers = activeSequence.markers || [];
  const timelineSeconds = Math.max(40, Math.ceil(totalDuration + 18));
  const canvasWidth = Math.max(1180, Math.round(timelineSeconds * zoom));

  // Direct-DOM 60fps GPU-accelerated Playhead movement (zero React re-renders!)
  useEffect(() => {
    const syncNeedle = (t: number, playing: boolean) => {
      const px = t * zoomRef.current;
      if (playheadRef.current) {
        playheadRef.current.style.transform = `translate3d(${px}px, 0, 0)`;
      }
      // Smooth auto-follow scroll during playback
      const vp = lanesViewportRef.current;
      if (playing && vp) {
        const rightEdge = vp.scrollLeft + vp.clientWidth - 48;
        if (px > rightEdge) {
          vp.scrollLeft = Math.max(0, px - vp.clientWidth * 0.25);
        } else if (px < vp.scrollLeft) {
          vp.scrollLeft = Math.max(0, px - 40);
        }
      }
    };

    syncNeedle(playbackClock.time, playbackClock.isPlaying);
    return playbackClock.subscribeFrame(syncNeedle);
  }, []);

  // Re-sync playhead X when zoom changes
  useEffect(() => {
    if (playheadRef.current) {
      playheadRef.current.style.transform = `translate3d(${playbackClock.time * zoom}px, 0, 0)`;
    }
  }, [zoom, currentTime]);

  const majorStepSec = useMemo(() => {
    if (zoom >= 85) return 1;
    if (zoom >= 50) return 2;
    if (zoom >= 22) return 5;
    if (zoom >= 9) return 10;
    if (zoom >= 4) return 30;
    if (zoom >= 1.8) return 60;
    if (zoom >= 0.7) return 180;
    if (zoom >= 0.35) return 300;
    return 600;
  }, [zoom]);

  const viewWindowSec = useMemo(() => {
    const overscanPx = 480;
    const safeZoom = Math.max(0.15, zoom);
    const startSec = Math.max(0, (viewportRange.startPx - overscanPx) / safeZoom);
    const endSec = Math.min(timelineSeconds, (viewportRange.endPx + overscanPx) / safeZoom);
    return { startSec, endSec };
  }, [viewportRange, zoom, timelineSeconds]);

  const rulerTicks = useMemo(() => {
    const arr: number[] = [];
    const first = Math.floor(viewWindowSec.startSec / majorStepSec) * majorStepSec;
    const last = Math.min(timelineSeconds, viewWindowSec.endSec + majorStepSec);
    for (let t = Math.max(0, first); t <= last; t += majorStepSec) {
      arr.push(t);
    }
    return arr;
  }, [viewWindowSec, timelineSeconds, majorStepSec]);

  const handleLanesScroll = () => {
    const vp = lanesViewportRef.current;
    if (vp && headersScrollRef.current) {
      headersScrollRef.current.scrollTop = vp.scrollTop;
    }
    if (!vp || scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const cur = lanesViewportRef.current;
      if (!cur) return;
      const startPx = cur.scrollLeft;
      const endPx = startPx + Math.max(800, cur.clientWidth);
      setViewportRange((prev) =>
        Math.abs(prev.startPx - startPx) < 40 && Math.abs(prev.endPx - endPx) < 40
          ? prev
          : { startPx, endPx }
      );
    });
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
    const targets = [0, playbackClock.time, ...markers.map((m) => m.time)];
    if (activeSequence.inPoint !== null && activeSequence.inPoint !== undefined) {
      targets.push(activeSequence.inPoint);
    }
    if (activeSequence.outPoint !== null && activeSequence.outPoint !== undefined) {
      targets.push(activeSequence.outPoint);
    }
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

  // Marquee multi-clip selection drag on empty lane area
  const startMarqueeSelect = (e: React.MouseEvent) => {
    if (toolMode !== 'select' || !lanesViewportRef.current) return;
    const vp = lanesViewportRef.current;
    const rect = vp.getBoundingClientRect();
    const originX = e.clientX - rect.left + vp.scrollLeft;
    const originY = e.clientY - rect.top + vp.scrollTop;
    let dragged = false;

    const onMove = (ev: MouseEvent) => {
      const curX = ev.clientX - rect.left + vp.scrollLeft;
      const curY = ev.clientY - rect.top + vp.scrollTop;
      const x = Math.min(originX, curX);
      const y = Math.min(originY, curY);
      const w = Math.abs(curX - originX);
      const h = Math.abs(curY - originY);
      if (w < 6 && h < 6) return;
      dragged = true;
      setMarquee({ x, y, w, h });

      // Hit-test clips inside marquee box
      const hitIds: string[] = [];
      let trackTop = 26; // ruler height
      for (const track of activeSequence.tracks) {
        const trackH = TRACK_HEIGHTS[density][track.type];
        const trackBottom = trackTop + trackH;
        const overlapsY = y < trackBottom && y + h > trackTop;
        if (overlapsY) {
          for (const clip of activeSequence.clips) {
            if (clip.trackId !== track.id) continue;
            const cx1 = clip.startTime * zoom;
            const cx2 = (clip.startTime + clip.duration) * zoom;
            if (x < cx2 && x + w > cx1) {
              hitIds.push(clip.id);
            }
          }
        }
        trackTop = trackBottom;
      }
      onSelectClips(hitIds);
    };

    const onUp = () => {
      setMarquee(null);
      if (!dragged) onSelectClips([]);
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

      if (
        snapStart.snapped &&
        Math.abs(snapStart.time - rawStart) <= Math.abs(snapEnd.time - (rawStart + origDuration))
      ) {
        nextStart = snapStart.time;
        snapIndicator = snapStart.time;
      } else if (snapEnd.snapped) {
        nextStart = Math.max(0, snapEnd.time - origDuration);
        snapIndicator = snapEnd.time;
      }

      setSnapLineTime(snapIndicator);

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

      const delta = nextStart - origStart;
      updateDragHud({
        x: ev.clientX,
        y: ev.clientY - 34,
        text: `${formatTimecode(nextStart, activeSequence.fps)}  (Δ ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}s)`,
      });

      onUpdateClip(
        clip.id,
        (c) => ({ ...c, startTime: Number(nextStart.toFixed(3)), trackId: nextTrackId }),
        false
      );
    };

    const onUp = () => {
      setSnapLineTime(null);
      updateDragHud(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Trim left or right edge of clip
  const startTrimClip = (
    e: React.MouseEvent,
    clip: TimelineClip,
    track: Track,
    edge: 'left' | 'right'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    if (track.locked) return;
    onSelectClips([clip.id]);
    onCommitDragHistory();

    const startMouseX = e.clientX;
    const origStart = clip.startTime;
    const origDur = clip.duration;
    const origTrim = clip.trimStart;
    const maxSource =
      clip.type === 'video' || clip.type === 'audio'
        ? Math.max(clip.sourceDuration, origTrim + origDur)
        : 120;

    const onMove = (ev: MouseEvent) => {
      const dt = (ev.clientX - startMouseX) / zoom;
      if (edge === 'right') {
        const rawEnd = origStart + origDur + dt;
        const snapped = findSnapTime(rawEnd, clip.id);
        setSnapLineTime(snapped.snapped ? snapped.time : null);
        const maxDur = maxSource - origTrim;
        const nextDur = clamp(snapped.time - origStart, 0.35, maxDur);
        updateDragHud({
          x: ev.clientX,
          y: ev.clientY - 34,
          text: `Dur ${formatTimecode(nextDur, activeSequence.fps)}`,
        });
        onUpdateClip(clip.id, (c) => ({ ...c, duration: Number(nextDur.toFixed(3)) }), false);
      } else {
        const rawStart = origStart + dt;
        const snapped = findSnapTime(rawStart, clip.id);
        setSnapLineTime(snapped.snapped ? snapped.time : null);
        const origEnd = origStart + origDur;
        const minStart = Math.max(0, origStart - origTrim);
        const nextStart = clamp(snapped.time, minStart, origEnd - 0.35);
        const shift = nextStart - origStart;
        const nextDur = origDur - shift;
        updateDragHud({
          x: ev.clientX,
          y: ev.clientY - 34,
          text: `In ${formatTimecode(nextStart, activeSequence.fps)} · Dur ${formatTimecode(nextDur, activeSequence.fps)}`,
        });
        onUpdateClip(
          clip.id,
          (c) => ({
            ...c,
            startTime: Number(nextStart.toFixed(3)),
            duration: Number(nextDur.toFixed(3)),
            trimStart: Number(Math.max(0, origTrim + shift).toFixed(3)),
          }),
          false
        );
      }
    };

    const onUp = () => {
      setSnapLineTime(null);
      updateDragHud(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Drag on-clip fade in/out corner handles (DaVinci Resolve / Final Cut style)
  const startDragFade = (
    e: React.MouseEvent,
    clip: TimelineClip,
    track: Track,
    edge: 'in' | 'out'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    if (track.locked) return;
    onSelectClips([clip.id]);
    onCommitDragHistory();

    const startMouseX = e.clientX;
    const isAudio = clip.type === 'audio';
    const maxFade = Math.min(isAudio ? 4 : 3, Math.max(0.1, clip.duration * 0.46));
    const origFade = isAudio
      ? edge === 'in'
        ? clip.audio?.fadeIn ?? 0
        : clip.audio?.fadeOut ?? 0
      : edge === 'in'
        ? clip.transitionIn?.duration ?? 0
        : clip.transitionOut?.duration ?? 0;

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startMouseX;
      const dt = (edge === 'in' ? dx : -dx) / zoom;
      const raw = clamp(origFade + dt, 0, maxFade);
      const val = raw < 0.04 ? 0 : Number(raw.toFixed(2));

      updateDragHud({
        x: ev.clientX,
        y: ev.clientY - 34,
        text: `${edge === 'in' ? 'Fade In' : 'Fade Out'}: ${val === 0 ? 'Off' : `${val.toFixed(2)}s`}`,
      });

      if (isAudio) {
        onUpdateClip(
          clip.id,
          (c) => {
            const base = c.audio || { volume: 100, fadeIn: 0, fadeOut: 0, muted: false, speed: 1 };
            return {
              ...c,
              audio: {
                ...base,
                [edge === 'in' ? 'fadeIn' : 'fadeOut']: val,
              },
            };
          },
          false
        );
      } else {
        onUpdateClip(
          clip.id,
          (c) => {
            if (edge === 'in') {
              return {
                ...c,
                transitionIn:
                  val <= 0
                    ? undefined
                    : { type: c.transitionIn?.type || 'cross-dissolve', duration: val },
              };
            }
            return {
              ...c,
              transitionOut:
                val <= 0
                  ? undefined
                  : { type: c.transitionOut?.type || 'cross-dissolve', duration: val },
            };
          },
          false
        );
      }
    };

    const onUp = () => {
      updateDragHud(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const resetClipFade = (
    e: React.MouseEvent,
    clip: TimelineClip,
    track: Track,
    edge: 'in' | 'out'
  ) => {
    e.stopPropagation();
    if (track.locked) return;
    if (clip.type === 'audio') {
      onUpdateClip(clip.id, (c) => ({
        ...c,
        audio: {
          ...(c.audio || { volume: 100, fadeIn: 0, fadeOut: 0, muted: false, speed: 1 }),
          [edge === 'in' ? 'fadeIn' : 'fadeOut']: 0,
        },
      }));
    } else {
      onUpdateClip(clip.id, (c) => ({
        ...c,
        [edge === 'in' ? 'transitionIn' : 'transitionOut']: undefined,
      }));
    }
  };

  const handleLaneDrop = (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData('application/x-concat-item');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw) as DragPayload;
      const dropTime = clientXToTime(e.clientX);
      onDropLibraryItem(payload, dropTime, track.id);
    } catch {
      // ignore invalid drag payload
    }
  };

  const renderTrackTypeIcon = (type: TrackType) => {
    switch (type) {
      case 'text':
        return <Layers size={12} />;
      case 'effect':
        return <SlidersHorizontal size={12} />;
      case 'video':
        return <Film size={12} />;
      case 'audio':
        return <Volume2 size={12} />;
    }
  };

  const hasWorkArea =
    activeSequence.inPoint !== null &&
    activeSequence.inPoint !== undefined &&
    activeSequence.outPoint !== null &&
    activeSequence.outPoint !== undefined &&
    activeSequence.outPoint > activeSequence.inPoint;

  return (
    <section
      className="studio-panel timeline-panel"
      style={{ height }}
      onClick={() => {
        setOpenMenu(null);
        setContextMenu(null);
      }}
    >
      {/* Sequence Tabs Bar */}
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} onClick={(e) => e.stopPropagation()}>
          {hasWorkArea && (
            <button
              className="work-area-pill"
              title="Click to clear In/Out Work Area (Alt+X)"
              onClick={() => onSetWorkArea(null, null)}
            >
              In/Out: {formatTimecode(activeSequence.inPoint!, activeSequence.fps)} –{' '}
              {formatTimecode(activeSequence.outPoint!, activeSequence.fps)} ×
            </button>
          )}

          <div style={{ position: 'relative' }}>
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
                    {density === d && <span style={{ color: '#f26353', fontSize: 10 }}>●</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Timeline Editing Toolbar */}
      <div className="timeline-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="toolbar-group">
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
                <button className="dropdown-item" onClick={() => { onAddTrack('text'); setOpenMenu(null); }}>
                  <span>Add Text Track</span>
                </button>
                <button className="dropdown-item" onClick={() => { onAddTrack('effect'); setOpenMenu(null); }}>
                  <span>Add Effects Track</span>
                </button>
                <button className="dropdown-item" onClick={() => { onAddTrack('video'); setOpenMenu(null); }}>
                  <span>Add Video Track</span>
                </button>
                <button className="dropdown-item" onClick={() => { onAddTrack('audio'); setOpenMenu(null); }}>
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
            onClick={() => onSplitAtTime(playbackClock.time)}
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
            title={rippleMode ? 'Ripple Delete Selected (⌫)' : 'Delete Selected (⌫ · ⇧⌫ Ripple)'}
            disabled={selectedClipIds.length === 0}
            onClick={() => onDeleteClips(selectedClipIds, rippleMode)}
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
            title="Magnetic Snapping (N)"
            onClick={onToggleSnapping}
          >
            <Magnet size={13.5} />
          </button>
          <button
            className={`tool-btn ${rippleMode ? 'active' : ''}`}
            title="Auto-Ripple Delete Mode"
            onClick={() => setRippleMode((v) => !v)}
          >
            <Link2 size={13.5} />
          </button>

          <div className="toolbar-sep" />

          <button className="tool-btn" title="Quick Add Caption at Playhead" onClick={onQuickAddText}>
            <Type size={13.5} />
          </button>
          <button className="tool-btn" title="Auto-Generate Timed Captions" onClick={onAutoCaptions}>
            <Subtitles size={13.5} />
          </button>
          <button
            className={`tool-btn ${isRecordingVoice ? 'recording-btn' : ''}`}
            title={isRecordingVoice ? 'Stop Recording Voiceover' : 'Record Microphone Voiceover'}
            onClick={onToggleVoiceRecord}
          >
            {isRecordingVoice ? <Square size={11} fill="currentColor" /> : <Mic size={13.5} />}
          </button>
          <button
            className={`tool-btn ${masterMuted ? 'active' : ''}`}
            title={masterMuted ? 'Unmute Master Audio' : 'Mute Master Audio'}
            onClick={onToggleMasterMute}
          >
            {masterMuted ? <VolumeX size={13.5} /> : <Volume2 size={13.5} />}
          </button>

          <div className="toolbar-sep" />

          <button
            className={`tool-btn ${showGraphEditor ? 'active' : ''}`}
            title="Keyframe Graph & Easing Curve Editor (G)"
            onClick={onToggleGraphEditor}
          >
            <Activity size={13.5} />
          </button>
          <button
            className={`tool-btn ${showAudioMixer ? 'active' : ''}`}
            title="Fairlight / Premiere Multi-Track Audio Mixer (⇧M)"
            onClick={onToggleAudioMixer}
          >
            <SlidersHorizontal size={13.5} />
          </button>
        </div>

        {/* Right Markers, Fit & Zoom */}
        <div className="toolbar-group">
          <div style={{ position: 'relative' }}>
            <button
              className="compact-select-btn"
              style={{ background: 'transparent', border: 'none', padding: '0 6px' }}
              title="Markers & In/Out Range (M / I / O)"
              onClick={() => setOpenMenu(openMenu === 'markers' ? null : 'markers')}
            >
              <Flag size={13} />
              <ChevronDown size={10} />
            </button>
            {openMenu === 'markers' && (
              <div className="dropdown-menu align-right" style={{ minWidth: 192 }}>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onAddMarker(playbackClock.time);
                    setOpenMenu(null);
                  }}
                >
                  <span>Add Marker at Playhead</span>
                  <span className="dropdown-shortcut">M</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetWorkArea(playbackClock.time, activeSequence.outPoint ?? totalDuration);
                    setOpenMenu(null);
                  }}
                >
                  <span>Set Work Area In</span>
                  <span className="dropdown-shortcut">I</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetWorkArea(activeSequence.inPoint ?? 0, playbackClock.time);
                    setOpenMenu(null);
                  }}
                >
                  <span>Set Work Area Out</span>
                  <span className="dropdown-shortcut">O</span>
                </button>
                {hasWorkArea && (
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      onSetWorkArea(null, null);
                      setOpenMenu(null);
                    }}
                  >
                    <span>Clear Work Area</span>
                  </button>
                )}
                {markers.length > 0 && <div className="dropdown-divider" />}
                {markers.map((m) => (
                  <button
                    key={m.id}
                    className="dropdown-item"
                    onClick={() => {
                      onSeek(m.time);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{m.label}</span>
                    <span className="dropdown-shortcut">
                      {formatTimecode(m.time, activeSequence.fps)}
                    </span>
                  </button>
                ))}
                {markers.length > 0 && (
                  <>
                    <div className="dropdown-divider" />
                    <button
                      className="dropdown-item danger"
                      onClick={() => {
                        onClearMarkers();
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

          <button className="tool-btn" title="Fit Timeline to View (⇧Z)" onClick={onFitTimeline}>
            <Maximize2 size={13} />
          </button>
          <button
            className="tool-btn"
            title="Zoom Out (-)"
            onClick={() => onSetZoom(clamp(zoom * 0.72, 0.18, 160))}
          >
            <Minus size={13.5} />
          </button>
          <button
            className="tool-btn"
            title="Zoom In (+)"
            onClick={() => onSetZoom(clamp(zoom * 1.38, 0.18, 160))}
          >
            <Plus size={13.5} />
          </button>
        </div>
      </div>

      {/* Interactive Keyframe Curve & Easing Graph Editor Drawer */}
      {showGraphEditor && (
        <KeyframeGraphDrawer
          clip={
            selectedClipIds.length > 0
              ? activeSequence.clips.find((c) => c.id === selectedClipIds[0]) || null
              : null
          }
          currentTime={currentTime}
          onSeek={onSeek}
          onUpdateClip={onUpdateClip}
          onCommitDragHistory={onCommitDragHistory}
          onClose={onToggleGraphEditor}
        />
      )}

      {/* Fairlight / Premiere Multi-Track Audio Mixer Console Drawer */}
      {showAudioMixer && (
        <AudioMixerDrawer
          sequence={activeSequence}
          masterMuted={masterMuted}
          onToggleMasterMute={onToggleMasterMute}
          onUpdateTrack={onUpdateTrack}
          onClose={onToggleAudioMixer}
        />
      )}

      {/* Multi-Track Body */}
      <div className="timeline-body">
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
                  <span style={{ display: 'inline-flex', color: '#7a7a7a', marginRight: 2 }}>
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

        {/* Right Scrollable Ruler & Lanes */}
        <div
          className="timeline-lanes-viewport"
          ref={lanesViewportRef}
          onScroll={handleLanesScroll}
          onMouseDown={(e) => {
            if (toolMode === 'hand') {
              startHandPan(e);
            } else if (e.target === e.currentTarget) {
              startMarqueeSelect(e);
            }
          }}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.18 : 0.85;
              onSetZoom(clamp(zoom * factor, 0.18, 160));
            }
          }}
          style={{
            cursor: toolMode === 'hand' ? 'grab' : toolMode === 'blade' ? 'crosshair' : 'default',
          }}
        >
          <div className="timeline-canvas-inner" style={{ width: canvasWidth }}>
            {/* Timecode Ruler (Zero-Rerender Direct-DOM Skimmer) */}
            <div
              className="time-ruler"
              onMouseDown={startScrubRuler}
              onMouseMove={(e) => {
                const t = clientXToTime(e.clientX);
                const x = t * zoom;
                if (skimmerBadgeRef.current) {
                  skimmerBadgeRef.current.style.display = 'block';
                  skimmerBadgeRef.current.style.left = `${Math.max(28, x)}px`;
                  skimmerBadgeRef.current.textContent = formatTimecode(t, activeSequence.fps);
                }
                if (skimmerLineRef.current) {
                  skimmerLineRef.current.style.display = 'block';
                  skimmerLineRef.current.style.transform = `translate3d(${x}px, 0, 0)`;
                }
              }}
              onMouseLeave={() => {
                if (skimmerBadgeRef.current) skimmerBadgeRef.current.style.display = 'none';
                if (skimmerLineRef.current) skimmerLineRef.current.style.display = 'none';
              }}
            >
              <div ref={skimmerBadgeRef} className="ruler-skimmer-badge" style={{ display: 'none' }} />
              {hasWorkArea && (
                <div
                  className="work-area-bar"
                  style={{
                    left: activeSequence.inPoint! * zoom,
                    width: Math.max(4, (activeSequence.outPoint! - activeSequence.inPoint!) * zoom),
                  }}
                />
              )}

              {rulerTicks.map((t) => (
                <div key={t} className="ruler-tick" style={{ left: t * zoom }}>
                  <span className="ruler-label">{formatRulerTime(t)}</span>
                </div>
              ))}

              {markers.map((m) => (
                <div
                  key={m.id}
                  style={{
                    position: 'absolute',
                    left: m.time * zoom - 4,
                    bottom: 2,
                    width: 8,
                    height: 8,
                    background: m.color || '#f59e0b',
                    clipPath: 'polygon(50% 100%, 0 0, 100% 0)',
                    cursor: 'pointer',
                  }}
                  title={`${m.label} (${formatTimecode(m.time, activeSequence.fps)})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek(m.time);
                  }}
                />
              ))}
            </div>

            {rulerTicks.map((t) => (
              <div key={`grid-${t}`} className="grid-line-v" style={{ left: t * zoom }} />
            ))}

            {/* Track Lanes */}
            {activeSequence.tracks.map((track) => {
              const rowH = TRACK_HEIGHTS[density][track.type];
              const laneClips = clipsByTrack.get(track.id) || [];

              return (
                <div
                  key={track.id}
                  data-track-id={track.id}
                  className={`track-lane ${track.locked ? 'locked' : ''} ${
                    track.hidden ? 'hidden-track' : ''
                  }`}
                  style={{ height: rowH }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => handleLaneDrop(e, track)}
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget && toolMode === 'select') {
                      startMarqueeSelect(e);
                    }
                  }}
                >
                  {laneClips.map((clip) => {
                    const isSelected = selectedClipIdSet.has(clip.id);
                    // Viewport culling: keep DOM O(visible) even on 1-hour timelines with 500+ clips
                    if (
                      !isSelected &&
                      (clip.startTime + clip.duration < viewWindowSec.startSec ||
                        clip.startTime > viewWindowSec.endSec)
                    ) {
                      return null;
                    }
                    const leftPx = clip.startTime * zoom;
                    const widthPx = Math.max(3, clip.duration * zoom);
                    const showCompactDetail = widthPx >= 26;
                    const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
                    const kfTimes = clip.keyframes && widthPx >= 24 ? getAllClipKeyframeTimes(clip) : [];

                    const frameW = Math.max(46, Math.round((rowH - 22) * 1.48));
                    const frameCount =
                      clip.type === 'video' && showCompactDetail
                        ? Math.max(1, Math.min(28, Math.ceil(widthPx / frameW)))
                        : 0;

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
                        {!track.locked && toolMode === 'select' && widthPx >= 18 && (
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

                        {clip.type === 'text' && (
                          <>
                            <Type size={11} style={{ flexShrink: 0, opacity: 0.9 }} />
                            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {clip.text || clip.name}
                            </span>
                          </>
                        )}

                        {clip.type === 'effect' && (
                          <>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
                              <SlidersHorizontal size={11} style={{ flexShrink: 0, opacity: 0.9 }} />
                              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {clip.name}
                              </span>
                            </div>
                            <span className="fx-pill-badge">fx</span>
                          </>
                        )}

                        {clip.type === 'video' && (
                          <>
                            {showCompactDetail && (
                              <div className="video-clip-header">
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{clip.name}</span>
                                {media?.offline && widthPx >= 44 && (
                                  <span
                                    className="clip-trans-tag"
                                    style={{ background: 'rgba(180, 83, 9, 0.9)', color: '#fef3c7' }}
                                  >
                                    OFFLINE
                                  </span>
                                )}
                                {(clip.transitionIn || clip.transitionOut) && widthPx >= 46 && (
                                  <span className="clip-trans-tag">TR</span>
                                )}
                              </div>
                            )}
                            <div className="video-clip-filmstrip" style={{ position: 'relative' }}>
                              {frameCount > 0 && Array.from({ length: frameCount }).map((_, idx) => {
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
                                    decoding="async"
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

                              {/* Embedded video audio waveform strip (Single-path SVG: 98% fewer DOM nodes!) */}
                              {media?.waveform && media.waveform.length > 0 && !clip.audio?.muted && (() => {
                                const bars = Math.max(12, Math.min(72, Math.floor(widthPx / 4)));
                                return (
                                  <svg
                                    viewBox={`0 0 ${bars * 4} 100`}
                                    preserveAspectRatio="none"
                                    style={{
                                      position: 'absolute',
                                      left: 0,
                                      right: 0,
                                      bottom: 0,
                                      width: '100%',
                                      height: 14,
                                      background: 'rgba(10, 26, 20, 0.72)',
                                      pointerEvents: 'none',
                                      display: 'block',
                                    }}
                                  >
                                    <path
                                      d={buildWaveformSvgPath(media.waveform, bars)}
                                      stroke="#5eead4"
                                      strokeWidth="2.4"
                                      strokeLinecap="round"
                                      fill="none"
                                    />
                                  </svg>
                                );
                              })()}

                              {/* Video Transition / Fade Ramp Overlays */}
                              {(clip.transitionIn?.duration ?? 0) > 0.04 && (
                                <svg
                                  className="clip-fade-ramp left"
                                  style={{
                                    width: Math.min(widthPx * 0.45, clip.transitionIn!.duration * zoom),
                                  }}
                                  viewBox="0 0 100 100"
                                  preserveAspectRatio="none"
                                >
                                  <polygon points="0,0 100,0 0,100" fill="rgba(8,8,8,0.68)" />
                                  <line x1="0" y1="100" x2="100" y2="0" stroke="rgba(255,255,255,0.72)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
                                </svg>
                              )}
                              {(clip.transitionOut?.duration ?? 0) > 0.04 && (
                                <svg
                                  className="clip-fade-ramp right"
                                  style={{
                                    width: Math.min(widthPx * 0.45, clip.transitionOut!.duration * zoom),
                                  }}
                                  viewBox="0 0 100 100"
                                  preserveAspectRatio="none"
                                >
                                  <polygon points="0,0 100,0 100,100" fill="rgba(8,8,8,0.68)" />
                                  <line x1="0" y1="0" x2="100" y2="100" stroke="rgba(255,255,255,0.72)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
                                </svg>
                              )}

                              {/* Interactive Video Fade-In / Fade-Out Corner Handles */}
                              {!track.locked && toolMode === 'select' && widthPx > 46 && (
                                <>
                                  <div
                                    className={`clip-fade-handle left ${(clip.transitionIn?.duration ?? 0) > 0.04 ? 'active' : ''}`}
                                    style={{
                                      left: Math.min(
                                        Math.max(4, widthPx * 0.45 - 5),
                                        Math.max(4, (clip.transitionIn?.duration ?? 0) * zoom - 5)
                                      ),
                                    }}
                                    title="Drag to adjust Video Fade In · Double-click to reset"
                                    onMouseDown={(e) => startDragFade(e, clip, track, 'in')}
                                    onDoubleClick={(e) => resetClipFade(e, clip, track, 'in')}
                                  />
                                  <div
                                    className={`clip-fade-handle right ${(clip.transitionOut?.duration ?? 0) > 0.04 ? 'active' : ''}`}
                                    style={{
                                      right: Math.min(
                                        Math.max(4, widthPx * 0.45 - 5),
                                        Math.max(4, (clip.transitionOut?.duration ?? 0) * zoom - 5)
                                      ),
                                    }}
                                    title="Drag to adjust Video Fade Out · Double-click to reset"
                                    onMouseDown={(e) => startDragFade(e, clip, track, 'out')}
                                    onDoubleClick={(e) => resetClipFade(e, clip, track, 'out')}
                                  />
                                </>
                              )}
                            </div>
                          </>
                        )}

                        {clip.type === 'audio' && (
                          <>
                            {showCompactDetail && <div className="audio-clip-header">{clip.name}</div>}
                            <div className="audio-waveform-wrap" style={{ position: 'relative' }}>
                              {widthPx >= 18 && (() => {
                                const bars = Math.max(10, Math.min(90, Math.floor(widthPx / 3.5)));
                                return (
                                  <svg
                                    viewBox={`0 0 ${bars * 4} 100`}
                                    preserveAspectRatio="none"
                                    style={{ width: '100%', height: '100%', display: 'block', pointerEvents: 'none' }}
                                  >
                                    <path
                                      d={buildWaveformSvgPath(media?.waveform, bars)}
                                      stroke="#45d19e"
                                      strokeWidth="2.3"
                                      strokeLinecap="round"
                                      fill="none"
                                      opacity="0.88"
                                    />
                                  </svg>
                                );
                              })()}

                              {/* Interactive Audio Fade In / Fade Out SVG Envelopes */}
                              {(clip.audio?.fadeIn ?? 0) > 0.04 && (
                                <svg
                                  className="clip-fade-ramp left"
                                  style={{
                                    width: Math.min(widthPx * 0.45, clip.audio!.fadeIn * zoom),
                                  }}
                                  viewBox="0 0 100 100"
                                  preserveAspectRatio="none"
                                >
                                  <polygon points="0,0 100,0 0,100" fill="rgba(8,14,11,0.72)" />
                                  <line x1="0" y1="100" x2="100" y2="0" stroke="rgba(255,255,255,0.78)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                                </svg>
                              )}
                              {(clip.audio?.fadeOut ?? 0) > 0.04 && (
                                <svg
                                  className="clip-fade-ramp right"
                                  style={{
                                    width: Math.min(widthPx * 0.45, clip.audio!.fadeOut * zoom),
                                  }}
                                  viewBox="0 0 100 100"
                                  preserveAspectRatio="none"
                                >
                                  <polygon points="0,0 100,0 100,100" fill="rgba(8,14,11,0.72)" />
                                  <line x1="0" y1="0" x2="100" y2="100" stroke="rgba(255,255,255,0.78)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                                </svg>
                              )}

                              {!track.locked && toolMode === 'select' && widthPx > 42 && (
                                <>
                                  <div
                                    className={`clip-fade-handle left ${(clip.audio?.fadeIn ?? 0) > 0.04 ? 'active' : ''}`}
                                    style={{
                                      left: Math.min(
                                        Math.max(4, widthPx * 0.45 - 5),
                                        Math.max(4, (clip.audio?.fadeIn ?? 0) * zoom - 5)
                                      ),
                                    }}
                                    title="Drag to adjust Audio Fade In · Double-click to reset"
                                    onMouseDown={(e) => startDragFade(e, clip, track, 'in')}
                                    onDoubleClick={(e) => resetClipFade(e, clip, track, 'in')}
                                  />
                                  <div
                                    className={`clip-fade-handle right ${(clip.audio?.fadeOut ?? 0) > 0.04 ? 'active' : ''}`}
                                    style={{
                                      right: Math.min(
                                        Math.max(4, widthPx * 0.45 - 5),
                                        Math.max(4, (clip.audio?.fadeOut ?? 0) * zoom - 5)
                                      ),
                                    }}
                                    title="Drag to adjust Audio Fade Out · Double-click to reset"
                                    onMouseDown={(e) => startDragFade(e, clip, track, 'out')}
                                    onDoubleClick={(e) => resetClipFade(e, clip, track, 'out')}
                                  />
                                </>
                              )}
                            </div>
                          </>
                        )}

                        {/* Keyframe Diamonds Rendered Inside Clip */}
                        {kfTimes.map((kt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="clip-kf-marker"
                            style={{ left: Math.min(widthPx - 8, Math.max(4, kt * zoom)) }}
                            title={`Keyframe at +${kt.toFixed(2)}s (Click to jump)`}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectClips([clip.id]);
                              onSeek(clip.startTime + kt);
                            }}
                          />
                        ))}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* Marquee Selection Rectangle */}
            {marquee && (
              <div
                className="marquee-selection-box"
                style={{
                  left: marquee.x,
                  top: marquee.y,
                  width: marquee.w,
                  height: marquee.h,
                }}
              />
            )}

            {snapLineTime !== null && (
              <div className="snap-indicator-line" style={{ left: snapLineTime * zoom }} />
            )}

            <div
              ref={skimmerLineRef}
              className="ruler-skimmer-line"
              style={{ left: 0, display: 'none' }}
            />

            {/* GPU-Composited 60fps Playhead */}
            <div
              ref={playheadRef}
              className="playhead-line"
              style={{ left: 0, transform: `translate3d(${currentTime * zoom}px, 0, 0)` }}
            >
              <div className="playhead-cap" onMouseDown={startScrubRuler} />
            </div>
          </div>
        </div>
      </div>

      <div ref={dragHudRef} className="clip-drag-hud" style={{ display: 'none' }} />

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
              top: Math.min(contextMenu.y, window.innerHeight - 200),
              zIndex: 140,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="dropdown-item"
              onClick={() => {
                onSplitAtTime(playbackClock.time, target.id);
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
            {target.type === 'video' && (
              <>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onInsertFreezeFrame(target.id);
                    setContextMenu(null);
                  }}
                >
                  <span>Insert Freeze Frame (2s)</span>
                  <span className="dropdown-shortcut">⇧F</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onDetachAudio(target.id);
                    setContextMenu(null);
                  }}
                >
                  <span>Detach Audio to Track</span>
                </button>
              </>
            )}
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
                onDeleteClips([target.id], false);
                setContextMenu(null);
              }}
            >
              <span>Delete Clip</span>
              <span className="dropdown-shortcut">⌫</span>
            </button>
            <button
              className="dropdown-item danger"
              onClick={() => {
                onDeleteClips([target.id], true);
                setContextMenu(null);
              }}
            >
              <span>Ripple Delete (Close Gap)</span>
              <span className="dropdown-shortcut">⇧⌫</span>
            </button>
          </div>
        );
      })()}
    </section>
  );
}

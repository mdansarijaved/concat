'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Cpu,
  Download,
  Frame,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Monitor,
  Move,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Trash2,
} from 'lucide-react';
import {
  STUDIO_FPS_OPTIONS,
  STUDIO_RESOLUTION_PRESETS,
  type ResolutionCategory,
} from '../data/resolutionPresets';
import {
  EffectPresetId,
  EngineStats,
  MediaItem,
  Sequence,
  TimelineClip,
} from '../types/editor';
import { createEffectFromPreset, EFFECT_PRESETS } from '../data/initialProject';
import { evaluateClipTransform, upsertOrRemoveKeyframe } from '../engine/keyframes';
import { playbackClock } from '../engine/playbackClock';
import { StereoBroadcastMeter } from './StereoBroadcastMeter';
import { HybridCompositor } from '../engine/webgpuCompositor';
import { aiSegmentationEngine } from '../engine/aiSegmentation';
import { aggregateEffectsAtTime, applyGradeToPixelBuffer } from '../engine/gradeUtils';
import { renderCompositeFrame as renderCanvas2DFrame } from '../utils/compositor';
import { audioEngine } from '../utils/audioEngine';
import { mediaCache } from '../utils/mediaLoader';
import { clamp, formatTimecode, parseTimecode } from '../utils/timecode';

interface PreviewPanelProps {
  sequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  shuttleRate: number;
  loopRange: boolean;
  selectedClip: TimelineClip | null;
  safeGuides: boolean;
  hoverEffectPreset: EffectPresetId | null;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onSeek: (time: number) => void;
  onSelectClip: (clipId: string | null) => void;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onCommitDragHistory: (label?: string) => void;
  onSetSequenceFormat: (width: number, height: number, fps?: number) => void;
  onToggleSafeGuides: () => void;
  grabStillTrigger?: number;
}

type QualityMode = '4K Native' | 'Full' | 'Half' | 'Quarter';

export function PreviewPanel({
  sequence,
  mediaMap,
  currentTime,
  totalDuration,
  isPlaying,
  shuttleRate,
  loopRange,
  selectedClip,
  safeGuides,
  hoverEffectPreset,
  onTogglePlay,
  onToggleLoop,
  onSeek,
  onSelectClip,
  onUpdateClip,
  onCommitDragHistory,
  onSetSequenceFormat,
  onToggleSafeGuides,
  grabStillTrigger = 0,
}: PreviewPanelProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositorRef = useRef<HybridCompositor | null>(null);

  // Direct DOM refs for zero-React-rerender 60fps updates
  const timeInputRef = useRef<HTMLInputElement>(null);
  const vuLeftRef = useRef<HTMLDivElement>(null);
  const vuRightRef = useRef<HTMLDivElement>(null);
  const overlayBoxRef = useRef<HTMLDivElement>(null);
  const overlayBadgeRef = useRef<HTMLDivElement>(null);
  const videoBoxRef = useRef<HTMLDivElement>(null);
  const videoBadgeRef = useRef<HTMLDivElement>(null);
  const lastTcStrRef = useRef('');

  const [stageSize, setStageSize] = useState({ width: 640, height: 360 });
  const [quality, setQuality] = useState<QualityMode>('Half');
  const [preferWebGPU, setPreferWebGPU] = useState(true);
  const [compositorEpoch, setCompositorEpoch] = useState(0);
  const [splitCompare, setSplitCompare] = useState(false);
  const [splitPosition, setSplitPosition] = useState(0.5);
  const [stillGallery, setStillGallery] = useState<
    { id: string; dataUrl: string; timecode: string; label: string }[]
  >([]);
  const [activeRefStillId, setActiveRefStillId] = useState<string | null>(null);
  const [stillFlash, setStillFlash] = useState(false);
  const [maskHudText, setMaskHudText] = useState<string | null>(null);
  const [showTransformGizmo, setShowTransformGizmo] = useState(true);
  const [openMenu, setOpenMenu] = useState<'res' | 'guides' | 'aspect' | 'quality' | 'gpu' | 'stills' | null>(
    null
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mediaRevision, setMediaRevision] = useState(0);
  const [isEditingTime, setIsEditingTime] = useState(false);
  const [timeDraft, setTimeDraft] = useState(() => formatTimecode(currentTime, sequence.fps));
  const [inlineEditingText, setInlineEditingText] = useState(false);
  const [snapGuide, setSnapGuide] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });

  const [engineStats, setEngineStats] = useState<EngineStats>({
    backend: 'webgpu',
    adapterName: 'Initializing GPU…',
    fps: 60,
    frameTimeMs: 0.8,
    gpuWidth: 1920,
    gpuHeight: 1080,
    droppedFrames: 0,
  });

  const effectiveSequence = useMemo<Sequence>(() => {
    if (!hoverEffectPreset) return sequence;
    const fxTrack = sequence.tracks.find((t) => t.type === 'effect') || sequence.tracks[0];
    const nonEffectClips = sequence.clips.filter((c) => c.type !== 'effect');
    return {
      ...sequence,
      clips: [
        ...nonEffectClips,
        {
          id: '__hover_preview_fx__',
          trackId: fxTrack.id,
          type: 'effect',
          name: EFFECT_PRESETS[hoverEffectPreset].label,
          startTime: 0,
          duration: 3600,
          trimStart: 0,
          sourceDuration: 3600,
          effect: createEffectFromPreset(hoverEffectPreset),
        },
      ],
    };
  }, [sequence, hoverEffectPreset]);

  // Latest state refs so 60fps clock callback never goes stale
  const seqRef = useRef(effectiveSequence);
  const mediaMapRef = useRef(mediaMap);
  const safeGuidesRef = useRef(safeGuides);
  const splitCompareRef = useRef(splitCompare);
  const splitPositionRef = useRef(splitPosition);
  const qualityRef = useRef(quality);
  const selectedClipRef = useRef(selectedClip);
  const isEditingTimeRef = useRef(isEditingTime);
  seqRef.current = effectiveSequence;
  mediaMapRef.current = mediaMap;
  safeGuidesRef.current = safeGuides;
  splitCompareRef.current = splitCompare;
  splitPositionRef.current = splitPosition;
  qualityRef.current = quality;
  selectedClipRef.current = selectedClip;
  isEditingTimeRef.current = isEditingTime;

  // Compute fitted display rectangle
  const displayBox = useMemo(() => {
    const aspect = sequence.width / Math.max(1, sequence.height);
    const padW = Math.max(140, stageSize.width - 52);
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

  const displayBoxRef = useRef(displayBox);
  displayBoxRef.current = displayBox;

  const getRenderResolution = useCallback(
    (q: QualityMode, box: { width: number; height: number }, seq: Sequence) => {
      if (q === '4K Native') {
        return { w: seq.width, h: seq.height };
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = q === 'Full' ? 1.0 : q === 'Half' ? 0.72 : 0.42;
      const maxDim = q === 'Full' ? 2560 : q === 'Half' ? 1600 : 854;
      let w = Math.max(320, Math.round(box.width * dpr * scale));
      let h = Math.max(180, Math.round(box.height * dpr * scale));
      if (w > maxDim || h > maxDim) {
        const k = maxDim / Math.max(w, h);
        w = Math.round(w * k);
        h = Math.round(h * k);
      }
      return { w, h };
    },
    []
  );

  // Sync overlay DOM boxes directly (fast path for 60fps keyframe motion)
  const syncOverlayDom = useCallback((t: number) => {
    const comp = compositorRef.current;
    const clip = selectedClipRef.current;
    const seq = seqRef.current;
    const box = displayBoxRef.current;

    const textBoxEl = overlayBoxRef.current;
    if (textBoxEl) {
      if (!comp || !clip || clip.type !== 'text' || clip.disabled) {
        textBoxEl.style.display = 'none';
      } else {
        const track = seq.tracks.find((tr) => tr.id === clip.trackId);
        const visible =
          !track?.hidden && t >= clip.startTime && t <= clip.startTime + clip.duration;
        const m = visible ? comp.measureTextForDisplay(clip, box.width, box.height, t) : null;
        if (!m) {
          textBoxEl.style.display = 'none';
        } else {
          textBoxEl.style.display = 'block';
          textBoxEl.style.left = `${m.centerX - m.width / 2}px`;
          textBoxEl.style.top = `${m.centerY - m.height / 2}px`;
          textBoxEl.style.width = `${m.width}px`;
          textBoxEl.style.height = `${m.height}px`;
          textBoxEl.style.transform = `rotate(${m.rotation}deg)`;
          if (overlayBadgeRef.current) {
            overlayBadgeRef.current.textContent = `${Math.round(m.scale)}% · ${Math.round(m.rotation)}°`;
          }
        }
      }
    }

    const vidBoxEl = videoBoxRef.current;
    if (vidBoxEl) {
      if (!clip || clip.type !== 'video' || clip.disabled) {
        vidBoxEl.style.display = 'none';
      } else {
        const track = seq.tracks.find((tr) => tr.id === clip.trackId);
        const visible =
          !track?.hidden && t >= clip.startTime && t <= clip.startTime + clip.duration;
        if (!visible) {
          vidBoxEl.style.display = 'none';
        } else {
          const tr = evaluateClipTransform(clip, t);
          const scaleFactor = clamp(tr.scale / 100, 0.1, 3.0);
          const w = Math.max(24, box.width * scaleFactor - 4);
          const h = Math.max(18, box.height * scaleFactor - 4);
          const cx = box.width * (0.5 + tr.x);
          const cy = box.height * (0.5 + tr.y);
          vidBoxEl.style.display = 'block';
          vidBoxEl.style.left = `${cx - w / 2}px`;
          vidBoxEl.style.top = `${cy - h / 2}px`;
          vidBoxEl.style.width = `${w}px`;
          vidBoxEl.style.height = `${h}px`;
          vidBoxEl.style.transform = `rotate(${tr.rotation}deg)`;
          if (videoBadgeRef.current) {
            videoBadgeRef.current.textContent = `${Math.round(tr.scale)}% · ${Math.round(tr.rotation)}°`;
          }
        }
      }
    }
  }, []);

  // Core frame render function (called by 60fps clock AND on state edits)
  const renderNow = useCallback(
    (t: number, playing: boolean) => {
      const comp = compositorRef.current;
      if (!comp) return;
      const seq = seqRef.current;
      const box = displayBoxRef.current;
      const { w, h } = getRenderResolution(qualityRef.current, box, seq);

      const costMs = comp.render(w, h, seq, t, mediaMapRef.current, {
        isPlaying: playing,
        safeGuides: safeGuidesRef.current,
        splitCompare: splitCompareRef.current,
        splitPosition: splitPositionRef.current,
      });
      playbackClock.recordRenderCost(costMs);

      // Direct DOM updates (zero React re-renders!)
      if (!isEditingTimeRef.current && timeInputRef.current) {
        const nextTc = formatTimecode(t, seq.fps);
        if (lastTcStrRef.current !== nextTc) {
          lastTcStrRef.current = nextTc;
          timeInputRef.current.value = nextTc;
        }
      }

      syncOverlayDom(t);

      // Update live Stereo VU Audio Meter bars
      if (vuLeftRef.current && vuRightRef.current) {
        const levels = playing ? audioEngine.getMeterLevels() : { left: 0, right: 0 };
        vuLeftRef.current.style.height = `${Math.round(levels.left * 100)}%`;
        vuRightRef.current.style.height = `${Math.round(levels.right * 100)}%`;
      }
    },
    [getRenderResolution, syncOverlayDom]
  );

  // Initialize fresh canvas & WebGPU/Canvas2D HybridCompositor whenever backend preference changes
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    let cancelled = false;

    // A canvas cannot switch context type from webgpu <-> 2d once bound, so mount a clean canvas element
    const canvas = document.createElement('canvas');
    canvas.className = 'preview-canvas';
    host.innerHTML = '';
    host.appendChild(canvas);
    canvasRef.current = canvas;

    const comp = new HybridCompositor(canvas);
    compositorRef.current = comp;

    comp
      .init(preferWebGPU, () => {
        if (!cancelled) {
          setCompositorEpoch((e) => e + 1);
        }
      })
      .then(({ backend, adapterName }) => {
      if (cancelled) {
        comp.dispose();
        return;
      }
      const { w, h } = getRenderResolution(qualityRef.current, displayBoxRef.current, seqRef.current);
      setEngineStats((prev) => ({
        ...prev,
        backend,
        adapterName,
        gpuWidth: w,
        gpuHeight: h,
      }));
      renderNow(playbackClock.time, playbackClock.isPlaying);
    });

    return () => {
      cancelled = true;
      comp.dispose();
      compositorRef.current = null;
    };
  }, [preferWebGPU, compositorEpoch, getRenderResolution, renderNow]);

  // Subscribe directly to the 60fps playback clock
  useEffect(() => {
    const unsubFrame = playbackClock.subscribeFrame((t, playing) => {
      renderNow(t, playing);
    });
    const unsubStats = playbackClock.subscribeStats((fps, frameTimeMs, droppedFrames) => {
      const { w, h } = getRenderResolution(qualityRef.current, displayBoxRef.current, seqRef.current);
      setEngineStats((prev) => ({
        ...prev,
        fps,
        frameTimeMs,
        droppedFrames,
        gpuWidth: w,
        gpuHeight: h,
      }));
    });
    return () => {
      unsubFrame();
      unsubStats();
    };
  }, [getRenderResolution, renderNow]);

  // Re-render GPU frame ONLY when visual pixels or render target actually change
  useEffect(() => {
    renderNow(playbackClock.time, playbackClock.isPlaying);
    const { w, h } = getRenderResolution(quality, displayBox, sequence);
    setEngineStats((prev) =>
      prev.gpuWidth === w && prev.gpuHeight === h ? prev : { ...prev, gpuWidth: w, gpuHeight: h }
    );
  }, [
    effectiveSequence,
    mediaMap,
    displayBox,
    quality,
    safeGuides,
    splitCompare,
    splitPosition,
    mediaRevision,
    renderNow,
    getRenderResolution,
  ]);

  // Selection & Gizmo toggles only update lightweight overlay DOM (zero GPU pass!)
  useEffect(() => {
    syncOverlayDom(playbackClock.time);
  }, [selectedClip, showTransformGizmo, displayBox, syncOverlayDom]);

  // Trigger re-render when media assets, AI cutout mattes, or web fonts finish loading
  useEffect(() => {
    const unsubMedia = mediaCache.subscribe(() => setMediaRevision((r) => r + 1));
    const unsubAi = aiSegmentationEngine.subscribe(() => setMediaRevision((r) => r + 1));
    if (typeof document !== 'undefined' && document.fonts) {
      document.fonts.ready.then(() => setMediaRevision((r) => r + 1));
    }
    return () => {
      unsubMedia();
      unsubAi();
    };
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

  // Repaint WebGPU swapchain immediately when returning to the studio tab (prevents blank/white macOS Metal frame)
  useEffect(() => {
    const onRestore = () => {
      if (document.visibilityState === 'visible') {
        renderNow(playbackClock.time, playbackClock.isPlaying);
      }
    };
    document.addEventListener('visibilitychange', onRestore);
    window.addEventListener('focus', onRestore);
    return () => {
      document.removeEventListener('visibilitychange', onRestore);
      window.removeEventListener('focus', onRestore);
    };
  }, [renderNow]);

  // Close popovers on outside click
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Direct Canvas Hit-Test for selecting visible text clips
  const handleStageCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    setInlineEditingText(false);
    const comp = compositorRef.current;
    const canvas = canvasRef.current;
    if (!comp || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const t = playbackClock.time;

    const visibleTrackIds = new Set(sequence.tracks.filter((tr) => !tr.hidden).map((tr) => tr.id));
    const textClips = sequence.clips.filter(
      (c) =>
        c.type === 'text' &&
        !c.disabled &&
        visibleTrackIds.has(c.trackId) &&
        t >= c.startTime &&
        t <= c.startTime + c.duration
    );

    for (const clip of textClips) {
      const m = comp.measureTextForDisplay(clip, displayBox.width, displayBox.height, t);
      if (
        m &&
        Math.abs(clickX - m.centerX) <= m.width / 2 + 8 &&
        Math.abs(clickY - m.centerY) <= m.height / 2 + 8
      ) {
        onSelectClip(clip.id);
        return;
      }
    }
  };

  // Determine whether selected video clip is active for direct on-canvas transform gizmo
  const activeSelectedVideoClip = useMemo(() => {
    if (!showTransformGizmo || !selectedClip || selectedClip.type !== 'video' || selectedClip.disabled) {
      return null;
    }
    const track = sequence.tracks.find((tr) => tr.id === selectedClip.trackId);
    if (track?.hidden) return null;
    return selectedClip;
  }, [showTransformGizmo, selectedClip, sequence.tracks]);

  // Direct on-canvas pan for Video clip (with magnetic snap-to-center guides)
  const startMoveVideo = (e: React.MouseEvent) => {
    if (!activeSelectedVideoClip) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const startX = e.clientX;
    const startY = e.clientY;
    const t = playbackClock.time;
    const localT = clamp(t - activeSelectedVideoClip.startTime, 0, activeSelectedVideoClip.duration);
    const baseTr = evaluateClipTransform(activeSelectedVideoClip, t);

    const onMove = (ev: MouseEvent) => {
      const dx = (ev.clientX - startX) / displayBox.width;
      const dy = (ev.clientY - startY) / displayBox.height;
      let nextX = clamp(baseTr.x + dx, -0.85, 0.85);
      let nextY = clamp(baseTr.y + dy, -0.85, 0.85);

      const snapV = Math.abs(nextX) < 0.018;
      const snapH = Math.abs(nextY) < 0.018;
      if (snapV) nextX = 0;
      if (snapH) nextY = 0;
      setSnapGuide((prev) => (prev.v === snapV && prev.h === snapH ? prev : { v: snapV, h: snapH }));

      onUpdateClip(
        activeSelectedVideoClip.id,
        (c) => {
          let next: TimelineClip = { ...c, transform: { ...baseTr, x: nextX, y: nextY } };
          if (c.keyframes?.x?.length) next = upsertOrRemoveKeyframe(next, 'x', localT, nextX, 'upsert');
          if (c.keyframes?.y?.length) next = upsertOrRemoveKeyframe(next, 'y', localT, nextY, 'upsert');
          return next;
        },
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

  // Direct on-canvas corner scale for Video clip
  const startResizeVideo = (e: React.MouseEvent, signX: number, signY: number) => {
    if (!activeSelectedVideoClip) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const startX = e.clientX;
    const startY = e.clientY;
    const t = playbackClock.time;
    const localT = clamp(t - activeSelectedVideoClip.startTime, 0, activeSelectedVideoClip.duration);
    const baseTr = evaluateClipTransform(activeSelectedVideoClip, t);

    const onMove = (ev: MouseEvent) => {
      const dx = (ev.clientX - startX) * signX;
      const dy = (ev.clientY - startY) * signY;
      const delta = (dx + dy) / 2.6;
      let nextScale = clamp(Math.round(baseTr.scale + delta), 12, 250);
      if (Math.abs(nextScale - 100) <= 2) nextScale = 100;

      onUpdateClip(
        activeSelectedVideoClip.id,
        (c) => {
          let next: TimelineClip = { ...c, transform: { ...baseTr, scale: nextScale } };
          if (c.keyframes?.scale?.length) {
            next = upsertOrRemoveKeyframe(next, 'scale', localT, nextScale, 'upsert');
          }
          return next;
        },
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

  // Direct on-canvas rotation knob for Video clip
  const startRotateVideo = (e: React.MouseEvent) => {
    if (!activeSelectedVideoClip || !canvasRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const t = playbackClock.time;
    const localT = clamp(t - activeSelectedVideoClip.startTime, 0, activeSelectedVideoClip.duration);
    const baseTr = evaluateClipTransform(activeSelectedVideoClip, t);
    const rect = canvasRef.current.getBoundingClientRect();
    const cx = rect.left + displayBox.width * (0.5 + baseTr.x);
    const cy = rect.top + displayBox.height * (0.5 + baseTr.y);

    const onMove = (ev: MouseEvent) => {
      const angleRad = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      let deg = Math.round((angleRad * 180) / Math.PI + 90);
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;
      for (const snapDeg of [-90, -45, 0, 45, 90]) {
        if (Math.abs(deg - snapDeg) <= 3) {
          deg = snapDeg;
          break;
        }
      }
      onUpdateClip(
        activeSelectedVideoClip.id,
        (c) => {
          let next: TimelineClip = { ...c, transform: { ...baseTr, rotation: deg } };
          if (c.keyframes?.rotation?.length) {
            next = upsertOrRemoveKeyframe(next, 'rotation', localT, deg, 'upsert');
          }
          return next;
        },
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

  const resetVideoTransform = (e: React.MouseEvent) => {
    if (!activeSelectedVideoClip) return;
    e.stopPropagation();
    onUpdateClip(activeSelectedVideoClip.id, (c) => ({
      ...c,
      transform: {
        ...(c.transform || evaluateClipTransform(c, playbackClock.time)),
        x: 0,
        y: 0,
        scale: 100,
        rotation: 0,
      },
    }));
  };

  // Determine whether selected text clip is active
  const activeSelectedTextClip = useMemo(() => {
    if (!selectedClip || selectedClip.type !== 'text' || selectedClip.disabled) return null;
    const track = sequence.tracks.find((tr) => tr.id === selectedClip.trackId);
    if (track?.hidden) return null;
    return selectedClip;
  }, [selectedClip, sequence.tracks]);

  // Drag to move caption box
  const startMoveOverlay = (e: React.MouseEvent) => {
    if (!activeSelectedTextClip || inlineEditingText) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const startX = e.clientX;
    const startY = e.clientY;
    const t = playbackClock.time;
    const baseTr = evaluateClipTransform(activeSelectedTextClip, t);

    const onMove = (ev: MouseEvent) => {
      const dx = (ev.clientX - startX) / displayBox.width;
      const dy = (ev.clientY - startY) / displayBox.height;
      let nextX = clamp(baseTr.x + dx, -0.48, 0.48);
      let nextY = clamp(baseTr.y + dy, -0.48, 0.48);

      const snapV = Math.abs(nextX) < 0.018;
      const snapH = Math.abs(nextY) < 0.018;
      if (snapV) nextX = 0;
      if (snapH) nextY = 0;
      setSnapGuide((prev) => (prev.v === snapV && prev.h === snapH ? prev : { v: snapV, h: snapH }));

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

  // Drag handle to scale caption
  const startResizeOverlay = (e: React.MouseEvent, signX: number, signY: number) => {
    if (!activeSelectedTextClip) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const startX = e.clientX;
    const startY = e.clientY;
    const baseTr = evaluateClipTransform(activeSelectedTextClip, playbackClock.time);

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

  // Drag rotation knob
  const startRotateOverlay = (e: React.MouseEvent) => {
    if (!activeSelectedTextClip || !canvasRef.current || !compositorRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    onCommitDragHistory();

    const t = playbackClock.time;
    const m = compositorRef.current.measureTextForDisplay(
      activeSelectedTextClip,
      displayBox.width,
      displayBox.height,
      t
    );
    if (!m) return;

    const rect = canvasRef.current.getBoundingClientRect();
    const cx = rect.left + m.centerX;
    const cy = rect.top + m.centerY;
    const baseTr = evaluateClipTransform(activeSelectedTextClip, t);

    const onMove = (ev: MouseEvent) => {
      const angleRad = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      let deg = Math.round((angleRad * 180) / Math.PI + 90);
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;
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
  const inlinePos = useMemo(() => {
    if (!inlineEditingText || !activeSelectedTextClip || !compositorRef.current) return null;
    return compositorRef.current.measureTextForDisplay(
      activeSelectedTextClip,
      displayBox.width,
      displayBox.height,
      playbackClock.time
    );
  }, [inlineEditingText, activeSelectedTextClip, displayBox.width, displayBox.height]);

  const activeRefStill = stillGallery.find((s) => s.id === activeRefStillId) || null;

  const handleGrabStill = useCallback(() => {
    const canvas = canvasRef.current;
    const comp = compositorRef.current;
    if (!canvas || !comp) return;
    const t = playbackClock.time;
    const seq = seqRef.current;
    const mMap = mediaMapRef.current;

    comp.render(canvas.width, canvas.height, seq, t, mMap, {
      isPlaying: false,
      safeGuides: false,
      splitCompare: false,
      splitPosition: 0.5,
    });

    let dataUrl = '';
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch {
      dataUrl = '';
    }

    // Bulletproof fallback: if WebGPU swapchain returned an empty/tiny PNG, render full graded frame via Canvas2D + CPU parity!
    if (!dataUrl || dataUrl.length < 2500) {
      try {
        const snap = document.createElement('canvas');
        const scale = Math.min(1, 1280 / Math.max(seq.width, seq.height));
        snap.width = Math.max(160, Math.round(seq.width * scale));
        snap.height = Math.max(90, Math.round(seq.height * scale));
        const sctx = snap.getContext('2d', { willReadFrequently: true });
        if (sctx) {
          const visibleIds = new Set(seq.tracks.filter((tr) => !tr.hidden).map((tr) => tr.id));
          const activeFx = seq.clips.filter(
            (c) => !c.disabled && c.type === 'effect' && c.effect && visibleIds.has(c.trackId) && t >= c.startTime && t <= c.startTime + c.duration
          );
          const grade = aggregateEffectsAtTime(activeFx, t);
          renderCanvas2DFrame(sctx, snap.width, snap.height, { ...seq, clips: seq.clips.filter((c) => c.type === 'video') }, t, mMap);
          const imgData = sctx.getImageData(0, 0, snap.width, snap.height);
          applyGradeToPixelBuffer(imgData.data, grade, snap.width, snap.height);
          sctx.putImageData(imgData, 0, 0);
          renderCanvas2DFrame(sctx, snap.width, snap.height, { ...seq, clips: seq.clips.filter((c) => c.type === 'text') }, t, mMap);
          dataUrl = snap.toDataURL('image/png');
        }
      } catch {
        return;
      }
    }

    if (!dataUrl || dataUrl.length < 100) return;
    const tc = formatTimecode(t, sequence.fps);
    const id = `still_${Date.now()}`;
    setStillGallery((prev) => [
      { id, dataUrl, timecode: tc, label: `Still ${prev.length + 1}` },
      ...prev.slice(0, 11),
    ]);
    setStillFlash(true);
    window.setTimeout(() => setStillFlash(false), 180);
  }, [sequence.fps]);

  const lastStillTriggerRef = useRef(grabStillTrigger);
  useEffect(() => {
    if (grabStillTrigger !== lastStillTriggerRef.current) {
      lastStillTriggerRef.current = grabStillTrigger;
      handleGrabStill();
    }
  }, [grabStillTrigger, handleGrabStill]);

  const downloadStillPng = useCallback((still: { dataUrl: string; timecode: string; label: string }) => {
    const a = document.createElement('a');
    a.href = still.dataUrl;
    a.download = `concat_${still.label.toLowerCase().replace(/\s+/g, '_')}_${still.timecode.replace(/:/g, '-')}.png`;
    a.click();
  }, []);

  return (
    <section className="studio-panel preview-panel" ref={panelRef}>
      {/* Top Preview Header */}
      <div className="preview-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="preview-label">Preview</span>

          {/* Subtle Hardware GPU Telemetry Pill */}
          <div style={{ position: 'relative' }}>
            <button
              className="gpu-pill-btn"
              onClick={() => setOpenMenu(openMenu === 'gpu' ? null : 'gpu')}
              title="GPU Compositor & 4K60 Telemetry"
            >
              <span
                className="gpu-dot"
                style={{
                  background:
                    engineStats.backend === 'webgpu'
                      ? '#4ade80'
                      : engineStats.backend === 'webgl2'
                      ? '#f26353'
                      : '#f59e0b',
                }}
              />
              <span>
                {engineStats.backend === 'webgpu'
                  ? 'WebGPU'
                  : engineStats.backend === 'webgl2'
                  ? 'WebGL2 GPU'
                  : 'Canvas2D'}
              </span>
              {isPlaying && (
                <span style={{ color: 'var(--text-muted)', marginLeft: 2 }}>
                  {engineStats.fps}fps
                </span>
              )}
            </button>

            {openMenu === 'gpu' && (
              <div className="dropdown-menu" style={{ minWidth: 292, padding: 10, gap: 7 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11.5 }}>
                  <Cpu size={13} color="#f26353" />
                  <span>4K 60fps Hardware Render Engine</span>
                </div>
                <div className="gpu-stat-row">
                  <span>Backend</span>
                  <span
                    style={{
                      color:
                        engineStats.backend === 'webgpu'
                          ? '#4ade80'
                          : engineStats.backend === 'webgl2'
                          ? '#f26353'
                          : '#fbbf24',
                    }}
                  >
                    {engineStats.backend === 'webgpu'
                      ? 'WebGPU WGSL'
                      : engineStats.backend === 'webgl2'
                      ? 'WebGL2 GLSL 300 es'
                      : 'Canvas 2D Fallback'}
                  </span>
                </div>
                <div className="gpu-stat-row">
                  <span>Adapter</span>
                  <span style={{ maxWidth: 185, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>
                    {engineStats.adapterName}
                  </span>
                </div>
                <div className="gpu-stat-row">
                  <span>Surface Buffer</span>
                  <span>
                    {engineStats.gpuWidth} × {engineStats.gpuHeight}
                  </span>
                </div>
                <div className="gpu-stat-row">
                  <span>Frame Pacing</span>
                  <span>
                    {engineStats.fps} fps · {engineStats.frameTimeMs} ms
                  </span>
                </div>
                <div className="gpu-stat-row">
                  <span>Dropped Frames</span>
                  <span>{engineStats.droppedFrames}</span>
                </div>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setPreferWebGPU((v) => !v);
                    setOpenMenu(null);
                  }}
                >
                  <span>Hardware GPU Shaders</span>
                  <span style={{ color: preferWebGPU ? '#f26353' : 'var(--text-muted)', fontSize: 10 }}>
                    {preferWebGPU ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>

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
            <div
              className="dropdown-menu"
              style={{
                left: '50%',
                transform: 'translateX(-50%)',
                minWidth: 278,
                maxHeight: 360,
                overflowY: 'auto',
              }}
            >
              <div style={{ padding: '4px 8px 6px', borderBottom: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Frame Rate
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {STUDIO_FPS_OPTIONS.map((opt) => (
                    <button
                      key={opt.fps}
                      type="button"
                      className={`timeline-tab ${sequence.fps === opt.fps ? 'active' : ''}`}
                      style={{ fontSize: 10.5, padding: '2px 7px', height: 22 }}
                      onClick={() => {
                        onSetSequenceFormat(sequence.width, sequence.height, opt.fps);
                        setOpenMenu(null);
                      }}
                    >
                      {opt.fps}
                    </button>
                  ))}
                </div>
              </div>
              {(['Broadcast & Web', 'Cinema', 'Ultrawide', 'Social & Mobile', 'Legacy'] as ResolutionCategory[]).map((cat) => (
                <div key={cat}>
                  <div
                    style={{
                      padding: '6px 10px 2px',
                      fontSize: 10,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    {cat}
                  </div>
                  {STUDIO_RESOLUTION_PRESETS.filter((p) => p.category === cat).map((preset) => {
                    const isActive = sequence.width === preset.width && sequence.height === preset.height;
                    return (
                      <button
                        key={preset.id}
                        className="dropdown-item"
                        style={isActive ? { color: '#f26353', fontWeight: 600 } : undefined}
                        onClick={() => {
                          onSetSequenceFormat(preset.width, preset.height, sequence.fps);
                          setOpenMenu(null);
                        }}
                      >
                        <span>{preset.name}</span>
                        <span style={{ fontSize: 10.5, opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>
                          {preset.width}×{preset.height} · {preset.aspect}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right On-Canvas Transform + A|B Grade Compare + Guides Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="gpu-pill-btn"
            style={{
              padding: '0 6px',
              color: showTransformGizmo ? '#f26353' : undefined,
              borderColor: showTransformGizmo ? '#3c3c44' : undefined,
              background: showTransformGizmo ? '#25252a' : undefined,
            }}
            title="Toggle On-Canvas Video Transform Handles"
            onClick={() => setShowTransformGizmo((v) => !v)}
          >
            <Move size={11} />
          </button>

          <button
            className="gpu-pill-btn"
            style={{ padding: '0 6px' }}
            title="Grab Still Frame (DaVinci Gallery Still & PNG Snapshot)"
            onClick={handleGrabStill}
          >
            <Camera size={11.5} />
          </button>

          {stillGallery.length > 0 && (
            <div style={{ position: 'relative' }}>
              <button
                className="gpu-pill-btn"
                style={{
                  padding: '0 6px',
                  gap: 4,
                  color: activeRefStill ? '#f26353' : undefined,
                  borderColor: activeRefStill ? '#3c3c44' : undefined,
                  background: activeRefStill ? '#25252a' : undefined,
                }}
                title="Still Gallery (Shot-Match Split Wipe & PNG Export)"
                onClick={() => setOpenMenu(openMenu === 'stills' ? null : 'stills')}
              >
                <ImageIcon size={11} />
                <span>{stillGallery.length}</span>
              </button>
              {openMenu === 'stills' && (
                <div
                  className="dropdown-menu align-right"
                  style={{ width: 254, maxHeight: 330, padding: 6, display: 'flex', flexDirection: 'column', gap: 6 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px' }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>
                      Gallery Stills
                    </span>
                    {activeRefStill && (
                      <button
                        type="button"
                        className="anim-preset-chip"
                        style={{ padding: '1px 6px', fontSize: 9.5 }}
                        onClick={() => setActiveRefStillId(null)}
                      >
                        Exit Wipe
                      </button>
                    )}
                  </div>
                  <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {stillGallery.map((st) => {
                      const isWiping = activeRefStillId === st.id;
                      return (
                        <div
                          key={st.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: 5,
                            borderRadius: 6,
                            border: isWiping ? '1px solid #e64b3c' : '1px solid var(--border-subtle)',
                            background: isWiping ? 'rgba(230, 75, 60, 0.1)' : '#141416',
                          }}
                        >
                          <img
                            src={st.dataUrl}
                            alt={st.label}
                            style={{
                              width: 56,
                              height: 36,
                              objectFit: 'cover',
                              borderRadius: 4,
                              background: '#000',
                              flexShrink: 0,
                              cursor: 'pointer',
                            }}
                            onClick={() => {
                              setSplitCompare(false);
                              setActiveRefStillId(isWiping ? null : st.id);
                            }}
                          />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>{st.label}</div>
                            <div style={{ fontSize: 9.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{st.timecode}</div>
                          </div>
                          <div style={{ display: 'flex', gap: 3 }}>
                            <button
                              type="button"
                              className="anim-preset-chip"
                              style={{
                                padding: '2px 6px',
                                fontSize: 9.5,
                                color: isWiping ? '#f26353' : undefined,
                                borderColor: isWiping ? '#e64b3c' : undefined,
                              }}
                              title="Split-Wipe Compare Still against Live Frame"
                              onClick={() => {
                                setSplitCompare(false);
                                setActiveRefStillId(isWiping ? null : st.id);
                              }}
                            >
                              {isWiping ? 'Live' : 'Wipe'}
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              title="Download PNG Snapshot"
                              onClick={() => downloadStillPng(st)}
                            >
                              <Download size={11} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              title="Delete Still"
                              onClick={() => {
                                if (activeRefStillId === st.id) setActiveRefStillId(null);
                                setStillGallery((prev) => prev.filter((x) => x.id !== st.id));
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            className={`gpu-pill-btn ${splitCompare ? 'ab-active' : ''}`}
            title="Split-Screen Compare (Left: Original · Right: Graded)"
            onClick={() => {
              setActiveRefStillId(null);
              setSplitCompare((v) => !v);
            }}
          >
            A|B
          </button>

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
              <div className="dropdown-menu align-right" style={{ minWidth: 185 }}>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onToggleSafeGuides();
                    setOpenMenu(null);
                  }}
                >
                  <span>Title Safe Guides</span>
                  <span style={{ color: safeGuides ? '#f26353' : 'var(--text-muted)', fontSize: 10 }}>
                    {safeGuides ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setSplitCompare((v) => !v);
                    setOpenMenu(null);
                  }}
                >
                  <span>Before / After Split (A|B)</span>
                  <span style={{ color: splitCompare ? '#f26353' : 'var(--text-muted)', fontSize: 10 }}>
                    {splitCompare ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setQuality('4K Native');
                    setOpenMenu(null);
                  }}
                >
                  <span>Force 4K Native Buffer</span>
                  {quality === '4K Native' && <span style={{ color: '#f26353', fontSize: 10 }}>●</span>}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Center Video Monitor Stage + Slim Stereo VU Meter */}
      <div className="preview-stage" ref={stageRef}>
        <div
          className="preview-canvas-shell"
          style={{ width: displayBox.width, height: displayBox.height }}
        >
          <div
            ref={canvasHostRef}
            style={{ width: '100%', height: '100%' }}
            onClick={handleStageCanvasClick}
          />

          {snapGuide.v && <div className="snap-guide-v" />}
          {snapGuide.h && <div className="snap-guide-h" />}

          {/* Live Hover LUT Preview Indicator */}
          {hoverEffectPreset && (
            <div
              style={{
                position: 'absolute',
                top: 8,
                left: '50%',
                transform: 'translateX(-50%)',
                padding: '2px 8px',
                borderRadius: 4,
                background: 'rgba(10, 10, 10, 0.82)',
                border: '1px solid #363636',
                color: '#f0f0f0',
                fontSize: 10,
                fontWeight: 500,
                pointerEvents: 'none',
                zIndex: 25,
              }}
            >
              Previewing: {EFFECT_PRESETS[hoverEffectPreset].label}
            </div>
          )}

          {/* Camera Shutter Flash Feedback */}
          {stillFlash && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                background: 'rgba(255,255,255,0.45)',
                pointerEvents: 'none',
                zIndex: 40,
              }}
            />
          )}

          {/* DaVinci Resolve Reference Still Split-Wipe Overlay */}
          {activeRefStill && !splitCompare && (
            <>
              <img
                src={activeRefStill.dataUrl}
                alt={activeRefStill.label}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  pointerEvents: 'none',
                  zIndex: 21,
                  clipPath: `inset(0 ${(1 - splitPosition) * 100}% 0 0)`,
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${splitPosition * 100}%`,
                  width: 1.5,
                  background: '#e64b3c',
                  pointerEvents: 'none',
                  zIndex: 23,
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  top: 10,
                  left: 10,
                  zIndex: 23,
                  padding: '2px 7px',
                  borderRadius: 4,
                  background: 'rgba(230, 75, 60, 0.92)',
                  color: '#ffffff',
                  fontSize: 9.5,
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  pointerEvents: 'none',
                }}
              >
                STILL · {activeRefStill.timecode}
              </div>
              <div
                style={{
                  position: 'absolute',
                  top: 10,
                  right: 10,
                  zIndex: 23,
                  padding: '2px 7px',
                  borderRadius: 4,
                  background: 'rgba(242, 242, 242, 0.9)',
                  color: '#0a0a0a',
                  fontSize: 9.5,
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  pointerEvents: 'none',
                }}
              >
                LIVE
              </div>
              <div
                title="Drag to wipe Gallery Reference Still vs Live Frame"
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${splitPosition * 100}%`,
                  width: 18,
                  transform: 'translateX(-50%)',
                  cursor: 'ew-resize',
                  zIndex: 24,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  const shell = e.currentTarget.parentElement;
                  if (!shell) return;
                  const rect = shell.getBoundingClientRect();
                  const onMove = (ev: MouseEvent) => {
                    setSplitPosition(clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0.05, 0.95));
                  };
                  const onUp = () => {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                  };
                  window.addEventListener('mousemove', onMove);
                  window.addEventListener('mouseup', onUp);
                }}
              >
                <div
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    background: '#e64b3c',
                    color: '#ffffff',
                    fontSize: 9,
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 2px 10px rgba(0,0,0,0.75)',
                  }}
                >
                  ⇄
                </div>
              </div>
            </>
          )}

          {/* Interactive Draggable A|B Split Wipe Handle */}
          {splitCompare && (
            <>
              <div
                style={{
                  position: 'absolute',
                  top: 8,
                  left: 8,
                  padding: '2px 6px',
                  borderRadius: 4,
                  background: 'rgba(10, 10, 10, 0.78)',
                  color: '#d4d4d4',
                  fontSize: 9.5,
                  fontWeight: 600,
                  letterSpacing: '0.04em',
                  pointerEvents: 'none',
                }}
              >
                ORIGINAL
              </div>
              <div
                style={{
                  position: 'absolute',
                  top: 8,
                  right: 8,
                  padding: '2px 6px',
                  borderRadius: 4,
                  background: 'rgba(242, 242, 242, 0.9)',
                  color: '#0a0a0a',
                  fontSize: 9.5,
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  pointerEvents: 'none',
                }}
              >
                GRADED
              </div>
              <div
                title="Drag to wipe Before / After color grade"
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${splitPosition * 100}%`,
                  width: 18,
                  transform: 'translateX(-50%)',
                  cursor: 'ew-resize',
                  zIndex: 24,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  const shell = e.currentTarget.parentElement;
                  if (!shell) return;
                  const rect = shell.getBoundingClientRect();
                  const updateFromClientX = (cx: number) => {
                    const p = clamp((cx - rect.left) / Math.max(1, rect.width), 0.05, 0.95);
                    setSplitPosition(p);
                  };
                  const onMove = (ev: MouseEvent) => updateFromClientX(ev.clientX);
                  const onUp = () => {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                  };
                  window.addEventListener('mousemove', onMove);
                  window.addEventListener('mouseup', onUp);
                }}
              >
                <div
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    background: '#f2f2f2',
                    color: '#0a0a0a',
                    fontSize: 9,
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 2px 10px rgba(0,0,0,0.75)',
                  }}
                >
                  ⇄
                </div>
              </div>
            </>
          )}

          {/* Direct On-Canvas DaVinci Power Window / Freehand Pen Mask Gizmo */}
          {activeSelectedVideoClip &&
            activeSelectedVideoClip.mask &&
            activeSelectedVideoClip.mask.mode !== 'none' &&
            !splitCompare && (() => {
              const mk = activeSelectedVideoClip.mask;
              const clipId = activeSelectedVideoClip.id;

              // Interactive Freehand / Polygon Pen Mask Editor
              if (mk.mode === 'polygon') {
                const pts = mk.points && mk.points.length >= 3
                  ? mk.points
                  : [
                      { x: 0.5, y: 0.14 },
                      { x: 0.82, y: 0.5 },
                      { x: 0.5, y: 0.86 },
                      { x: 0.18, y: 0.5 },
                    ];

                const insertPointOnClick = (e: React.MouseEvent<SVGSVGElement>) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const nx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0.01, 0.99);
                  const ny = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0.01, 0.99);

                  // Insert vertex along the closest polygon edge for intuitive rotoscoping
                  let bestIdx = pts.length;
                  let bestDist = Infinity;
                  for (let i = 0; i < pts.length; i++) {
                    const a = pts[i];
                    const b = pts[(i + 1) % pts.length];
                    const abx = b.x - a.x;
                    const aby = b.y - a.y;
                    const abLenSq = Math.max(1e-6, abx * abx + aby * aby);
                    const t = clamp(((nx - a.x) * abx + (ny - a.y) * aby) / abLenSq, 0, 1);
                    const px = a.x + t * abx;
                    const py = a.y + t * aby;
                    const d = Math.hypot(nx - px, ny - py);
                    if (d < bestDist) {
                      bestDist = d;
                      bestIdx = i + 1;
                    }
                  }
                  const nextPts = [...pts.slice(0, bestIdx), { x: nx, y: ny }, ...pts.slice(bestIdx)];
                  onUpdateClip(clipId, (c) => ({ ...c, mask: { ...mk, points: nextPts } }), true);
                };

                const startVertexDrag = (e: React.MouseEvent, index: number) => {
                  e.stopPropagation();
                  e.preventDefault();
                  onCommitDragHistory('Pen Mask · Move Vertex');
                  const shell = canvasHostRef.current?.getBoundingClientRect();
                  if (!shell) return;
                  const origPts = pts.map((p) => ({ ...p }));
                  const onMove = (ev: MouseEvent) => {
                    const nx = clamp((ev.clientX - shell.left) / Math.max(1, shell.width), 0.0, 1.0);
                    const ny = clamp((ev.clientY - shell.top) / Math.max(1, shell.height), 0.0, 1.0);
                    const nextPts = origPts.map((p, i) => (i === index ? { x: nx, y: ny } : p));
                    setMaskHudText(`Vertex #${index + 1} (${Math.round(nx * 100)}%, ${Math.round(ny * 100)}%)`);
                    onUpdateClip(clipId, (c) => ({ ...c, mask: { ...mk, points: nextPts } }), false);
                  };
                  const onUp = () => {
                    setMaskHudText(null);
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                  };
                  window.addEventListener('mousemove', onMove);
                  window.addEventListener('mouseup', onUp);
                };

                const removeVertex = (e: React.MouseEvent, index: number) => {
                  e.stopPropagation();
                  e.preventDefault();
                  if (pts.length <= 3) return;
                  const nextPts = pts.filter((_, i) => i !== index);
                  onUpdateClip(clipId, (c) => ({ ...c, mask: { ...mk, points: nextPts } }), true);
                };

                const polyStr = pts
                  .map((p) => `${(p.x * displayBox.width).toFixed(1)},${(p.y * displayBox.height).toFixed(1)}`)
                  .join(' ');

                return (
                  <svg
                    width={displayBox.width}
                    height={displayBox.height}
                    onClick={insertPointOnClick}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      zIndex: 23,
                      pointerEvents: 'all',
                      cursor: 'crosshair',
                      overflow: 'visible',
                    }}
                  >
                    <polygon
                      points={polyStr}
                      fill="rgba(245, 158, 11, 0.06)"
                      stroke="#f59e0b"
                      strokeWidth={1.6}
                      strokeDasharray="5 3"
                    />
                    {pts.map((pt, idx) => (
                      <circle
                        key={idx}
                        cx={pt.x * displayBox.width}
                        cy={pt.y * displayBox.height}
                        r={5}
                        fill="#141414"
                        stroke="#f59e0b"
                        strokeWidth={1.8}
                        style={{ cursor: 'move' }}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => startVertexDrag(e, idx)}
                        onDoubleClick={(e) => removeVertex(e, idx)}
                      >
                        <title>Drag to reshape · Double-click to remove point</title>
                      </circle>
                    ))}
                  </svg>
                );
              }

              const cxPx = mk.cx * displayBox.width;
              const cyPx = mk.cy * displayBox.height;
              const rxPx = mk.rx * displayBox.width;
              const ryPx = mk.ry * displayBox.height;
              const fPx = (mk.feather / 100) * 0.45 * displayBox.height;

              const startMaskDrag = (
                e: React.MouseEvent,
                kind: 'move' | 'rx' | 'ry' | 'rot'
              ) => {
                e.stopPropagation();
                e.preventDefault();
                onCommitDragHistory(`Power Window · ${mk.mode}`);
                const clipId = activeSelectedVideoClip.id;
                const startX = e.clientX;
                const startY = e.clientY;
                const orig = { ...mk };
                const rad = (orig.rotation * Math.PI) / 180;
                const cosR = Math.cos(rad);
                const sinR = Math.sin(rad);

                const onMove = (ev: MouseEvent) => {
                  const dx = ev.clientX - startX;
                  const dy = ev.clientY - startY;
                  if (kind === 'move') {
                    const ncx = clamp(orig.cx + dx / Math.max(1, displayBox.width), 0.03, 0.97);
                    const ncy = clamp(orig.cy + dy / Math.max(1, displayBox.height), 0.03, 0.97);
                    setMaskHudText(`Center ${Math.round(ncx * 100)}%, ${Math.round(ncy * 100)}%`);
                    onUpdateClip(clipId, (c) => ({ ...c, mask: { ...orig, cx: ncx, cy: ncy } }), false);
                  } else if (kind === 'rx') {
                    const localDx = dx * cosR + dy * sinR;
                    const nrx = clamp(orig.rx + localDx / Math.max(1, displayBox.width), 0.05, 0.96);
                    setMaskHudText(`Width ${Math.round(nrx * 100)}% · Height ${Math.round(orig.ry * 100)}%`);
                    onUpdateClip(clipId, (c) => ({ ...c, mask: { ...orig, rx: nrx } }), false);
                  } else if (kind === 'ry') {
                    const localDy = -dx * sinR + dy * cosR;
                    const nry = clamp(orig.ry + localDy / Math.max(1, displayBox.height), 0.05, 0.96);
                    setMaskHudText(`Width ${Math.round(orig.rx * 100)}% · Height ${Math.round(nry * 100)}%`);
                    onUpdateClip(clipId, (c) => ({ ...c, mask: { ...orig, ry: nry } }), false);
                  } else {
                    const shell = canvasHostRef.current?.getBoundingClientRect();
                    if (!shell) return;
                    const mx = ev.clientX - shell.left - cxPx;
                    const my = ev.clientY - shell.top - cyPx;
                    const deg = Math.round((Math.atan2(my, mx) * 180) / Math.PI + 90);
                    const normDeg = ((deg + 180) % 360 + 360) % 360 - 180;
                    setMaskHudText(`Rotation ${normDeg}°`);
                    onUpdateClip(clipId, (c) => ({ ...c, mask: { ...orig, rotation: normDeg } }), false);
                  }
                };
                const onUp = () => {
                  setMaskHudText(null);
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
              };

              return (
                <svg
                  width={displayBox.width}
                  height={displayBox.height}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    zIndex: 22,
                    pointerEvents: 'none',
                    overflow: 'visible',
                  }}
                >
                  <g transform={`translate(${cxPx}, ${cyPx}) rotate(${mk.rotation})`}>
                    {mk.mode === 'ellipse' && (
                      <>
                        {fPx > 2 && (
                          <ellipse
                            cx={0}
                            cy={0}
                            rx={rxPx + fPx}
                            ry={ryPx + fPx}
                            fill="none"
                            stroke="rgba(245, 158, 11, 0.35)"
                            strokeDasharray="3 4"
                            strokeWidth={1}
                          />
                        )}
                        <ellipse
                          cx={0}
                          cy={0}
                          rx={rxPx}
                          ry={ryPx}
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth={1.6}
                        />
                      </>
                    )}
                    {mk.mode === 'rectangle' && (
                      <>
                        {fPx > 2 && (
                          <rect
                            x={-(rxPx + fPx)}
                            y={-(ryPx + fPx)}
                            width={(rxPx + fPx) * 2}
                            height={(ryPx + fPx) * 2}
                            fill="none"
                            stroke="rgba(245, 158, 11, 0.35)"
                            strokeDasharray="3 4"
                            strokeWidth={1}
                          />
                        )}
                        <rect
                          x={-rxPx}
                          y={-ryPx}
                          width={rxPx * 2}
                          height={ryPx * 2}
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth={1.6}
                        />
                      </>
                    )}
                    {mk.mode === 'linear' && (
                      <>
                        <line
                          x1={-displayBox.width}
                          y1={0}
                          x2={displayBox.width}
                          y2={0}
                          stroke="#f59e0b"
                          strokeWidth={1.6}
                        />
                        {fPx > 2 && (
                          <>
                            <line x1={-displayBox.width} y1={-fPx} x2={displayBox.width} y2={-fPx} stroke="rgba(245,158,11,0.4)" strokeDasharray="4 4" strokeWidth={1} />
                            <line x1={-displayBox.width} y1={fPx} x2={displayBox.width} y2={fPx} stroke="rgba(245,158,11,0.4)" strokeDasharray="4 4" strokeWidth={1} />
                          </>
                        )}
                      </>
                    )}

                    {/* Rotation Stem & Knob */}
                    <line
                      x1={0}
                      y1={mk.mode === 'linear' ? 0 : -ryPx}
                      x2={0}
                      y2={(mk.mode === 'linear' ? 0 : -ryPx) - 20}
                      stroke="#f59e0b"
                      strokeWidth={1.2}
                    />
                    <circle
                      cx={0}
                      cy={(mk.mode === 'linear' ? 0 : -ryPx) - 22}
                      r={4.5}
                      fill="#141414"
                      stroke="#f59e0b"
                      strokeWidth={1.6}
                      style={{ pointerEvents: 'all', cursor: 'grab' }}
                      onMouseDown={(e) => startMaskDrag(e, 'rot')}
                    />

                    {/* Right & Bottom Resize Handles for Ellipse / Rectangle */}
                    {mk.mode !== 'linear' && (
                      <>
                        <rect
                          x={rxPx - 4}
                          y={-4}
                          width={8}
                          height={8}
                          rx={1.5}
                          fill="#141414"
                          stroke="#f59e0b"
                          strokeWidth={1.5}
                          style={{ pointerEvents: 'all', cursor: 'ew-resize' }}
                          onMouseDown={(e) => startMaskDrag(e, 'rx')}
                        />
                        <rect
                          x={-4}
                          y={ryPx - 4}
                          width={8}
                          height={8}
                          rx={1.5}
                          fill="#141414"
                          stroke="#f59e0b"
                          strokeWidth={1.5}
                          style={{ pointerEvents: 'all', cursor: 'ns-resize' }}
                          onMouseDown={(e) => startMaskDrag(e, 'ry')}
                        />
                      </>
                    )}

                    {/* Center Move Crosshair Handle */}
                    <circle
                      cx={0}
                      cy={0}
                      r={6}
                      fill="rgba(245, 158, 11, 0.22)"
                      stroke="#f59e0b"
                      strokeWidth={1.5}
                      style={{ pointerEvents: 'all', cursor: 'move' }}
                      onMouseDown={(e) => startMaskDrag(e, 'move')}
                    />
                    <line x1={-4} y1={0} x2={4} y2={0} stroke="#f59e0b" strokeWidth={1.2} />
                    <line x1={0} y1={-4} x2={0} y2={4} stroke="#f59e0b" strokeWidth={1.2} />
                  </g>
                </svg>
              );
            })()}

          {maskHudText && (
            <div
              style={{
                position: 'absolute',
                bottom: 10,
                left: '50%',
                transform: 'translateX(-50%)',
                padding: '3px 9px',
                borderRadius: 5,
                background: 'rgba(15, 15, 18, 0.88)',
                border: '1px solid rgba(245, 158, 11, 0.55)',
                color: '#fbbf24',
                fontSize: 10.5,
                fontWeight: 600,
                fontFamily: 'var(--font-mono)',
                pointerEvents: 'none',
                zIndex: 28,
              }}
            >
              {maskHudText}
            </div>
          )}

          {/* Direct On-Canvas Video Transform Box (auto-yields cleanly when Power Window Mask is active!) */}
          {activeSelectedVideoClip &&
            !splitCompare &&
            !activeRefStill &&
            (!activeSelectedVideoClip.mask || activeSelectedVideoClip.mask.mode === 'none') && (
            <div
              ref={videoBoxRef}
              className="video-transform-box"
              style={{ display: 'none' }}
              onMouseDown={startMoveVideo}
              onDoubleClick={resetVideoTransform}
              title="Drag to reframe · Drag corners to scale · Double-click to reset transform"
            >
              <div className="transform-rotate-stem" style={{ top: -18, height: 14 }} />
              <div
                className="transform-rotate-knob"
                style={{ top: -22 }}
                onMouseDown={startRotateVideo}
                title="Drag to rotate video"
              />
              {(
                [
                  ['0%', '0%', -1, -1, 'nwse-resize'],
                  ['100%', '0%', 1, -1, 'nesw-resize'],
                  ['100%', '100%', 1, 1, 'nwse-resize'],
                  ['0%', '100%', -1, 1, 'nesw-resize'],
                ] as const
              ).map(([left, top, sx, sy, cursor], i) => (
                <div
                  key={i}
                  className="transform-handle"
                  style={{ left, top, cursor }}
                  onMouseDown={(e) => startResizeVideo(e, sx, sy)}
                />
              ))}
              <div
                ref={videoBadgeRef}
                className="transform-badge-pill"
                style={{ top: 'auto', bottom: 8 }}
              >
                100% · 0°
              </div>
            </div>
          )}

          {/* Interactive Text Transform Bounding Box */}
          {activeSelectedTextClip && (
            <div
              ref={overlayBoxRef}
              className="transform-overlay-box"
              style={{ display: 'none' }}
              onMouseDown={startMoveOverlay}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setInlineEditingText(true);
              }}
              title="Drag to move · Drag handles to scale · Double-click to edit caption"
            >
              <div className="transform-rotate-stem" />
              <div
                className="transform-rotate-knob"
                onMouseDown={startRotateOverlay}
                title="Drag to rotate"
              />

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

              <div ref={overlayBadgeRef} className="transform-badge-pill">
                69% · 0°
              </div>
            </div>
          )}

          {/* Inline Double-Click Caption Editor */}
          {inlineEditingText && activeSelectedTextClip && inlinePos && (
            <input
              className="inline-caption-editor"
              autoFocus
              value={activeSelectedTextClip.text ?? activeSelectedTextClip.name}
              style={{
                left: inlinePos.centerX,
                top: inlinePos.centerY,
                transform: 'translate(-50%, -50%)',
                width: Math.max(200, inlinePos.width + 40),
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

        {/* Ultra-Slim Studio Stereo VU Meter */}
        <div className="vu-meter-strip" title="Stereo Master Audio Level">
          <div className="vu-bar-track">
            <div ref={vuLeftRef} className="vu-bar-fill" style={{ height: '0%' }} />
          </div>
          <div className="vu-bar-track">
            <div ref={vuRightRef} className="vu-bar-fill" style={{ height: '0%' }} />
          </div>
        </div>
      </div>

      {/* Bottom Playback Transport Controls */}
      <div className="preview-transport">
        <div className="timecode-group">
          <input
            ref={timeInputRef}
            className="timecode-box"
            defaultValue={formatTimecode(currentTime, sequence.fps)}
            aria-label="Current timecode"
            onFocus={(e) => {
              setIsEditingTime(true);
              setTimeDraft(e.target.value);
            }}
            onChange={(e) => setTimeDraft(e.target.value)}
            onBlur={() => {
              setIsEditingTime(false);
              const parsed = parseTimecode(timeDraft, sequence.fps);
              if (parsed !== null) {
                onSeek(clamp(parsed, 0, Math.max(totalDuration, 35)));
              } else if (timeInputRef.current) {
                timeInputRef.current.value = formatTimecode(playbackClock.time, sequence.fps);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
          <span className="timecode-total">
            / {formatTimecode(totalDuration, sequence.fps)}
          </span>
        </div>

        <div className="transport-controls">
          <button
            className="transport-btn"
            title="Jump to Start (Home)"
            onClick={() => onSeek(sequence.inPoint ?? 0)}
          >
            <SkipBack size={14} />
          </button>
          <button
            className="transport-btn"
            title="Previous Frame (←)"
            onClick={() => onSeek(Math.max(0, playbackClock.time - frameStep))}
          >
            <StepBack size={14} />
          </button>
          <button
            className="transport-btn play-main"
            title="Play / Pause (Space · J/K/L Shuttle)"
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
            onClick={() => onSeek(playbackClock.time + frameStep)}
          >
            <StepForward size={14} />
          </button>
          <button
            className="transport-btn"
            title="Jump to End (End)"
            onClick={() => onSeek(sequence.outPoint ?? totalDuration)}
          >
            <SkipForward size={14} />
          </button>

          <button
            className={`transport-btn ${loopRange ? 'active' : ''}`}
            style={{
              width: 24,
              height: 24,
              marginLeft: 2,
              color: loopRange ? '#f26353' : undefined,
            }}
            title="Loop Playback / Work Area"
            onClick={onToggleLoop}
          >
            <Repeat size={12.5} />
          </button>

          {isPlaying && shuttleRate !== 1 && (
            <span className="shuttle-badge">{shuttleRate}×</span>
          )}
        </div>

        <div className="preview-right-controls">
          <StereoBroadcastMeter isPlaying={isPlaying} />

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
              <div className="dropdown-menu align-right" style={{ bottom: 'calc(100% + 4px)', top: 'auto', minWidth: 155 }}>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetSequenceFormat(3840, 2160);
                    setOpenMenu(null);
                  }}
                >
                  <span>16:9 Widescreen 4K</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onSetSequenceFormat(1080, 1920);
                    setOpenMenu(null);
                  }}
                >
                  <span>9:16 Vertical Reel</span>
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
              title="GPU Preview Resolution"
              onClick={() => setOpenMenu(openMenu === 'quality' ? null : 'quality')}
            >
              <span>{quality === '4K Native' ? '4K' : quality}</span>
              <ChevronDown size={11} />
            </button>
            {openMenu === 'quality' && (
              <div className="dropdown-menu align-right" style={{ bottom: 'calc(100% + 4px)', top: 'auto', minWidth: 132 }}>
                {(['4K Native', 'Full', 'Half', 'Quarter'] as QualityMode[]).map((q) => (
                  <button
                    key={q}
                    className="dropdown-item"
                    onClick={() => {
                      setQuality(q);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{q}</span>
                    {quality === q && <span style={{ color: '#f26353', fontSize: 10 }}>●</span>}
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

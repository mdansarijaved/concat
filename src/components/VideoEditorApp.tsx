'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from '../hooks/useEditorStore';
import { playbackClock } from '../engine/playbackClock';
import { DragPayload, EffectPresetId, MediaItem, TransitionType } from '../types/editor';
import { audioEngine } from '../utils/audioEngine';
import { importMediaFile, mediaCache } from '../utils/mediaLoader';
import {
  clearSavedProject,
  loadProjectFromStorage,
  saveProjectToStorage,
} from '../utils/projectStorage';
import { clamp, getSequenceDuration } from '../utils/timecode';
import { TopBar } from './TopBar';
import { LeftLibraryPanel } from './LeftLibraryPanel';
import { PreviewPanel } from './PreviewPanel';
import { InspectorPanel } from './InspectorPanel';
import { TimelinePanel } from './TimelinePanel';
import { ExportModal } from './ExportModal';
import { CommandPalette, PaletteAction } from './CommandPalette';
import { ShortcutsModal } from './ShortcutsModal';

export function VideoEditorApp() {
  const store = useEditorStore();
  const {
    state,
    activeSequence,
    selectedClip,
    mediaMap,
    saveStatus,
    canUndo,
    canRedo,
  } = store;

  // Coarse UI time synced from playbackClock (zero 60fps React re-renders during playback!)
  const [currentTime, setCurrentTime] = useState(10.1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [shuttleRate, setShuttleRate] = useState(1);
  const [loopRange, setLoopRange] = useState(false);

  const [zoom, setZoom] = useState(31);
  const [snapping, setSnapping] = useState(true);
  const [safeGuides, setSafeGuides] = useState(false);
  const [masterMuted, setMasterMuted] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [showInspector, setShowInspector] = useState(true);

  const [leftWidth, setLeftWidth] = useState(368);
  const [rightWidth, setRightWidth] = useState(306);
  const [timelineHeight, setTimelineHeight] = useState(318);
  const [draggingSplit, setDraggingSplit] = useState<'h' | 'left' | 'right' | null>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [showGraphEditor, setShowGraphEditor] = useState(false);
  const [showAudioMixer, setShowAudioMixer] = useState(false);
  const [grabStillTrigger, setGrabStillTrigger] = useState(0);
  const [hoverEffectPreset, setHoverEffectPreset] = useState<EffectPresetId | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectFileInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const seqTimeMapRef = useRef<Record<string, number>>({ 'seq-core': 10.1, 'seq-timeline-3': 1.2 });
  const voiceRecorderRef = useRef<{ recorder: MediaRecorder; stream: MediaStream } | null>(null);
  const hydratedRef = useRef(false);

  const totalDuration = useMemo(
    () => getSequenceDuration(activeSequence.clips),
    [activeSequence.clips]
  );

  // Active video clip thumbnail used as live grading reference for Filter & Effect cards
  const activePreviewThumbUrl = useMemo(() => {
    const activeVid =
      activeSequence.clips.find(
        (c) =>
          c.type === 'video' &&
          c.mediaId &&
          currentTime >= c.startTime &&
          currentTime <= c.startTime + c.duration
      ) || activeSequence.clips.find((c) => c.type === 'video' && c.mediaId);
    const media = activeVid?.mediaId ? mediaMap.get(activeVid.mediaId) : undefined;
    return media?.thumbnailUrl || '/media/clip-creator.jpg';
  }, [activeSequence.clips, currentTime, mediaMap]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  // Hydrate persisted project OR same-origin ?project=/... deep-link on mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const projectUrl = params.get('project');
    if (projectUrl && projectUrl.startsWith('/') && !projectUrl.startsWith('//')) {
      fetch(projectUrl)
        .then((res) => (res.ok ? res.json() : null))
        .then((parsed) => {
          if (parsed && Array.isArray(parsed.sequences) && Array.isArray(parsed.mediaLibrary)) {
            store.hydrateState(parsed);
            hydratedRef.current = true;
            playbackClock.seek(4.35, true);
            showToast(`Loaded project: ${parsed.projectName || 'Studio Project'}`);
          } else {
            hydratedRef.current = true;
            playbackClock.seek(10.1, true);
          }
        })
        .catch(() => {
          hydratedRef.current = true;
          playbackClock.seek(10.1, true);
        });
      return;
    }

    const saved = loadProjectFromStorage();
    if (saved) {
      store.hydrateState(saved);
    }
    hydratedRef.current = true;
    playbackClock.seek(10.1, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced + idle-scheduled auto-save so localStorage JSON serialization never hitches 60fps playback
  useEffect(() => {
    if (!hydratedRef.current) return;
    let idleId: number | null = null;
    const timerId = window.setTimeout(() => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(() => saveProjectToStorage(state), { timeout: 1500 });
      } else {
        saveProjectToStorage(state);
      }
    }, 800);
    return () => {
      window.clearTimeout(timerId);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
    };
  }, [state]);

  // Preload active sequence 4K media cleanly (capped to <= 8 distinct video decoders to protect GPU hardware pool on 1hr+ projects)
  useEffect(() => {
    const activeIds = new Set<string>();
    let videoCount = 0;
    for (const c of activeSequence.clips) {
      if (!c.mediaId || activeIds.has(c.mediaId)) continue;
      if (c.type === 'video') {
        if (videoCount >= 8) continue;
        videoCount++;
      }
      activeIds.add(c.mediaId);
    }
    mediaCache.preloadLibrary(state.mediaLibrary, activeIds);
  }, [state.mediaLibrary, activeSequence.clips]);

  // Keep playbackClock bounds in sync with sequence duration & work area
  useEffect(() => {
    playbackClock.setBounds(
      totalDuration,
      activeSequence.inPoint ?? null,
      activeSequence.outPoint ?? null,
      loopRange
    );
  }, [totalDuration, activeSequence.inPoint, activeSequence.outPoint, loopRange]);

  // Subscribe coarse React UI state & Web Audio demo envelope to playbackClock
  useEffect(() => {
    const unsubUI = playbackClock.subscribeUI((t, playing, rate) => {
      setCurrentTime(t);
      setIsPlaying(playing);
      setShuttleRate(rate);
    });
    const unsubAudio = playbackClock.subscribeFrame((t, playing) => {
      if (playing) {
        audioEngine.updateDemoEnvelope(activeSequence, t, mediaMap);
      }
    });
    return () => {
      unsubUI();
      unsubAudio();
    };
  }, [activeSequence, mediaMap]);

  // Structural audio topology key: ONLY restart WebAudio BufferSources when timing/clips change,
  // NEVER when grading colors, dragging masks, editing text, or riding Mixer Gain/Pan/Solo/EQ!
  const audioTopologyKey = useMemo(() => {
    const parts: string[] = [activeSequence.id];
    for (const c of activeSequence.clips) {
      if (c.type !== 'audio' && c.type !== 'video') continue;
      parts.push(
        `${c.id}:${c.trackId}:${c.mediaId || ''}:${c.startTime}:${c.duration}:${c.trimStart}:${c.audio?.speed ?? 1}:${c.disabled ? 1 : 0}:${c.audio?.eq?.compressor ? 1 : 0}:${c.audio?.fadeIn ?? 0}:${c.audio?.fadeOut ?? 0}`
      );
    }
    return parts.join('|');
  }, [activeSequence.id, activeSequence.clips]);

  const activeSequenceRef = useRef(activeSequence);
  const mediaMapRef = useRef(mediaMap);
  activeSequenceRef.current = activeSequence;
  mediaMapRef.current = mediaMap;

  // Start / stop real Web Audio & hardware-decoded HTMLVideoElements ONLY when playback or audio topology changes
  useEffect(() => {
    if (isPlaying) {
      audioEngine.startPlayback(activeSequenceRef.current, playbackClock.time, mediaMapRef.current, shuttleRate);
    } else {
      audioEngine.stopAll();
      mediaCache.pauseAllVideos();
    }
    return () => {
      if (!playbackClock.isPlaying) {
        audioEngine.stopAll();
        mediaCache.pauseAllVideos();
      }
    };
  }, [isPlaying, shuttleRate, audioTopologyKey]);

  // Glitch-free live parameter automation for Track Gain, Pan, Solo, Mute, Clip Volume & 3-Band EQ!
  useEffect(() => {
    if (isPlaying) {
      audioEngine.syncLiveMix(activeSequence);
    }
  }, [isPlaying, activeSequence]);

  useEffect(() => {
    audioEngine.setMasterMuted(masterMuted);
  }, [masterMuted]);

  const handleSeek = useCallback(
    (time: number) => {
      const safe = Math.max(0, time);
      playbackClock.seek(safe, true);
      if (playbackClock.isPlaying) {
        audioEngine.startPlayback(activeSequence, safe, mediaMap, playbackClock.shuttleRate);
      }
    },
    [activeSequence, mediaMap]
  );

  const handleTogglePlay = useCallback(() => {
    playbackClock.togglePlay();
  }, []);

  // Import real local video / audio / image files
  const handleImportFiles = useCallback(
    async (files: FileList | File[]) => {
      const arr = Array.from(files);
      if (arr.length === 0) return;
      showToast(`Importing ${arr.length} file${arr.length > 1 ? 's' : ''}…`);
      const imported: MediaItem[] = [];
      for (const file of arr) {
        const item = await importMediaFile(file);
        imported.push(item);
      }
      store.addMediaItems(imported);
      showToast(`Imported ${imported.length} media file${imported.length > 1 ? 's' : ''}`);
    },
    [showToast, store]
  );

  // Real Browser Microphone Voiceover Recording
  const handleToggleVoiceRecord = useCallback(async () => {
    if (isRecordingVoice && voiceRecorderRef.current) {
      voiceRecorderRef.current.recorder.stop();
      return;
    }

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        showToast('Microphone API unavailable in this browser');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      const recStart = playbackClock.time;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        voiceRecorderRef.current = null;
        setIsRecordingVoice(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const file = new File([blob], `voiceover_${Date.now().toString().slice(-4)}.webm`, {
          type: blob.type,
        });
        const item = await importMediaFile(file);
        store.addMediaItems([item]);
        store.addMediaToTimeline(item, recStart);
        showToast(`Recorded voiceover (${item.duration.toFixed(1)}s)`);
      };

      voiceRecorderRef.current = { recorder, stream };
      recorder.start();
      setIsRecordingVoice(true);
      showToast('Recording microphone voiceover… click Mic again to stop');
    } catch {
      showToast('Microphone permission denied or unavailable');
    }
  }, [isRecordingVoice, showToast, store]);

  const handleDropLibraryItem = useCallback(
    (payload: DragPayload, dropTime: number, trackId?: string) => {
      if (payload.source === 'media') {
        const media = mediaMap.get(payload.id);
        if (media) {
          store.addMediaToTimeline(media, dropTime, trackId);
          showToast(`Added ${media.name}`);
        }
      } else if (payload.source === 'text-preset') {
        store.addTextPresetToTimeline(payload.id, dropTime, trackId);
        showToast('Added text layer');
      } else if (payload.source === 'effect-preset' || payload.source === 'filter-preset') {
        store.addEffectPresetToTimeline(payload.id as EffectPresetId, dropTime, trackId);
        showToast('Added WebGPU look layer');
      }
    },
    [mediaMap, showToast, store]
  );

  const handleApplyTransition = useCallback(
    (type: TransitionType, duration: number) => {
      const t = playbackClock.time;
      const targetVideo =
        (selectedClip?.type === 'video' ? selectedClip : null) ||
        activeSequence.clips.find(
          (c) => c.type === 'video' && t >= c.startTime && t <= c.startTime + c.duration
        ) ||
        activeSequence.clips.find((c) => c.type === 'video');

      if (!targetVideo) {
        showToast('Add a video clip first to apply a transition');
        return;
      }
      store.applyTransitionToClip(targetVideo.id, type, duration);
      store.selectClips([targetVideo.id]);
      showToast(`Applied GPU transition to ${targetVideo.name}`);
    },
    [activeSequence.clips, selectedClip, showToast, store]
  );

  const handleFitTimeline = useCallback(() => {
    const targetZoom = clamp(900 / Math.max(12, totalDuration + 4), 0.18, 120);
    setZoom(targetZoom);
  }, [totalDuration]);

  const handleInsertFreezeFrame = useCallback(
    (explicitClipId?: string) => {
      const t = playbackClock.time;
      const targetVideo =
        (explicitClipId
          ? activeSequence.clips.find((c) => c.id === explicitClipId && c.type === 'video')
          : null) ||
        (selectedClip?.type === 'video' &&
        t >= selectedClip.startTime &&
        t <= selectedClip.startTime + selectedClip.duration
          ? selectedClip
          : null) ||
        activeSequence.clips.find(
          (c) => c.type === 'video' && !c.disabled && t >= c.startTime && t <= c.startTime + c.duration
        ) ||
        (selectedClip?.type === 'video' ? selectedClip : null);

      if (!targetVideo || !targetVideo.mediaId) {
        showToast('Move playhead over a video clip to insert a Freeze Frame');
        return;
      }

      const media = mediaMap.get(targetVideo.mediaId);
      if (!media) return;
      const asset = mediaCache.get(media);
      const source: CanvasImageSource | undefined =
        asset?.videoEl && asset.videoEl.readyState >= 2
          ? asset.videoEl
          : asset?.imageEl?.complete && asset.imageEl.naturalWidth > 0
            ? asset.imageEl
            : asset?.fallbackImageEl?.complete && asset.fallbackImageEl.naturalWidth > 0
              ? asset.fallbackImageEl
              : undefined;

      let dataUrl = media.thumbnailUrl || media.url || '';
      let fw = media.width || 1920;
      let fh = media.height || 1080;

      if (source) {
        const sw =
          source instanceof HTMLVideoElement
            ? source.videoWidth || 1920
            : (source as HTMLImageElement).naturalWidth || 1920;
        const sh =
          source instanceof HTMLVideoElement
            ? source.videoHeight || 1080
            : (source as HTMLImageElement).naturalHeight || 1080;
        const scale = Math.min(1, 1920 / Math.max(1, sw));
        fw = Math.max(2, Math.round(sw * scale));
        fh = Math.max(2, Math.round(sh * scale));
        try {
          const cap = document.createElement('canvas');
          cap.width = fw;
          cap.height = fh;
          const cctx = cap.getContext('2d');
          if (cctx) {
            cctx.drawImage(source, 0, 0, fw, fh);
            dataUrl = cap.toDataURL('image/jpeg', 0.92);
          }
        } catch {
          // fallback to thumbnailUrl if canvas is tainted
        }
      }

      if (!dataUrl) {
        showToast('Wait for video frame to load before capturing Freeze Frame');
        return;
      }

      store.insertFreezeFrame(targetVideo.id, t, dataUrl, fw, fh, 2.0);
      showToast('Inserted 2.0s Freeze Frame at playhead (saved to Processed bin)');
    },
    [activeSequence.clips, mediaMap, selectedClip, showToast, store]
  );

  // Command Palette Action Registry
  const paletteActions = useMemo<PaletteAction[]>(
    () => [
      {
        id: 'play',
        category: 'Playback',
        label: isPlaying ? 'Pause Playback' : 'Play Sequence (60fps)',
        shortcut: 'Space',
        run: handleTogglePlay,
      },
      {
        id: 'export',
        category: 'Render',
        label: 'Export 4K 60fps Master Video…',
        shortcut: '⌘E',
        run: () => {
          playbackClock.pause();
          setExportOpen(true);
        },
      },
      {
        id: 'import',
        category: 'Media',
        label: 'Import Local Video / Audio / Images…',
        shortcut: '⌘I',
        run: () => fileInputRef.current?.click(),
      },
      {
        id: 'autocap',
        category: 'Captions',
        label: 'Auto-Generate Timed Captions',
        run: () => {
          store.generateAutoCaptions();
          showToast('Generated synced captions');
        },
      },
      {
        id: 'voiceover',
        category: 'Audio',
        label: isRecordingVoice ? 'Stop Voiceover Recording' : 'Record Microphone Voiceover',
        run: handleToggleVoiceRecord,
      },
      {
        id: 'split',
        category: 'Edit',
        label: 'Split Clip at Playhead',
        shortcut: '⌘B',
        run: () => {
          store.splitAtTime(playbackClock.time);
          showToast('Split clip at playhead');
        },
      },
      {
        id: 'freeze-frame',
        category: 'Edit',
        label: 'Insert Freeze Frame at Playhead (2s)',
        shortcut: '⇧F',
        run: () => handleInsertFreezeFrame(),
      },
      {
        id: 'ripple-del',
        category: 'Edit',
        label: 'Ripple Delete Selected Clip (Close Gap)',
        shortcut: '⇧⌫',
        run: () => store.deleteClips(state.selectedClipIds, true),
      },
      {
        id: 'set-in',
        category: 'Range',
        label: 'Set Work Area In Point',
        shortcut: 'I',
        run: () => {
          store.setWorkArea(playbackClock.time, activeSequence.outPoint ?? totalDuration);
          showToast('Set Work Area In');
        },
      },
      {
        id: 'set-out',
        category: 'Range',
        label: 'Set Work Area Out Point',
        shortcut: 'O',
        run: () => {
          store.setWorkArea(activeSequence.inPoint ?? 0, playbackClock.time);
          showToast('Set Work Area Out');
        },
      },
      {
        id: 'marker',
        category: 'Timeline',
        label: 'Add Timeline Marker at Playhead',
        shortcut: 'M',
        run: () => {
          store.addMarker(playbackClock.time);
          showToast('Added marker');
        },
      },
      {
        id: 'fmt-4k60',
        category: 'Format',
        label: 'Switch Sequence to 4K UHD · 60 fps (16:9)',
        run: () => {
          store.setSequenceFormat(3840, 2160, 60);
          showToast('Switched to 4K 60fps');
        },
      },
      {
        id: 'fmt-916',
        category: 'Format',
        label: 'Switch Sequence to Vertical Reel · 60 fps (9:16)',
        run: () => {
          store.setSequenceFormat(1080, 1920, 60);
          showToast('Switched to 9:16 Vertical 60fps');
        },
      },
      {
        id: 'fx-cinematic',
        category: 'WebGPU FX',
        label: 'Add Cinematic Color Grade Layer',
        run: () => store.addEffectPresetToTimeline('cinematic', playbackClock.time),
      },
      {
        id: 'fx-vhs',
        category: 'WebGPU FX',
        label: 'Add VHS Retro Shader Layer',
        run: () => store.addEffectPresetToTimeline('vhs', playbackClock.time),
      },
      {
        id: 'fx-noir',
        category: 'WebGPU FX',
        label: 'Add B&W Noir Look Layer',
        run: () => store.addEffectPresetToTimeline('noir', playbackClock.time),
      },
      {
        id: 'fx-kodak',
        category: '35mm LUT',
        label: 'Add Kodak 2383 Film LUT Layer',
        run: () => store.addEffectPresetToTimeline('kodak-2383', playbackClock.time),
      },
      {
        id: 'fx-teal',
        category: '35mm LUT',
        label: 'Add Teal & Orange Cinema LUT Layer',
        run: () => store.addEffectPresetToTimeline('teal-orange', playbackClock.time),
      },
      {
        id: 'fx-fuji',
        category: '35mm LUT',
        label: 'Add Fuji Eterna Film LUT Layer',
        run: () => store.addEffectPresetToTimeline('fuji-eterna', playbackClock.time),
      },
      {
        id: 'fx-cyber',
        category: 'WebGPU FX',
        label: 'Add Cyberpunk Neon Look Layer',
        run: () => store.addEffectPresetToTimeline('cyberpunk', playbackClock.time),
      },
      {
        id: 'shortcuts',
        category: 'Help',
        label: 'Open Keyboard Shortcuts Cheat Sheet',
        shortcut: '?',
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'graph-editor',
        category: 'Animation',
        label: 'Toggle Keyframe Graph & Easing Curve Editor',
        shortcut: 'G',
        run: () => {
          setShowGraphEditor((v) => {
            const next = !v;
            if (next) setShowAudioMixer(false);
            return next;
          });
        },
      },
      {
        id: 'audio-mixer',
        category: 'Audio',
        label: 'Toggle Multi-Track Audio Mixer (Fairlight Console)',
        shortcut: '⇧M',
        run: () => {
          setShowAudioMixer((v) => {
            const next = !v;
            if (next) setShowGraphEditor(false);
            return next;
          });
        },
      },
      {
        id: 'grab-still',
        category: 'Color',
        label: 'Grab Gallery Still Frame (PNG & Split Wipe)',
        shortcut: '⇧S',
        run: () => {
          setGrabStillTrigger((n) => n + 1);
          showToast('Grabbed Still Frame to Gallery');
        },
      },
      {
        id: 'kodak-3d-lut',
        category: 'Color',
        label: 'Apply Kodak 2383 Print D65 3D LUT',
        run: () => {
          const targetFx =
            (selectedClip?.type === 'effect' ? selectedClip : null) ||
            activeSequence.clips.find((c) => c.type === 'effect');
          if (targetFx && targetFx.effect) {
            store.updateClip(targetFx.id, (c) => ({
              ...c,
              effect: {
                ...c.effect!,
                lut3d: { id: 'kodak-2383-d65', name: 'Kodak 2383 Print D65', strength: 85 },
              },
            }));
            store.selectClips([targetFx.id]);
            showToast('Applied Kodak 2383 Print D65 3D LUT');
          } else {
            store.addEffectPresetToTimeline('kodak-2383', playbackClock.time);
            showToast('Added Kodak 2383 color grade layer');
          }
        },
      },
      {
        id: 'ellipse-power-window',
        category: 'Mask',
        label: 'Toggle Ellipse GPU Shape Mask (Power Window)',
        run: () => {
          const targetVid =
            (selectedClip?.type === 'video' ? selectedClip : null) ||
            activeSequence.clips.find((c) => c.type === 'video');
          if (!targetVid) return;
          const isOn = targetVid.mask && targetVid.mask.mode !== 'none';
          store.updateClip(targetVid.id, (c) => ({
            ...c,
            mask: isOn
              ? { ...c.mask!, mode: 'none' }
              : { mode: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.36, rotation: 0, feather: 14, invert: false },
          }));
          store.selectClips([targetVid.id]);
          showToast(isOn ? 'Disabled Power Window mask' : 'Applied Ellipse Power Window mask');
        },
      },
      {
        id: 'guides',
        category: 'View',
        label: 'Toggle Title Safe Guides',
        run: () => setSafeGuides((v) => !v),
      },
      {
        id: 'reset',
        category: 'Project',
        label: 'Reset to Fresh ProjectOne Demo',
        run: () => {
          clearSavedProject();
          store.resetProject();
          playbackClock.pause();
          playbackClock.seek(10.1, true);
          showToast('Restored ProjectOne demo');
        },
      },
    ],
    [
      activeSequence.clips,
      activeSequence.inPoint,
      activeSequence.outPoint,
      handleInsertFreezeFrame,
      handleTogglePlay,
      handleToggleVoiceRecord,
      isPlaying,
      isRecordingVoice,
      selectedClip,
      showToast,
      state.selectedClipIds,
      store,
      totalDuration,
    ]
  );

  // Global Pro NLE Keyboard Shortcuts (Space, J/K/L Shuttle, I/O Range, M Marker, ⌘K Palette, ⇧⌫ Ripple)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      const key = e.key.toLowerCase();

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (key === 'j' && !meta) {
        e.preventDefault();
        playbackClock.shuttleReverse();
      } else if (key === 'k' && !meta) {
        e.preventDefault();
        playbackClock.pause();
      } else if (key === 'l' && !meta) {
        e.preventDefault();
        playbackClock.shuttleForward();
      } else if (key === 'i' && !meta) {
        e.preventDefault();
        store.setWorkArea(playbackClock.time, activeSequence.outPoint ?? totalDuration);
        showToast('Work Area In set');
      } else if (key === 'o' && !meta) {
        e.preventDefault();
        store.setWorkArea(activeSequence.inPoint ?? 0, playbackClock.time);
        showToast('Work Area Out set');
      } else if (key === 'm' && e.shiftKey && !meta) {
        e.preventDefault();
        setShowAudioMixer((v) => {
          const next = !v;
          if (next) setShowGraphEditor(false);
          return next;
        });
      } else if (key === 'm' && !meta) {
        e.preventDefault();
        store.addMarker(playbackClock.time);
        showToast('Marker added');
      } else if (key === 'g' && !meta) {
        e.preventDefault();
        setShowGraphEditor((v) => {
          const next = !v;
          if (next) setShowAudioMixer(false);
          return next;
        });
      } else if (key === 's' && e.shiftKey && !meta) {
        e.preventDefault();
        setGrabStillTrigger((n) => n + 1);
        showToast('Grabbed Still Frame to Gallery');
      } else if (key === 'f' && e.shiftKey && !meta) {
        e.preventDefault();
        handleInsertFreezeFrame();
      } else if (key === 'n' && !meta) {
        e.preventDefault();
        setSnapping((v) => !v);
      } else if (meta && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        store.undo();
      } else if (meta && (key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault();
        store.redo();
      } else if (meta && key === 'b') {
        e.preventDefault();
        store.splitAtTime(playbackClock.time);
        showToast('Split clip at playhead');
      } else if (meta && key === 'd') {
        e.preventDefault();
        if (state.selectedClipIds.length > 0) {
          store.duplicateClips(state.selectedClipIds);
          showToast('Duplicated clip');
        }
      } else if (meta && key === 'e') {
        e.preventDefault();
        playbackClock.pause();
        setExportOpen(true);
      } else if (meta && key === 'i') {
        e.preventDefault();
        fileInputRef.current?.click();
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (state.selectedClipIds.length > 0) {
          e.preventDefault();
          store.deleteClips(state.selectedClipIds, e.shiftKey);
          if (e.shiftKey) showToast('Ripple deleted clip');
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const mult = e.shiftKey ? 10 : 1;
        handleSeek(Math.max(0, playbackClock.time - mult / activeSequence.fps));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const mult = e.shiftKey ? 10 : 1;
        handleSeek(playbackClock.time + mult / activeSequence.fps);
      } else if (e.key === 'Home') {
        e.preventDefault();
        handleSeek(activeSequence.inPoint ?? 0);
      } else if (e.key === 'End') {
        e.preventDefault();
        handleSeek(activeSequence.outPoint ?? totalDuration);
      } else if (e.key === '?' && !meta) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setZoom((z) => clamp(z * 1.25, 0.18, 160));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom((z) => clamp(z * 0.78, 0.18, 160));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeSequence.fps,
    activeSequence.inPoint,
    activeSequence.outPoint,
    handleInsertFreezeFrame,
    handleSeek,
    handleTogglePlay,
    showToast,
    state.selectedClipIds,
    store,
    totalDuration,
  ]);

  // Resizers (Bottom timeline height, Left library width, Right inspector width)
  const startVerticalResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingSplit('h');
    const startY = e.clientY;
    const origH = timelineHeight;
    const onMove = (ev: MouseEvent) => {
      setTimelineHeight(clamp(origH + (startY - ev.clientY), 210, Math.max(260, window.innerHeight - 300)));
    };
    const onUp = () => {
      setDraggingSplit(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startLeftResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingSplit('left');
    const startX = e.clientX;
    const origW = leftWidth;
    const onMove = (ev: MouseEvent) => {
      setLeftWidth(clamp(origW + (ev.clientX - startX), 310, 480));
    };
    const onUp = () => {
      setDraggingSplit(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startRightResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingSplit('right');
    const startX = e.clientX;
    const origW = rightWidth;
    const onMove = (ev: MouseEvent) => {
      setRightWidth(clamp(origW - (ev.clientX - startX), 274, 420));
    };
    const onUp = () => {
      setDraggingSplit(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="editor-shell">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="video/*,audio/*,image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleImportFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={projectFileInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          try {
            const parsed = JSON.parse(await file.text());
            if (parsed?.sequences?.length) {
              store.hydrateState(parsed);
              playbackClock.pause();
              playbackClock.seek(0, true);
              showToast(`Loaded project ${parsed.projectName || file.name}`);
            }
          } catch {
            showToast('Invalid project JSON file');
          }
          e.target.value = '';
        }}
      />

      <TopBar
        projectName={state.projectName}
        saveStatus={saveStatus}
        fps={activeSequence.fps}
        snapping={snapping}
        safeGuides={safeGuides}
        canUndo={canUndo}
        canRedo={canRedo}
        hasSelection={state.selectedClipIds.length > 0}
        historyEntries={store.historyEntries}
        onJumpToHistory={(idx) => {
          store.jumpToHistory(idx);
          showToast('Jumped to history snapshot');
        }}
        showLeftPanel={!leftCollapsed}
        showInspector={showInspector}
        onRenameProject={store.setProjectName}
        onImportClick={() => fileInputRef.current?.click()}
        onNewSequence={() => {
          playbackClock.pause();
          store.addSequence();
          playbackClock.seek(0, true);
        }}
        onResetProject={() => {
          clearSavedProject();
          store.resetProject();
          playbackClock.pause();
          playbackClock.seek(10.1, true);
          showToast('Restored ProjectOne demo');
        }}
        onOpenExport={() => {
          playbackClock.pause();
          setExportOpen(true);
        }}
        onUndo={store.undo}
        onRedo={store.redo}
        onSplit={() => {
          store.splitAtTime(playbackClock.time);
          showToast('Split clip at playhead');
        }}
        onDuplicate={() => store.duplicateClips(state.selectedClipIds)}
        onDelete={() => store.deleteClips(state.selectedClipIds)}
        onToggleSafeGuides={() => setSafeGuides((v) => !v)}
        onToggleSnapping={() => setSnapping((v) => !v)}
        onToggleLeftPanel={() => setLeftCollapsed((v) => !v)}
        onToggleInspector={() => setShowInspector((v) => !v)}
        onZoomIn={() => setZoom((z) => clamp(z * 1.32, 0.18, 160))}
        onZoomOut={() => setZoom((z) => clamp(z * 0.74, 0.18, 160))}
        onFitTimeline={handleFitTimeline}
        onChangeFps={(fps) => store.setSequenceFormat(activeSequence.width, activeSequence.height, fps)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onExportProjectJson={() => {
          const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${state.projectName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne'}.concat.json`;
          a.click();
          URL.revokeObjectURL(url);
          showToast('Saved project file (.concat.json)');
        }}
        onImportProjectJson={() => projectFileInputRef.current?.click()}
      />

      {/* Upper 3-Column Resizable Studio Dock */}
      <div className="workspace-upper">
        <LeftLibraryPanel
          mediaLibrary={state.mediaLibrary}
          activePreviewThumbUrl={activePreviewThumbUrl}
          collapsed={leftCollapsed}
          width={leftWidth}
          onToggleCollapse={() => setLeftCollapsed((v) => !v)}
          onImportFiles={handleImportFiles}
          onTriggerFilePicker={() => fileInputRef.current?.click()}
          onAddMediaToTimeline={(media) => {
            store.addMediaToTimeline(media, playbackClock.time);
            showToast(`Added ${media.name} to timeline`);
          }}
          onAddTextPreset={(presetId) => {
            store.addTextPresetToTimeline(presetId, playbackClock.time);
            showToast('Added caption clip');
          }}
          onAutoCaptions={() => {
            store.generateAutoCaptions();
            showToast('Auto-generated timed captions');
          }}
          onAddEffectPreset={(presetId) => {
            store.addEffectPresetToTimeline(presetId, playbackClock.time);
            showToast('Added color look layer');
          }}
          onHoverEffectPreset={setHoverEffectPreset}
          onApplyTransition={handleApplyTransition}
          onLoadTemplate={(tpl) => {
            playbackClock.pause();
            store.loadTemplate(tpl);
            playbackClock.seek(tpl === 'creator' ? 10.1 : tpl === 'feature45' ? 0.5 : 1.5, true);
            if (tpl === 'feature45') {
              setZoom(clamp(900 / 2710, 0.18, 120));
            } else {
              setZoom(31);
            }
            showToast(tpl === 'feature45' ? 'Loaded 45-min 4K60 Feature Edit (2,700s)' : 'Loaded sequence template');
          }}
        />

        {!leftCollapsed && (
          <div
            className={`split-handle-v ${draggingSplit === 'left' ? 'dragging' : ''}`}
            onMouseDown={startLeftResize}
            title="Drag to resize Media panel"
          />
        )}

        <PreviewPanel
          sequence={activeSequence}
          mediaMap={mediaMap}
          currentTime={currentTime}
          totalDuration={totalDuration}
          isPlaying={isPlaying}
          shuttleRate={shuttleRate}
          loopRange={loopRange}
          selectedClip={selectedClip}
          safeGuides={safeGuides}
          hoverEffectPreset={hoverEffectPreset}
          onTogglePlay={handleTogglePlay}
          onToggleLoop={() => setLoopRange((v) => !v)}
          onSeek={handleSeek}
          onSelectClip={(id) => store.selectClips(id ? [id] : [])}
          onUpdateClip={store.updateClip}
          onCommitDragHistory={(label) => store.pushSnapshot(state, label)}
          onSetSequenceFormat={store.setSequenceFormat}
          onToggleSafeGuides={() => setSafeGuides((v) => !v)}
          grabStillTrigger={grabStillTrigger}
        />

        {showInspector && (
          <>
            <div
              className={`split-handle-v ${draggingSplit === 'right' ? 'dragging' : ''}`}
              onMouseDown={startRightResize}
              title="Drag to resize Inspector panel"
            />
            <InspectorPanel
              selectedClip={selectedClip}
              sequence={activeSequence}
              mediaMap={mediaMap}
              currentTime={currentTime}
              width={rightWidth}
              onUpdateClip={store.updateClip}
              onToggleKeyframe={(clipId, prop, t, val) => {
                store.toggleClipKeyframe(clipId, prop, t, val);
                showToast(`Updated ${prop} keyframe`);
              }}
              onCommitDragHistory={(label) => store.pushSnapshot(state, label)}
              onSetSequenceFormat={store.setSequenceFormat}
              onAddEffectPreset={(pid) => {
                store.addEffectPresetToTimeline(pid, playbackClock.time);
                showToast('Added WebGPU look layer');
              }}
            />
          </>
        )}
      </div>

      {/* Horizontal Split Resizer */}
      <div
        className={`split-handle-h ${draggingSplit === 'h' ? 'dragging' : ''}`}
        onMouseDown={startVerticalResize}
        title="Drag to resize timeline height"
      />

      {/* Lower Multi-Track Timeline */}
      <TimelinePanel
        sequences={state.sequences}
        activeSequence={activeSequence}
        mediaMap={mediaMap}
        currentTime={currentTime}
        totalDuration={totalDuration}
        selectedClipIds={state.selectedClipIds}
        zoom={zoom}
        snapping={snapping}
        masterMuted={masterMuted}
        canUndo={canUndo}
        canRedo={canRedo}
        height={timelineHeight}
        isRecordingVoice={isRecordingVoice}
        showGraphEditor={showGraphEditor}
        showAudioMixer={showAudioMixer}
        onToggleGraphEditor={() => {
          setShowGraphEditor((v) => {
            const next = !v;
            if (next) setShowAudioMixer(false);
            return next;
          });
        }}
        onToggleAudioMixer={() => {
          setShowAudioMixer((v) => {
            const next = !v;
            if (next) setShowGraphEditor(false);
            return next;
          });
        }}
        onSeek={handleSeek}
        onSelectClips={store.selectClips}
        onSelectSequence={(seqId) => {
          playbackClock.pause();
          seqTimeMapRef.current[activeSequence.id] = playbackClock.time;
          store.setActiveSequenceId(seqId);
          const nextTime = seqTimeMapRef.current[seqId] ?? 0;
          playbackClock.seek(nextTime, true);
          const targetSeq = state.sequences.find((s) => s.id === seqId);
          const firstActiveText = targetSeq?.clips.find(
            (c) => c.type === 'text' && nextTime >= c.startTime && nextTime <= c.startTime + c.duration
          );
          if (firstActiveText) store.selectClips([firstActiveText.id]);
        }}
        onAddSequence={() => {
          playbackClock.pause();
          store.addSequence();
          playbackClock.seek(0, true);
        }}
        onAddTrack={(type) => {
          store.addTrack(type);
          showToast(`Added ${type} track`);
        }}
        onToggleTrackProp={store.toggleTrackProp}
        onUpdateTrack={store.updateTrack}
        onUpdateClip={store.updateClip}
        onCommitDragHistory={() => store.pushSnapshot(state)}
        onUndo={store.undo}
        onRedo={store.redo}
        onSplitAtTime={(t, id) => {
          store.splitAtTime(t, id);
          showToast('Split clip');
        }}
        onDeleteClips={(ids, ripple) => {
          store.deleteClips(ids, ripple);
          if (ripple) showToast('Ripple deleted clip');
        }}
        onDuplicateClips={store.duplicateClips}
        onDetachAudio={(id) => {
          store.detachAudio(id);
          showToast('Detached audio to Audio track');
        }}
        onInsertFreezeFrame={(id) => handleInsertFreezeFrame(id)}
        onToggleSnapping={() => setSnapping((v) => !v)}
        onToggleMasterMute={() => setMasterMuted((v) => !v)}
        onQuickAddText={() => {
          store.addTextPresetToTimeline('caption-pill', playbackClock.time);
          showToast('Added caption at playhead');
        }}
        onAutoCaptions={() => {
          store.generateAutoCaptions();
          showToast('Auto-generated timed captions');
        }}
        onToggleVoiceRecord={handleToggleVoiceRecord}
        onAddMarker={(t) => {
          store.addMarker(t);
          showToast('Marker added');
        }}
        onClearMarkers={store.clearMarkers}
        onSetWorkArea={store.setWorkArea}
        onSetZoom={setZoom}
        onFitTimeline={handleFitTimeline}
        onDropLibraryItem={handleDropLibraryItem}
      />

      {exportOpen && (
        <ExportModal
          projectName={state.projectName}
          sequence={activeSequence}
          mediaMap={mediaMap}
          totalDuration={totalDuration}
          onClose={() => setExportOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette actions={paletteActions} onClose={() => setPaletteOpen(false)} />
      )}

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}

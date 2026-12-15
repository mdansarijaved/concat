'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from '../hooks/useEditorStore';
import { playbackClock } from '../engine/playbackClock';
import { INITIAL_EDITOR_STATE, INITIAL_MEDIA_LIBRARY } from '../data/initialProject';
import { DragPayload, EditorState, EffectPresetId, MediaItem, TransitionType } from '../types/editor';
import { audioEngine } from '../utils/audioEngine';
import { importMediaFile, mediaCache } from '../utils/mediaLoader';
import {
  buildPortableProjectJson,
  deleteProjectFromVault,
  duplicateProjectInVault,
  listProjectsInVault,
  loadInitialProjectFromVault,
  loadProjectFromVault,
  rehydrateProjectMedia,
  saveProjectToVault,
} from '../utils/projectVault';
import { clamp, getSequenceDuration, uid } from '../utils/timecode';
import { TopBar } from './TopBar';
import { LeftLibraryPanel } from './LeftLibraryPanel';
import { PreviewPanel } from './PreviewPanel';
import { InspectorPanel } from './InspectorPanel';
import { TimelinePanel } from './TimelinePanel';
import { FcpCenterToolbar, ToolMode } from './FcpCenterToolbar';
import { EffectsBrowserDrawer, EffectsDrawerTab } from './EffectsBrowserDrawer';
import { ExportModal } from './ExportModal';
import { AiTranscribeModal } from './AiTranscribeModal';
import { ProjectsModal } from './ProjectsModal';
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
  const [showTimeline, setShowTimeline] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [rippleMode, setRippleMode] = useState(false);
  const [rightDrawerTab, setRightDrawerTab] = useState<EffectsDrawerTab | null>(null);

  const [leftWidth, setLeftWidth] = useState(292);
  const [rightWidth, setRightWidth] = useState(284);
  const [timelineHeight, setTimelineHeight] = useState(298);
  const [draggingSplit, setDraggingSplit] = useState<'h' | 'left' | 'right' | null>(null);

  // Sync dual-theme state with pre-hydration DOM attribute & localStorage
  useEffect(() => {
    const domTheme = document.documentElement.getAttribute('data-theme');
    if (domTheme === 'light' || domTheme === 'dark') {
      setTheme(domTheme);
    }
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        window.localStorage.setItem('concat-theme', next);
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const handleToggleRightDrawer = useCallback((tab: EffectsDrawerTab) => {
    setRightDrawerTab((prev) => (prev === tab ? null : tab));
    setShowTimeline(true);
  }, []);

  const [exportOpen, setExportOpen] = useState(false);
  const [transcribeOpen, setTranscribeOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string>('proj-primary');
  const [projectCount, setProjectCount] = useState<number>(1);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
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
  const relinkFileInputRef = useRef<HTMLInputElement>(null);
  const relinkTargetMediaIdRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const seqTimeMapRef = useRef<Record<string, number>>({ 'seq-core': 10.1, 'seq-timeline-3': 1.2 });
  const voiceRecorderRef = useRef<{ recorder: MediaRecorder; stream: MediaStream } | null>(null);
  const hydratedRef = useRef(false);
  const switchingProjectRef = useRef(false);
  const activeProjectIdRef = useRef<string>('proj-primary');
  const latestStateRef = useRef<EditorState>(state);
  const activeBlobUrlsRef = useRef<string[]>([]);

  activeProjectIdRef.current = activeProjectId;
  latestStateRef.current = state;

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

  const refreshProjectCount = useCallback(async () => {
    const list = await listProjectsInVault();
    setProjectCount(Math.max(1, list.length));
  }, []);

  const persistCurrentProjectNow = useCallback(
    async (notifyToast = false) => {
      if (!hydratedRef.current || switchingProjectRef.current) return;
      store.setSaveStatus('saving');
      try {
        await saveProjectToVault(
          activeProjectIdRef.current,
          latestStateRef.current,
          playbackClock.time
        );
        const now = Date.now();
        setLastSavedAt(now);
        store.setSaveStatus('saved');
        void refreshProjectCount();
        if (notifyToast) {
          showToast(`Saved "${latestStateRef.current.projectName}" to browser vault`);
        }
      } catch {
        store.setSaveStatus('error');
        if (notifyToast) {
          showToast('Could not save project — check browser storage space');
        }
      }
    },
    [refreshProjectCount, showToast, store]
  );

  const revokeActiveBlobUrls = useCallback(() => {
    mediaCache.clearBlobEntries();
    for (const url of activeBlobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    activeBlobUrlsRef.current = [];
  }, []);

  const applyLoadedProject = useCallback(
    async (projectId: string, loadedState: EditorState, playheadSec: number, toastLabel?: string) => {
      switchingProjectRef.current = true;
      try {
        playbackClock.pause();
        revokeActiveBlobUrls();
        const rehydrated = await rehydrateProjectMedia(loadedState);
        activeBlobUrlsRef.current = rehydrated.createdBlobUrls;
        activeProjectIdRef.current = projectId;
        setActiveProjectId(projectId);
        store.hydrateState(rehydrated.state);
        store.setSaveStatus('saved');
        setLastSavedAt(Date.now());

        const nextActiveSeq =
          rehydrated.state.sequences.find((s) => s.id === rehydrated.state.activeSequenceId) ||
          rehydrated.state.sequences[0];
        const nextDur = nextActiveSeq ? getSequenceDuration(nextActiveSeq.clips) : 20;
        const safeTime = clamp(playheadSec, 0, Math.max(0.5, nextDur));
        playbackClock.seek(safeTime, true);

        if (nextDur > 120) {
          setZoom(clamp(900 / Math.max(12, nextDur + 10), 0.18, 120));
        }

        if (rehydrated.offlineCount > 0) {
          showToast(
            `${toastLabel || rehydrated.state.projectName}: ${rehydrated.offlineCount} offline file${rehydrated.offlineCount > 1 ? 's' : ''} — click Relink`
          );
        } else if (toastLabel) {
          showToast(toastLabel);
        }
      } finally {
        switchingProjectRef.current = false;
      }
    },
    [revokeActiveBlobUrls, showToast, store]
  );

  // Hydrate last active project from IndexedDB + OPFS vault (or same-origin ?project=/... deep-link) on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const params = new URLSearchParams(window.location.search);
      const projectUrl = params.get('project');
      if (projectUrl && projectUrl.startsWith('/') && !projectUrl.startsWith('//')) {
        try {
          const res = await fetch(projectUrl);
          const parsed = res.ok ? await res.json() : null;
          if (!cancelled && parsed && Array.isArray(parsed.sequences) && Array.isArray(parsed.mediaLibrary)) {
            const deepId = `proj-link-${Date.now().toString(36)}`;
            await applyLoadedProject(
              deepId,
              parsed,
              4.35,
              `Loaded project: ${parsed.projectName || 'Studio Project'}`
            );
            hydratedRef.current = true;
            await refreshProjectCount();
            return;
          }
        } catch {
          // fall back to vault
        }
      }

      try {
        const record = await loadInitialProjectFromVault();
        if (cancelled) return;
        if (record) {
          await applyLoadedProject(
            record.id,
            record.state,
            record.lastPlayheadTime ?? 10.1
          );
          setLastSavedAt(record.updatedAt);
        } else {
          // Brand-new browser vault: seed primary project cleanly
          await saveProjectToVault('proj-primary', INITIAL_EDITOR_STATE, 10.1);
          activeProjectIdRef.current = 'proj-primary';
          setActiveProjectId('proj-primary');
          setLastSavedAt(Date.now());
          store.setSaveStatus('saved');
          playbackClock.seek(10.1, true);
        }
        await refreshProjectCount();
      } catch {
        playbackClock.seek(10.1, true);
      } finally {
        if (!cancelled) {
          hydratedRef.current = true;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced IndexedDB vault auto-save (real write confirmation, zero 5MB localStorage limit!)
  useEffect(() => {
    if (!hydratedRef.current || switchingProjectRef.current) return;
    let idleId: number | null = null;
    const timerId = window.setTimeout(() => {
      const runSave = () => {
        void persistCurrentProjectNow(false);
      };
      const ric = (
        window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }
      ).requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(runSave, { timeout: 1200 });
      } else {
        runSave();
      }
    }, 600);
    return () => {
      window.clearTimeout(timerId);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
    };
  }, [state, persistCurrentProjectNow]);

  // Flush latest timeline state + playhead immediately on tab hide / close so edits right before closing survive!
  useEffect(() => {
    const flushOnExit = () => {
      if (!hydratedRef.current || switchingProjectRef.current) return;
      void saveProjectToVault(
        activeProjectIdRef.current,
        latestStateRef.current,
        playbackClock.time
      );
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushOnExit();
    };
    window.addEventListener('pagehide', flushOnExit);
    window.addEventListener('beforeunload', flushOnExit);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('pagehide', flushOnExit);
      window.removeEventListener('beforeunload', flushOnExit);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, []);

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

  // Import real local video / audio / image files (auto-persisted to browser OPFS / IndexedDB vault!)
  const handleImportFiles = useCallback(
    async (files: FileList | File[]) => {
      const arr = Array.from(files);
      if (arr.length === 0) return;
      showToast(`Importing & saving ${arr.length} file${arr.length > 1 ? 's' : ''} to vault…`);
      const imported: MediaItem[] = [];
      for (const file of arr) {
        const item = await importMediaFile(file);
        if (item.url.startsWith('blob:')) {
          activeBlobUrlsRef.current.push(item.url);
        }
        imported.push(item);
      }
      store.addMediaItems(imported);
      showToast(`Imported & saved ${imported.length} file${imported.length > 1 ? 's' : ''} to browser vault`);
    },
    [showToast, store]
  );

  // 1-Click Relink for Offline Media (persists newly linked file into OPFS vault & preserves all timeline cuts)
  const handleTriggerRelinkMedia = useCallback((mediaId: string) => {
    relinkTargetMediaIdRef.current = mediaId;
    relinkFileInputRef.current?.click();
  }, []);

  const handleRelinkFilePicked = useCallback(
    async (file: File) => {
      const targetId = relinkTargetMediaIdRef.current;
      relinkTargetMediaIdRef.current = null;
      if (!targetId) return;

      showToast(`Relinking "${file.name}"…`);
      const relinked = await importMediaFile(file, targetId);
      if (relinked.url.startsWith('blob:')) {
        activeBlobUrlsRef.current.push(relinked.url);
      }
      store.updateMediaItem(targetId, (prev) => ({
        ...prev,
        ...relinked,
        id: prev.id,
        createdAt: prev.createdAt,
        offline: false,
      }));
      showToast(`Relinked "${file.name}" and saved to vault`);
    },
    [showToast, store]
  );

  const handleRemoveMediaItem = useCallback(
    (mediaId: string) => {
      const item = mediaMap.get(mediaId);
      if (!item) return;
      let usedCount = 0;
      for (const seq of state.sequences) {
        for (const clip of seq.clips) {
          if (clip.mediaId === mediaId) usedCount++;
        }
      }
      store.removeMediaItem(mediaId);
      showToast(
        usedCount > 0
          ? `Removed "${item.name}" and ${usedCount} timeline clip${usedCount > 1 ? 's' : ''} · ⌘Z to undo`
          : `Removed "${item.name}" · ⌘Z to undo`
      );
    },
    [mediaMap, showToast, state.sequences, store]
  );

  // Multi-Project Hub handlers (Open, New Blank, Duplicate, Delete, Export JSON)
  const handleOpenVaultProject = useCallback(
    async (projectId: string) => {
      await persistCurrentProjectNow(false);
      const record = await loadProjectFromVault(projectId);
      if (!record) {
        showToast('Could not find saved project');
        return;
      }
      await applyLoadedProject(
        record.id,
        record.state,
        record.lastPlayheadTime ?? 0,
        `Opened "${record.name}"`
      );
      setProjectsOpen(false);
      await refreshProjectCount();
    },
    [applyLoadedProject, persistCurrentProjectNow, refreshProjectCount, showToast]
  );

  const handleCreateNewProject = useCallback(async () => {
    await persistCurrentProjectNow(false);
    const existing = await listProjectsInVault();
    const nextNum = existing.length + 1;
    const newId = uid('proj');
    const newState: EditorState = {
      projectName: `Untitled Project ${nextNum}`,
      activeSequenceId: 'seq-main',
      selectedClipIds: [],
      mediaLibrary: INITIAL_MEDIA_LIBRARY,
      sequences: [
        {
          id: 'seq-main',
          name: 'Main Sequence',
          fps: 60,
          width: 3840,
          height: 2160,
          inPoint: null,
          outPoint: null,
          markers: [],
          tracks: [
            { id: 'track-text-1', name: 'Text 1', type: 'text', locked: false, hidden: false, muted: false },
            { id: 'track-fx-1', name: 'Effects 1', type: 'effect', locked: false, hidden: false, muted: false },
            { id: 'track-video-1', name: 'Video 1', type: 'video', locked: false, hidden: false, muted: false },
            { id: 'track-audio-1', name: 'Audio 1', type: 'audio', locked: false, hidden: false, muted: false },
          ],
          clips: [],
        },
      ],
    };
    await saveProjectToVault(newId, newState, 0);
    await applyLoadedProject(newId, newState, 0, `Created "${newState.projectName}"`);
    setProjectsOpen(false);
    await refreshProjectCount();
  }, [applyLoadedProject, persistCurrentProjectNow, refreshProjectCount, showToast]);

  const handleDuplicateVaultProject = useCallback(
    async (projectId: string) => {
      if (projectId === activeProjectIdRef.current) {
        await persistCurrentProjectNow(false);
      }
      const dup = await duplicateProjectInVault(projectId);
      if (dup) {
        await refreshProjectCount();
        showToast(`Duplicated as "${dup.name}"`);
      }
    },
    [persistCurrentProjectNow, refreshProjectCount, showToast]
  );

  const handleDeleteVaultProject = useCallback(
    async (projectId: string) => {
      const allBefore = await listProjectsInVault();
      if (allBefore.length <= 1) {
        showToast('Cannot delete the only project');
        return;
      }

      if (projectId === activeProjectIdRef.current) {
        const nextProj = allBefore.find((p) => p.id !== projectId);
        if (nextProj) {
          const rec = await loadProjectFromVault(nextProj.id);
          if (rec) {
            await applyLoadedProject(rec.id, rec.state, rec.lastPlayheadTime ?? 0);
          }
        }
      }

      const activeKeys = new Set<string>();
      latestStateRef.current.mediaLibrary.forEach((m) => {
        if (m.storageKey) activeKeys.add(m.storageKey);
        activeKeys.add(m.id);
      });
      await deleteProjectFromVault(projectId, activeKeys);
      await refreshProjectCount();
      showToast('Deleted project & reclaimed unused storage');
    },
    [applyLoadedProject, refreshProjectCount, showToast]
  );

  const handleExportProjectJsonById = useCallback(
    async (projectId: string) => {
      if (projectId === activeProjectIdRef.current) {
        await persistCurrentProjectNow(false);
      }
      const rec = await loadProjectFromVault(projectId);
      const targetState = rec?.state || latestStateRef.current;
      const json = buildPortableProjectJson(targetState);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${targetState.projectName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne'}.concat.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported ${targetState.projectName}.concat.json`);
    },
    [persistCurrentProjectNow, showToast]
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
        if (item.url.startsWith('blob:')) {
          activeBlobUrlsRef.current.push(item.url);
        }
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
        label: 'AI Transcribe Audio → Timed Captions (Whisper)',
        run: () => {
          playbackClock.pause();
          setTranscribeOpen(true);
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
        id: 'ai-auto-cutout',
        category: 'Mask',
        label: 'Toggle AI Auto Cutout (Remove Background)',
        run: () => {
          const targetVid =
            (selectedClip?.type === 'video' ? selectedClip : null) ||
            activeSequence.clips.find((c) => c.type === 'video');
          if (!targetVid) return;
          const isOn = Boolean(targetVid.aiCutout?.enabled);
          store.updateClip(targetVid.id, (c) => ({
            ...c,
            aiCutout: {
              mode: c.aiCutout?.mode ?? 'transparent',
              threshold: c.aiCutout?.threshold ?? 50,
              feather: c.aiCutout?.feather ?? 22,
              blurStrength: c.aiCutout?.blurStrength ?? 58,
              bgColor: c.aiCutout?.bgColor ?? '#0a0a0a',
              invert: c.aiCutout?.invert ?? false,
              enabled: !isOn,
            },
          }));
          store.selectClips([targetVid.id]);
          showToast(isOn ? 'Disabled AI Auto Cutout' : 'Enabled AI Auto Cutout (On-Device GPU)');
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
        id: 'toggle-theme',
        category: 'View',
        label: theme === 'dark' ? 'Switch to Archival Light Theme' : 'Switch to Void Obsidian Dark Theme',
        run: handleToggleTheme,
      },
      {
        id: 'toggle-fx-drawer',
        category: 'View',
        label: 'Toggle Bottom-Right Effects / LUTs Browser',
        shortcut: '⌘5',
        run: () => handleToggleRightDrawer('effects'),
      },
      {
        id: 'tool-select',
        category: 'Tools',
        label: 'Select Tool (Pointer)',
        shortcut: 'A',
        run: () => setToolMode('select'),
      },
      {
        id: 'tool-blade',
        category: 'Tools',
        label: 'Blade Tool (Split Clip on Click)',
        shortcut: 'B',
        run: () => setToolMode('blade'),
      },
      {
        id: 'tool-hand',
        category: 'Tools',
        label: 'Hand Tool (Pan Timeline)',
        shortcut: 'H',
        run: () => setToolMode('hand'),
      },
      {
        id: 'save-vault',
        category: 'Project',
        label: 'Save Project to Browser Vault Now',
        shortcut: '⌘S',
        run: () => {
          void persistCurrentProjectNow(true);
        },
      },
      {
        id: 'projects-hub',
        category: 'Project',
        label: 'Open Projects Hub (Switch / Manage Projects)',
        shortcut: '⌘O',
        run: () => {
          void persistCurrentProjectNow(false).then(() => setProjectsOpen(true));
        },
      },
      {
        id: 'new-project',
        category: 'Project',
        label: 'Create New Blank 4K60 Project',
        run: () => {
          void handleCreateNewProject();
        },
      },
      {
        id: 'reset',
        category: 'Project',
        label: 'Reset Current Project to ProjectOne Demo',
        run: () => {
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
      handleCreateNewProject,
      handleInsertFreezeFrame,
      handleTogglePlay,
      handleToggleRightDrawer,
      handleToggleTheme,
      handleToggleVoiceRecord,
      isPlaying,
      isRecordingVoice,
      persistCurrentProjectNow,
      selectedClip,
      showToast,
      state.selectedClipIds,
      store,
      theme,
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
      if (meta && e.key.toLowerCase() === 's' && !e.shiftKey) {
        e.preventDefault();
        void persistCurrentProjectNow(true);
        return;
      }
      if (meta && e.key.toLowerCase() === 'o' && !e.shiftKey) {
        e.preventDefault();
        void persistCurrentProjectNow(false).then(() => setProjectsOpen(true));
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
      } else if (key === 'a' && !meta) {
        e.preventDefault();
        setToolMode('select');
      } else if (key === 'b' && !meta) {
        e.preventDefault();
        setToolMode((m) => (m === 'blade' ? 'select' : 'blade'));
      } else if (key === 'h' && !meta) {
        e.preventDefault();
        setToolMode((m) => (m === 'hand' ? 'select' : 'hand'));
      } else if (meta && key === '4') {
        e.preventDefault();
        setShowInspector((v) => !v);
      } else if (meta && key === '5') {
        e.preventDefault();
        handleToggleRightDrawer('effects');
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
    handleToggleRightDrawer,
    persistCurrentProjectNow,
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
      setLeftWidth(clamp(origW + (ev.clientX - startX), 228, 480));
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
      setRightWidth(clamp(origW - (ev.clientX - startX), 244, 420));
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
        ref={relinkFileInputRef}
        type="file"
        accept="video/*,audio/*,image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void handleRelinkFilePicked(file);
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
            const parsed = JSON.parse(await file.text()) as EditorState;
            if (parsed?.sequences?.length) {
              await persistCurrentProjectNow(false);
              const importedId = uid('proj');
              await saveProjectToVault(importedId, parsed, 0);
              await applyLoadedProject(
                importedId,
                parsed,
                0,
                `Imported project "${parsed.projectName || file.name}"`
              );
              await refreshProjectCount();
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
        lastSavedAt={lastSavedAt}
        projectCount={projectCount}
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
        showTimeline={showTimeline}
        showInspector={showInspector}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onRenameProject={store.setProjectName}
        onSaveNow={() => {
          void persistCurrentProjectNow(true);
        }}
        onOpenProjects={() => {
          void persistCurrentProjectNow(false).then(() => setProjectsOpen(true));
        }}
        onNewProject={() => {
          void handleCreateNewProject();
        }}
        onImportClick={() => fileInputRef.current?.click()}
        onNewSequence={() => {
          playbackClock.pause();
          store.addSequence();
          playbackClock.seek(0, true);
        }}
        onResetProject={() => {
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
        onToggleTimeline={() => setShowTimeline((v) => !v)}
        onToggleInspector={() => setShowInspector((v) => !v)}
        onZoomIn={() => setZoom((z) => clamp(z * 1.32, 0.18, 160))}
        onZoomOut={() => setZoom((z) => clamp(z * 0.74, 0.18, 160))}
        onFitTimeline={handleFitTimeline}
        onChangeFps={(fps) => store.setSequenceFormat(activeSequence.width, activeSequence.height, fps)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onExportProjectJson={() => {
          void handleExportProjectJsonById(activeProjectIdRef.current);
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
          onRelinkMedia={handleTriggerRelinkMedia}
          onRemoveMedia={handleRemoveMediaItem}
          onAddTextPreset={(presetId) => {
            store.addTextPresetToTimeline(presetId, playbackClock.time);
            showToast('Added caption clip');
          }}
          onAutoCaptions={() => {
            playbackClock.pause();
            setTranscribeOpen(true);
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
      {showTimeline && (
        <div
          className={`split-handle-h ${draggingSplit === 'h' ? 'dragging' : ''}`}
          onMouseDown={startVerticalResize}
          title="Drag to resize timeline height"
        />
      )}

      {/* Iconic Final Cut Pro Center Command Bridge & LCD Timecode Dashboard */}
      <FcpCenterToolbar
        activeSequence={activeSequence}
        currentTime={currentTime}
        totalDuration={totalDuration}
        isPlaying={isPlaying}
        toolMode={toolMode}
        rippleMode={rippleMode}
        snapping={snapping}
        masterMuted={masterMuted}
        canUndo={canUndo}
        canRedo={canRedo}
        hasSelection={state.selectedClipIds.length > 0}
        isRecordingVoice={isRecordingVoice}
        showGraphEditor={showGraphEditor}
        showAudioMixer={showAudioMixer}
        zoom={zoom}
        rightDrawerTab={rightDrawerTab}
        onChangeToolMode={setToolMode}
        onToggleRippleMode={() => setRippleMode((v) => !v)}
        onAddTrack={(type) => {
          store.addTrack(type);
          showToast(`Added ${type} track`);
        }}
        onUndo={store.undo}
        onRedo={store.redo}
        onSplitAtPlayhead={() => {
          store.splitAtTime(playbackClock.time);
          showToast('Split clip at playhead');
        }}
        onDeleteSelected={() => {
          store.deleteClips(state.selectedClipIds, rippleMode);
          if (rippleMode) showToast('Ripple deleted clip');
        }}
        onQuickAddText={() => {
          store.addTextPresetToTimeline('caption-pill', playbackClock.time);
          showToast('Added caption at playhead');
        }}
        onAutoCaptions={() => {
          playbackClock.pause();
          setTranscribeOpen(true);
        }}
        onToggleVoiceRecord={handleToggleVoiceRecord}
        onSeek={handleSeek}
        onToggleMasterMute={() => setMasterMuted((v) => !v)}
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
        onToggleSnapping={() => setSnapping((v) => !v)}
        onAddMarker={(t) => {
          store.addMarker(t);
          showToast('Marker added');
        }}
        onClearMarkers={store.clearMarkers}
        onSetWorkArea={store.setWorkArea}
        onSetZoom={setZoom}
        onFitTimeline={handleFitTimeline}
        onToggleRightDrawer={handleToggleRightDrawer}
      />

      {/* Lower Workspace: Magnetic Multi-Track Timeline + Collapsible FCP Effects/LUTs/Transitions Drawer */}
      {showTimeline && (
        <div className="workspace-lower" style={{ height: timelineHeight }}>
          <TimelinePanel
            sequences={state.sequences}
            activeSequence={activeSequence}
            mediaMap={mediaMap}
            currentTime={currentTime}
            selectedClipIds={state.selectedClipIds}
            zoom={zoom}
            snapping={snapping}
            masterMuted={masterMuted}
            toolMode={toolMode}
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
            onToggleTrackProp={store.toggleTrackProp}
            onUpdateTrack={store.updateTrack}
            onUpdateClip={store.updateClip}
            onMoveClipToNewTrack={(clipId, startTime, position, recordHistory) => {
              store.moveClipToNewTrack(clipId, startTime, position, recordHistory);
              showToast(`Created new track ${position}`);
            }}
            onCommitDragHistory={() => store.pushSnapshot(state)}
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
            onToggleMasterMute={() => setMasterMuted((v) => !v)}
            onSetWorkArea={store.setWorkArea}
            onSetZoom={setZoom}
            onDropLibraryItem={handleDropLibraryItem}
          />

          {rightDrawerTab && (
            <EffectsBrowserDrawer
              activeTab={rightDrawerTab}
              onChangeTab={setRightDrawerTab}
              onClose={() => setRightDrawerTab(null)}
              width={rightWidth}
              activePreviewThumbUrl={activePreviewThumbUrl}
              onAddEffectPreset={(presetId) => {
                store.addEffectPresetToTimeline(presetId, playbackClock.time);
                showToast('Added WebGPU look layer');
              }}
              onHoverEffectPreset={setHoverEffectPreset}
              onApplyTransition={handleApplyTransition}
            />
          )}
        </div>
      )}

      {transcribeOpen && (
        <AiTranscribeModal
          projectName={state.projectName}
          sequence={activeSequence}
          selectedClip={selectedClip}
          mediaMap={mediaMap}
          totalDuration={totalDuration}
          onClose={() => setTranscribeOpen(false)}
          onSeek={handleSeek}
          onTriggerImportMedia={() => fileInputRef.current?.click()}
          onApplyCaptions={(segs, stylePreset, replaceExisting) => {
            store.applyTranscriptCaptions(segs, stylePreset, replaceExisting);
            showToast(`Applied ${segs.length} AI captions to timeline`);
          }}
        />
      )}

      {projectsOpen && (
        <ProjectsModal
          activeProjectId={activeProjectId}
          onClose={() => setProjectsOpen(false)}
          onOpenProject={handleOpenVaultProject}
          onCreateProject={handleCreateNewProject}
          onDuplicateProject={handleDuplicateVaultProject}
          onDeleteProject={handleDeleteVaultProject}
          onExportProjectJsonById={handleExportProjectJsonById}
          onImportProjectJson={() => projectFileInputRef.current?.click()}
        />
      )}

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

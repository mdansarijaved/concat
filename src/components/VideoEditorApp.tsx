'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from '../hooks/useEditorStore';
import { DragPayload, EffectPresetId, MediaItem, TransitionType } from '../types/editor';
import { audioEngine } from '../utils/audioEngine';
import { importMediaFile, mediaCache } from '../utils/mediaLoader';
import { clamp, getSequenceDuration } from '../utils/timecode';
import { TopBar } from './TopBar';
import { LeftLibraryPanel } from './LeftLibraryPanel';
import { PreviewPanel } from './PreviewPanel';
import { InspectorPanel } from './InspectorPanel';
import { TimelinePanel } from './TimelinePanel';
import { ExportModal } from './ExportModal';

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

  // Starts at 00:00:10:03 (10.1s at 30fps) matching the reference screenshot
  const [currentTime, setCurrentTime] = useState(10.1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoom, setZoom] = useState(31); // ~00:00:00 to 00:00:35 across desktop width
  const [snapping, setSnapping] = useState(true);
  const [safeGuides, setSafeGuides] = useState(false);
  const [masterMuted, setMasterMuted] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [showInspector, setShowInspector] = useState(true);
  const [timelineHeight, setTimelineHeight] = useState(318);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const seqTimeMapRef = useRef<Record<string, number>>({ 'seq-core': 10.1, 'seq-timeline-3': 1.2 });
  const playTimeRef = useRef(currentTime);
  const isPlayingRef = useRef(isPlaying);
  playTimeRef.current = currentTime;
  isPlayingRef.current = isPlaying;

  const totalDuration = useMemo(
    () => getSequenceDuration(activeSequence.clips),
    [activeSequence.clips]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  // Preload built-in media thumbnails & frames
  useEffect(() => {
    mediaCache.preloadLibrary(state.mediaLibrary);
  }, [state.mediaLibrary]);

  // Sync master mute with audio engine
  useEffect(() => {
    audioEngine.setMasterMuted(masterMuted);
  }, [masterMuted]);

  // Real-time 60fps playback loop
  useEffect(() => {
    if (!isPlaying) {
      audioEngine.stopAll();
      return;
    }

    audioEngine.startPlayback(activeSequence, playTimeRef.current, mediaMap);
    let rafId = 0;
    let lastTs = performance.now();

    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const next = playTimeRef.current + dt;

      if (next >= totalDuration) {
        playTimeRef.current = 0;
        setCurrentTime(0);
        setIsPlaying(false);
        audioEngine.stopAll();
        return;
      }

      playTimeRef.current = next;
      setCurrentTime(next);
      audioEngine.updateDemoEnvelope(activeSequence, next, mediaMap);
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      audioEngine.stopAll();
    };
  }, [isPlaying, activeSequence, mediaMap, totalDuration]);

  const handleSeek = useCallback(
    (time: number) => {
      const clamped = Math.max(0, time);
      playTimeRef.current = clamped;
      setCurrentTime(clamped);
      if (isPlayingRef.current) {
        audioEngine.startPlayback(activeSequence, clamped, mediaMap);
      }
    },
    [activeSequence, mediaMap]
  );

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (!prev && playTimeRef.current >= totalDuration - 0.05) {
        playTimeRef.current = 0;
        setCurrentTime(0);
      }
      return !prev;
    });
  }, [totalDuration]);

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
        showToast('Added look layer');
      }
    },
    [mediaMap, showToast, store]
  );

  const handleApplyTransition = useCallback(
    (type: TransitionType, duration: number) => {
      const targetVideo =
        (selectedClip?.type === 'video' ? selectedClip : null) ||
        activeSequence.clips.find(
          (c) =>
            c.type === 'video' &&
            currentTime >= c.startTime &&
            currentTime <= c.startTime + c.duration
        ) ||
        activeSequence.clips.find((c) => c.type === 'video');

      if (!targetVideo) {
        showToast('Add a video clip first to apply a transition');
        return;
      }
      store.applyTransitionToClip(targetVideo.id, type, duration);
      store.selectClips([targetVideo.id]);
      showToast(`Applied transition to ${targetVideo.name}`);
    },
    [activeSequence.clips, currentTime, selectedClip, showToast, store]
  );

  const handleFitTimeline = useCallback(() => {
    const targetZoom = clamp(Math.round(920 / Math.max(12, totalDuration + 4)), 14, 120);
    setZoom(targetZoom);
  }, [totalDuration]);

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (isInput) return;

      const meta = e.metaKey || e.ctrlKey;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (meta && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        store.undo();
      } else if (meta && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        store.redo();
      } else if (meta && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        store.splitAtTime(playTimeRef.current);
        showToast('Split clip at playhead');
      } else if (meta && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (state.selectedClipIds.length > 0) {
          store.duplicateClips(state.selectedClipIds);
          showToast('Duplicated clip');
        }
      } else if (meta && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setExportOpen(true);
      } else if (meta && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        fileInputRef.current?.click();
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (state.selectedClipIds.length > 0) {
          e.preventDefault();
          store.deleteClips(state.selectedClipIds);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSeek(Math.max(0, playTimeRef.current - 1 / activeSequence.fps));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleSeek(playTimeRef.current + 1 / activeSequence.fps);
      } else if (e.key === 'Home') {
        e.preventDefault();
        handleSeek(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        handleSeek(totalDuration);
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setZoom((z) => clamp(z * 1.2, 12, 160));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom((z) => clamp(z * 0.82, 12, 160));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeSequence.fps,
    handleSeek,
    handleTogglePlay,
    showToast,
    state.selectedClipIds,
    store,
    totalDuration,
  ]);

  // Vertical splitter drag between upper workspace and timeline
  const startVerticalResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingSplit(true);
    const startY = e.clientY;
    const origH = timelineHeight;

    const onMove = (ev: MouseEvent) => {
      const dy = startY - ev.clientY;
      setTimelineHeight(clamp(origH + dy, 210, Math.max(260, window.innerHeight - 310)));
    };
    const onUp = () => {
      setDraggingSplit(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="editor-shell">
      {/* Hidden local file input for real media import */}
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

      {/* Top Application Header */}
      <TopBar
        projectName={state.projectName}
        saveStatus={saveStatus}
        fps={activeSequence.fps}
        snapping={snapping}
        safeGuides={safeGuides}
        canUndo={canUndo}
        canRedo={canRedo}
        hasSelection={state.selectedClipIds.length > 0}
        showLeftPanel={!leftCollapsed}
        showInspector={showInspector}
        onRenameProject={store.setProjectName}
        onImportClick={() => fileInputRef.current?.click()}
        onNewSequence={() => {
          store.addSequence();
          setCurrentTime(0);
        }}
        onResetProject={() => {
          store.resetProject();
          setCurrentTime(10.1);
          setIsPlaying(false);
          showToast('Restored ProjectOne demo');
        }}
        onOpenExport={() => {
          setIsPlaying(false);
          setExportOpen(true);
        }}
        onUndo={store.undo}
        onRedo={store.redo}
        onSplit={() => {
          store.splitAtTime(currentTime);
          showToast('Split clip at playhead');
        }}
        onDuplicate={() => store.duplicateClips(state.selectedClipIds)}
        onDelete={() => store.deleteClips(state.selectedClipIds)}
        onToggleSafeGuides={() => setSafeGuides((v) => !v)}
        onToggleSnapping={() => setSnapping((v) => !v)}
        onToggleLeftPanel={() => setLeftCollapsed((v) => !v)}
        onToggleInspector={() => setShowInspector((v) => !v)}
        onZoomIn={() => setZoom((z) => clamp(z * 1.25, 12, 160))}
        onZoomOut={() => setZoom((z) => clamp(z * 0.8, 12, 160))}
        onFitTimeline={handleFitTimeline}
        onChangeFps={(fps) => store.setSequenceFormat(activeSequence.width, activeSequence.height, fps)}
      />

      {/* Upper 3-Column Studio Dock */}
      <div className="workspace-upper">
        <LeftLibraryPanel
          mediaLibrary={state.mediaLibrary}
          collapsed={leftCollapsed}
          onToggleCollapse={() => setLeftCollapsed((v) => !v)}
          onImportFiles={handleImportFiles}
          onTriggerFilePicker={() => fileInputRef.current?.click()}
          onAddMediaToTimeline={(media) => {
            store.addMediaToTimeline(media, currentTime);
            showToast(`Added ${media.name} to timeline`);
          }}
          onAddTextPreset={(presetId) => {
            store.addTextPresetToTimeline(presetId, currentTime);
            showToast('Added caption clip');
          }}
          onAddEffectPreset={(presetId) => {
            store.addEffectPresetToTimeline(presetId, currentTime);
            showToast('Added look effect');
          }}
          onApplyTransition={handleApplyTransition}
          onLoadTemplate={(tpl) => {
            store.loadTemplate(tpl);
            setCurrentTime(tpl === 'creator' ? 10.1 : 1.5);
            setIsPlaying(false);
            showToast('Loaded sequence template');
          }}
        />

        <PreviewPanel
          sequence={activeSequence}
          mediaMap={mediaMap}
          currentTime={currentTime}
          totalDuration={totalDuration}
          isPlaying={isPlaying}
          selectedClip={selectedClip}
          safeGuides={safeGuides}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onSelectClip={(id) => store.selectClips(id ? [id] : [])}
          onUpdateClip={store.updateClip}
          onCommitDragHistory={() => store.pushSnapshot(state)}
          onSetSequenceFormat={store.setSequenceFormat}
          onToggleSafeGuides={() => setSafeGuides((v) => !v)}
        />

        {showInspector && (
          <InspectorPanel
            selectedClip={selectedClip}
            sequence={activeSequence}
            onUpdateClip={store.updateClip}
            onSetSequenceFormat={store.setSequenceFormat}
            onAddEffectPreset={(pid) => {
              store.addEffectPresetToTimeline(pid, currentTime);
              showToast('Added look layer');
            }}
          />
        )}
      </div>

      {/* Horizontal Split Resizer */}
      <div
        className={`split-handle-h ${draggingSplit ? 'dragging' : ''}`}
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
        onSeek={handleSeek}
        onSelectClips={store.selectClips}
        onSelectSequence={(seqId) => {
          setIsPlaying(false);
          seqTimeMapRef.current[activeSequence.id] = playTimeRef.current;
          store.setActiveSequenceId(seqId);
          const nextTime = seqTimeMapRef.current[seqId] ?? 0;
          playTimeRef.current = nextTime;
          setCurrentTime(nextTime);
          const targetSeq = state.sequences.find((s) => s.id === seqId);
          const firstActiveText = targetSeq?.clips.find(
            (c) => c.type === 'text' && nextTime >= c.startTime && nextTime <= c.startTime + c.duration
          );
          if (firstActiveText) {
            store.selectClips([firstActiveText.id]);
          }
        }}
        onAddSequence={() => {
          setIsPlaying(false);
          store.addSequence();
          setCurrentTime(0);
        }}
        onAddTrack={(type) => {
          store.addTrack(type);
          showToast(`Added ${type} track`);
        }}
        onToggleTrackProp={store.toggleTrackProp}
        onUpdateClip={store.updateClip}
        onCommitDragHistory={() => store.pushSnapshot(state)}
        onUndo={store.undo}
        onRedo={store.redo}
        onSplitAtTime={(t, id) => {
          store.splitAtTime(t, id);
          showToast('Split clip');
        }}
        onDeleteClips={store.deleteClips}
        onDuplicateClips={store.duplicateClips}
        onToggleSnapping={() => setSnapping((v) => !v)}
        onToggleMasterMute={() => setMasterMuted((v) => !v)}
        onQuickAddText={() => {
          store.addTextPresetToTimeline('caption-pill', currentTime);
          showToast('Added caption at playhead');
        }}
        onSetZoom={setZoom}
        onFitTimeline={handleFitTimeline}
        onDropLibraryItem={handleDropLibraryItem}
      />

      {/* Real WebM Video Export Modal */}
      {exportOpen && (
        <ExportModal
          projectName={state.projectName}
          sequence={activeSequence}
          mediaMap={mediaMap}
          totalDuration={totalDuration}
          onClose={() => setExportOpen(false)}
        />
      )}

      {/* Subtle Action Toast */}
      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}

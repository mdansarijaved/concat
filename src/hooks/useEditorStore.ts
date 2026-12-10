'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  AnimatableProp,
  EditorState,
  EffectPresetId,
  MediaItem,
  Sequence,
  SequenceMarker,
  TimelineClip,
  Track,
  TrackType,
  TransitionType,
} from '../types/editor';
import {
  createEffectFromPreset,
  DEFAULT_TEXT_STYLE,
  EFFECT_PRESETS,
  INITIAL_EDITOR_STATE,
  TEXT_PRESETS,
} from '../data/initialProject';
import { upsertOrRemoveKeyframe } from '../engine/keyframes';
import { clamp, uid } from '../utils/timecode';

const MAX_HISTORY = 80;

const AUTO_CAPTION_LINES = [
  'Welcome back to Concat Web Studio.',
  'Everything you see renders in real-time 4K at 60fps.',
  'Powered directly by WebGPU WGSL shaders in the browser.',
  'Drag clips, grade with 3-way wheels, and export instantly.',
];

export function useEditorStore() {
  const [state, setState] = useState<EditorState>(INITIAL_EDITOR_STATE);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving'>('saved');
  const [historyPast, setHistoryPast] = useState<EditorState[]>([]);
  const [historyFuture, setHistoryFuture] = useState<EditorState[]>([]);
  const saveTimerRef = useRef<number | null>(null);

  const triggerSavePulse = useCallback(() => {
    setSaveStatus('saving');
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      setSaveStatus('saved');
    }, 500);
  }, []);

  const commit = useCallback(
    (updater: (prev: EditorState) => EditorState, recordHistory = true) => {
      setState((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        if (recordHistory) {
          setHistoryPast((past) => [...past.slice(-(MAX_HISTORY - 1)), prev]);
          setHistoryFuture([]);
        }
        return next;
      });
      triggerSavePulse();
    },
    [triggerSavePulse]
  );

  const mutateLive = useCallback((updater: (prev: EditorState) => EditorState) => {
    setState(updater);
  }, []);

  const pushSnapshot = useCallback(
    (snapshot: EditorState) => {
      setHistoryPast((past) => [...past.slice(-(MAX_HISTORY - 1)), snapshot]);
      setHistoryFuture([]);
      triggerSavePulse();
    },
    [triggerSavePulse]
  );

  const hydrateState = useCallback((loaded: EditorState) => {
    setState(loaded);
  }, []);

  const undo = useCallback(() => {
    setHistoryPast((past) => {
      if (past.length === 0) return past;
      const previous = past[past.length - 1];
      setState((curr) => {
        setHistoryFuture((f) => [curr, ...f.slice(0, MAX_HISTORY - 1)]);
        return previous;
      });
      triggerSavePulse();
      return past.slice(0, -1);
    });
  }, [triggerSavePulse]);

  const redo = useCallback(() => {
    setHistoryFuture((future) => {
      if (future.length === 0) return future;
      const next = future[0];
      setState((curr) => {
        setHistoryPast((p) => [...p.slice(-(MAX_HISTORY - 1)), curr]);
        return next;
      });
      triggerSavePulse();
      return future.slice(1);
    });
  }, [triggerSavePulse]);

  const activeSequence = useMemo<Sequence>(() => {
    return (
      state.sequences.find((s) => s.id === state.activeSequenceId) || state.sequences[0]
    );
  }, [state.sequences, state.activeSequenceId]);

  const selectedClip = useMemo<TimelineClip | null>(() => {
    if (state.selectedClipIds.length === 0) return null;
    const id = state.selectedClipIds[0];
    return activeSequence.clips.find((c) => c.id === id) || null;
  }, [activeSequence.clips, state.selectedClipIds]);

  const mediaMap = useMemo(() => {
    const map = new Map<string, MediaItem>();
    state.mediaLibrary.forEach((m) => map.set(m.id, m));
    return map;
  }, [state.mediaLibrary]);

  const updateActiveSequence = useCallback(
    (updater: (seq: Sequence) => Sequence, recordHistory = true) => {
      commit(
        (prev) => ({
          ...prev,
          sequences: prev.sequences.map((s) =>
            s.id === prev.activeSequenceId ? updater(s) : s
          ),
        }),
        recordHistory
      );
    },
    [commit]
  );

  const setProjectName = useCallback(
    (name: string) => {
      commit((prev) => ({ ...prev, projectName: name.trim() || 'Untitled Project' }));
    },
    [commit]
  );

  const selectClips = useCallback((ids: string[]) => {
    setState((prev) => ({ ...prev, selectedClipIds: ids }));
  }, []);

  const setActiveSequenceId = useCallback((seqId: string) => {
    setState((prev) => ({
      ...prev,
      activeSequenceId: seqId,
      selectedClipIds: [],
    }));
  }, []);

  const addSequence = useCallback(() => {
    const newId = uid('seq');
    commit((prev) => {
      const idx = prev.sequences.length + 2;
      const newSeq: Sequence = {
        id: newId,
        name: `Timeline ${idx}`,
        fps: 60,
        width: 3840,
        height: 2160,
        inPoint: null,
        outPoint: null,
        markers: [],
        tracks: [
          { id: uid('track'), name: 'Text 1', type: 'text', locked: false, hidden: false, muted: false },
          { id: uid('track'), name: 'Effects 1', type: 'effect', locked: false, hidden: false, muted: false },
          { id: uid('track'), name: 'Video 1', type: 'video', locked: false, hidden: false, muted: false },
          { id: uid('track'), name: 'Audio 1', type: 'audio', locked: false, hidden: false, muted: false },
        ],
        clips: [],
      };
      return {
        ...prev,
        sequences: [...prev.sequences, newSeq],
        activeSequenceId: newId,
        selectedClipIds: [],
      };
    });
  }, [commit]);

  const addTrack = useCallback(
    (type: TrackType) => {
      updateActiveSequence((seq) => {
        const count = seq.tracks.filter((t) => t.type === type).length + 1;
        const label =
          type === 'text'
            ? `Text ${count}`
            : type === 'effect'
            ? `Effects ${count}`
            : type === 'video'
            ? `Video ${count}`
            : `Audio ${count}`;
        const newTrack: Track = {
          id: uid('track'),
          name: label,
          type,
          locked: false,
          hidden: false,
          muted: false,
        };
        const tracks = [...seq.tracks];
        const firstIdx = tracks.findIndex((t) => t.type === type);
        if (firstIdx >= 0) {
          tracks.splice(firstIdx, 0, newTrack);
        } else if (type === 'audio') {
          tracks.push(newTrack);
        } else {
          tracks.unshift(newTrack);
        }
        return { ...seq, tracks };
      });
    },
    [updateActiveSequence]
  );

  const toggleTrackProp = useCallback(
    (trackId: string, prop: 'locked' | 'hidden' | 'muted') => {
      updateActiveSequence((seq) => ({
        ...seq,
        tracks: seq.tracks.map((t) =>
          t.id === trackId ? { ...t, [prop]: !t[prop] } : t
        ),
      }));
    },
    [updateActiveSequence]
  );

  const setWorkArea = useCallback(
    (inPoint: number | null, outPoint: number | null) => {
      updateActiveSequence((seq) => ({
        ...seq,
        inPoint,
        outPoint,
      }));
    },
    [updateActiveSequence]
  );

  const addMarker = useCallback(
    (time: number, label?: string) => {
      updateActiveSequence((seq) => {
        const existing = seq.markers || [];
        const marker: SequenceMarker = {
          id: uid('mkr'),
          time: Number(Math.max(0, time).toFixed(3)),
          label: label || `Marker ${existing.length + 1}`,
          color: '#f59e0b',
        };
        return { ...seq, markers: [...existing, marker] };
      });
    },
    [updateActiveSequence]
  );

  const clearMarkers = useCallback(() => {
    updateActiveSequence((seq) => ({ ...seq, markers: [] }));
  }, [updateActiveSequence]);

  const addMediaItems = useCallback(
    (items: MediaItem[]) => {
      commit((prev) => ({
        ...prev,
        mediaLibrary: [...items, ...prev.mediaLibrary],
      }));
    },
    [commit]
  );

  const findOrCreateTrack = (seq: Sequence, type: TrackType): { seq: Sequence; trackId: string } => {
    const existing = seq.tracks.find((t) => t.type === type && !t.locked);
    if (existing) return { seq, trackId: existing.id };
    const newTrack: Track = {
      id: uid('track'),
      name: `${type.charAt(0).toUpperCase() + type.slice(1)} ${seq.tracks.filter((t) => t.type === type).length + 1}`,
      type,
      locked: false,
      hidden: false,
      muted: false,
    };
    return {
      seq: {
        ...seq,
        tracks: type === 'audio' ? [...seq.tracks, newTrack] : [newTrack, ...seq.tracks],
      },
      trackId: newTrack.id,
    };
  };

  const addMediaToTimeline = useCallback(
    (media: MediaItem, startTime: number, targetTrackId?: string) => {
      const clipId = uid('clip');
      commit((prev) => ({
        ...prev,
        selectedClipIds: [clipId],
        sequences: prev.sequences.map((seq) => {
          if (seq.id !== prev.activeSequenceId) return seq;
          const desiredType: TrackType = media.kind === 'audio' ? 'audio' : 'video';
          let nextSeq = seq;
          let trackId = targetTrackId;
          if (!trackId || !seq.tracks.some((t) => t.id === trackId && t.type === desiredType && !t.locked)) {
            const found = findOrCreateTrack(seq, desiredType);
            nextSeq = found.seq;
            trackId = found.trackId;
          }

          const clip: TimelineClip = {
            id: clipId,
            trackId,
            type: desiredType,
            name: media.name,
            mediaId: media.id,
            startTime: Math.max(0, startTime),
            duration: Math.min(media.duration || 6, 20),
            trimStart: 0,
            sourceDuration: media.duration || 6,
            transform:
              desiredType === 'video'
                ? { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 }
                : undefined,
            audio: { volume: 100, fadeIn: 0, fadeOut: 0, muted: false, speed: 1 },
          };

          return {
            ...nextSeq,
            clips: [...nextSeq.clips, clip],
          };
        }),
      }));
      return clipId;
    },
    [commit]
  );

  const addTextPresetToTimeline = useCallback(
    (presetId: string, startTime: number, targetTrackId?: string) => {
      const preset = TEXT_PRESETS.find((p) => p.id === presetId) || TEXT_PRESETS[0];
      const clipId = uid('clip');
      commit((prev) => ({
        ...prev,
        selectedClipIds: [clipId],
        sequences: prev.sequences.map((seq) => {
          if (seq.id !== prev.activeSequenceId) return seq;
          let nextSeq = seq;
          let trackId = targetTrackId;
          if (!trackId || !seq.tracks.some((t) => t.id === trackId && t.type === 'text' && !t.locked)) {
            const found = findOrCreateTrack(seq, 'text');
            nextSeq = found.seq;
            trackId = found.trackId;
          }
          const clip: TimelineClip = {
            id: clipId,
            trackId,
            type: 'text',
            name: preset.sampleText,
            startTime: Math.max(0, startTime),
            duration: 5.5,
            trimStart: 0,
            sourceDuration: 30,
            text: preset.sampleText,
            textStyle: { ...DEFAULT_TEXT_STYLE, ...preset.style },
            transform: { x: 0, y: preset.y, scale: preset.scale, rotation: 0, opacity: 100 },
          };
          return { ...nextSeq, clips: [...nextSeq.clips, clip] };
        }),
      }));
      return clipId;
    },
    [commit]
  );

  const generateAutoCaptions = useCallback(() => {
    commit((prev) => {
      const seq = prev.sequences.find((s) => s.id === prev.activeSequenceId);
      if (!seq) return prev;
      const found = findOrCreateTrack(seq, 'text');
      const audioClips = seq.clips
        .filter((c) => c.type === 'audio')
        .sort((a, b) => a.startTime - b.startTime);

      const totalEnd =
        audioClips.length > 0
          ? Math.max(...audioClips.map((a) => a.startTime + a.duration))
          : 16;

      const segmentDur = Math.max(2.5, totalEnd / AUTO_CAPTION_LINES.length);
      const generated: TimelineClip[] = AUTO_CAPTION_LINES.map((line, i) => ({
        id: uid('cap'),
        trackId: found.trackId,
        type: 'text',
        name: line,
        startTime: Number((i * segmentDur + 0.15).toFixed(2)),
        duration: Number((segmentDur - 0.25).toFixed(2)),
        trimStart: 0,
        sourceDuration: 30,
        text: line,
        textStyle: { ...DEFAULT_TEXT_STYLE },
        transform: { x: 0, y: 0.37, scale: 69, rotation: 0, opacity: 100 },
      }));

      // Replace existing clips on that text track with freshly timed auto-captions
      const kept = found.seq.clips.filter((c) => c.trackId !== found.trackId);
      return {
        ...prev,
        selectedClipIds: generated[0] ? [generated[0].id] : [],
        sequences: prev.sequences.map((s) =>
          s.id === seq.id ? { ...found.seq, clips: [...kept, ...generated] } : s
        ),
      };
    });
  }, [commit]);

  const addEffectPresetToTimeline = useCallback(
    (presetId: EffectPresetId, startTime: number, targetTrackId?: string) => {
      const def = EFFECT_PRESETS[presetId] || EFFECT_PRESETS.vivid;
      const clipId = uid('clip');
      commit((prev) => ({
        ...prev,
        selectedClipIds: [clipId],
        sequences: prev.sequences.map((seq) => {
          if (seq.id !== prev.activeSequenceId) return seq;
          let nextSeq = seq;
          let trackId = targetTrackId;
          if (!trackId || !seq.tracks.some((t) => t.id === trackId && t.type === 'effect' && !t.locked)) {
            const found = findOrCreateTrack(seq, 'effect');
            nextSeq = found.seq;
            trackId = found.trackId;
          }
          const clip: TimelineClip = {
            id: clipId,
            trackId,
            type: 'effect',
            name: def.label,
            startTime: Math.max(0, startTime),
            duration: 6.5,
            trimStart: 0,
            sourceDuration: 60,
            effect: createEffectFromPreset(presetId),
          };
          return { ...nextSeq, clips: [...nextSeq.clips, clip] };
        }),
      }));
      return clipId;
    },
    [commit]
  );

  const applyTransitionToClip = useCallback(
    (clipId: string, transitionType: TransitionType, duration = 0.6) => {
      updateActiveSequence((seq) => ({
        ...seq,
        clips: seq.clips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                transitionIn: { type: transitionType, duration },
                transitionOut: { type: transitionType, duration },
              }
            : c
        ),
      }));
    },
    [updateActiveSequence]
  );

  const updateClip = useCallback(
    (clipId: string, updater: (clip: TimelineClip) => TimelineClip, recordHistory = true) => {
      if (recordHistory) {
        updateActiveSequence((seq) => ({
          ...seq,
          clips: seq.clips.map((c) => (c.id === clipId ? updater(c) : c)),
        }));
      } else {
        mutateLive((prev) => ({
          ...prev,
          sequences: prev.sequences.map((seq) =>
            seq.id === prev.activeSequenceId
              ? {
                  ...seq,
                  clips: seq.clips.map((c) => (c.id === clipId ? updater(c) : c)),
                }
              : seq
          ),
        }));
      }
    },
    [mutateLive, updateActiveSequence]
  );

  const toggleClipKeyframe = useCallback(
    (clipId: string, prop: AnimatableProp, globalTime: number, value: number) => {
      updateClip(clipId, (clip) => {
        const localTime = clamp(globalTime - clip.startTime, 0, Math.max(0.1, clip.duration));
        return upsertOrRemoveKeyframe(clip, prop, localTime, value, 'toggle');
      });
    },
    [updateClip]
  );

  const splitAtTime = useCallback(
    (playheadTime: number, targetClipId?: string) => {
      commit((prev) => {
        const seq = prev.sequences.find((s) => s.id === prev.activeSequenceId);
        if (!seq) return prev;

        const lockedIds = new Set(seq.tracks.filter((t) => t.locked).map((t) => t.id));
        const candidates = targetClipId
          ? seq.clips.filter((c) => c.id === targetClipId)
          : prev.selectedClipIds.length > 0
          ? seq.clips.filter((c) => prev.selectedClipIds.includes(c.id))
          : seq.clips;

        const splittable = candidates.filter(
          (c) =>
            !lockedIds.has(c.trackId) &&
            playheadTime > c.startTime + 0.15 &&
            playheadTime < c.startTime + c.duration - 0.15
        );

        if (splittable.length === 0) return prev;

        const newClips: TimelineClip[] = [];
        const newSelection: string[] = [];

        for (const clip of seq.clips) {
          if (!splittable.some((s) => s.id === clip.id)) {
            newClips.push(clip);
            continue;
          }
          const offset = playheadTime - clip.startTime;
          const leftClip: TimelineClip = { ...clip, duration: offset };
          const rightId = uid('clip');
          const rightClip: TimelineClip = {
            ...clip,
            id: rightId,
            startTime: playheadTime,
            duration: clip.duration - offset,
            trimStart: clip.trimStart + offset,
            textStyle: clip.textStyle ? { ...clip.textStyle } : undefined,
            transform: clip.transform ? { ...clip.transform } : undefined,
            effect: clip.effect ? { ...clip.effect } : undefined,
            audio: clip.audio ? { ...clip.audio } : undefined,
          };
          newClips.push(leftClip, rightClip);
          newSelection.push(rightId);
        }

        return {
          ...prev,
          selectedClipIds: newSelection,
          sequences: prev.sequences.map((s) =>
            s.id === seq.id ? { ...s, clips: newClips } : s
          ),
        };
      });
    },
    [commit]
  );

  const deleteClips = useCallback(
    (ids: string[], ripple = false) => {
      if (ids.length === 0) return;
      commit((prev) => ({
        ...prev,
        selectedClipIds: prev.selectedClipIds.filter((id) => !ids.includes(id)),
        sequences: prev.sequences.map((seq) => {
          if (seq.id !== prev.activeSequenceId) return seq;
          const lockedIds = new Set(seq.tracks.filter((t) => t.locked).map((t) => t.id));
          const removed = seq.clips.filter((c) => ids.includes(c.id) && !lockedIds.has(c.trackId));
          let remaining = seq.clips.filter((c) => !ids.includes(c.id) || lockedIds.has(c.trackId));

          if (ripple && removed.length > 0) {
            // Pull subsequent clips on each affected track leftward to close the gap
            for (const del of removed) {
              remaining = remaining.map((c) =>
                c.trackId === del.trackId && c.startTime >= del.startTime + del.duration - 0.05
                  ? { ...c, startTime: Math.max(0, Number((c.startTime - del.duration).toFixed(3))) }
                  : c
              );
            }
          }
          return { ...seq, clips: remaining };
        }),
      }));
    },
    [commit]
  );

  const duplicateClips = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      commit((prev) => {
        const seq = prev.sequences.find((s) => s.id === prev.activeSequenceId);
        if (!seq) return prev;
        const added: TimelineClip[] = [];
        const newSel: string[] = [];
        for (const clip of seq.clips) {
          if (!ids.includes(clip.id)) continue;
          const newId = uid('clip');
          added.push({
            ...clip,
            id: newId,
            startTime: clip.startTime + clip.duration + 0.1,
            textStyle: clip.textStyle ? { ...clip.textStyle } : undefined,
            transform: clip.transform ? { ...clip.transform } : undefined,
            effect: clip.effect ? { ...clip.effect } : undefined,
            audio: clip.audio ? { ...clip.audio } : undefined,
          });
          newSel.push(newId);
        }
        return {
          ...prev,
          selectedClipIds: newSel,
          sequences: prev.sequences.map((s) =>
            s.id === seq.id ? { ...s, clips: [...s.clips, ...added] } : s
          ),
        };
      });
    },
    [commit]
  );

  const detachAudio = useCallback(
    (clipId: string) => {
      commit((prev) => {
        const seq = prev.sequences.find((s) => s.id === prev.activeSequenceId);
        if (!seq) return prev;
        const vid = seq.clips.find((c) => c.id === clipId && c.type === 'video');
        if (!vid || !vid.mediaId) return prev;

        const found = findOrCreateTrack(seq, 'audio');
        const newAudioId = uid('clip');
        const audioClip: TimelineClip = {
          id: newAudioId,
          trackId: found.trackId,
          type: 'audio',
          name: `${vid.name.replace(/\.[^.]+$/, '')} (Audio)`,
          mediaId: vid.mediaId,
          startTime: vid.startTime,
          duration: vid.duration,
          trimStart: vid.trimStart,
          sourceDuration: vid.sourceDuration,
          audio: {
            volume: vid.audio?.volume ?? 100,
            fadeIn: vid.audio?.fadeIn ?? 0,
            fadeOut: vid.audio?.fadeOut ?? 0,
            muted: false,
            speed: vid.audio?.speed ?? 1,
          },
        };

        const updatedClips = found.seq.clips.map((c) =>
          c.id === vid.id
            ? {
                ...c,
                audio: {
                  volume: c.audio?.volume ?? 100,
                  fadeIn: c.audio?.fadeIn ?? 0,
                  fadeOut: c.audio?.fadeOut ?? 0,
                  speed: c.audio?.speed ?? 1,
                  muted: true,
                },
              }
            : c
        );

        return {
          ...prev,
          selectedClipIds: [newAudioId],
          sequences: prev.sequences.map((s) =>
            s.id === seq.id ? { ...found.seq, clips: [...updatedClips, audioClip] } : s
          ),
        };
      });
    },
    [commit]
  );

  const insertFreezeFrame = useCallback(
    (
      clipId: string,
      atTime: number,
      frameDataUrl: string,
      frameWidth: number,
      frameHeight: number,
      freezeDuration = 2.0
    ) => {
      commit((prev) => {
        const seq = prev.sequences.find((s) => s.id === prev.activeSequenceId);
        if (!seq) return prev;
        const vid = seq.clips.find((c) => c.id === clipId && c.type === 'video');
        if (!vid) return prev;

        const clampedT = clamp(atTime, vid.startTime + 0.05, vid.startTime + vid.duration - 0.05);
        const mediaId = uid('media');
        const freezeClipId = uid('clip');
        const cleanName = vid.name.replace(/\.[^.]+$/, '');

        const freezeMedia: MediaItem = {
          id: mediaId,
          name: `${cleanName}_freeze.jpg`,
          kind: 'image',
          subCategory: 'processed',
          duration: freezeDuration,
          width: frameWidth,
          height: frameHeight,
          url: frameDataUrl,
          thumbnailUrl: frameDataUrl,
          filmstripFrames: [frameDataUrl],
          createdAt: Date.now(),
        };

        const firstDur = Number((clampedT - vid.startTime).toFixed(3));
        const secondDur = Number((vid.startTime + vid.duration - clampedT).toFixed(3));
        const canSplit = firstDur >= 0.12 && secondDur >= 0.12;

        const freezeStart = canSplit ? clampedT : vid.startTime + vid.duration;
        const freezeClip: TimelineClip = {
          id: freezeClipId,
          trackId: vid.trackId,
          type: 'video',
          name: `Freeze · ${cleanName}`,
          mediaId,
          startTime: Number(freezeStart.toFixed(3)),
          duration: freezeDuration,
          trimStart: 0,
          sourceDuration: 60,
          transform: vid.transform ? { ...vid.transform } : { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
        };

        const nextClips: TimelineClip[] = [];
        for (const c of seq.clips) {
          if (c.id === vid.id) {
            if (canSplit) {
              const leftPart: TimelineClip = {
                ...c,
                duration: firstDur,
                transitionOut: undefined,
              };
              const rightPart: TimelineClip = {
                ...c,
                id: uid('clip'),
                startTime: Number((clampedT + freezeDuration).toFixed(3)),
                duration: secondDur,
                trimStart: Number((c.trimStart + firstDur * (c.audio?.speed ?? 1)).toFixed(3)),
                transitionIn: undefined,
              };
              nextClips.push(leftPart, freezeClip, rightPart);
            } else {
              nextClips.push(c, freezeClip);
            }
          } else if (c.trackId === vid.trackId && c.startTime >= freezeStart - 0.01) {
            nextClips.push({
              ...c,
              startTime: Number((c.startTime + freezeDuration).toFixed(3)),
            });
          } else {
            nextClips.push(c);
          }
        }

        return {
          ...prev,
          selectedClipIds: [freezeClipId],
          mediaLibrary: [freezeMedia, ...prev.mediaLibrary],
          sequences: prev.sequences.map((s) =>
            s.id === seq.id ? { ...s, clips: nextClips } : s
          ),
        };
      });
    },
    [commit]
  );

  const setSequenceFormat = useCallback(
    (width: number, height: number, fps?: number) => {
      updateActiveSequence((seq) => ({
        ...seq,
        width: clamp(width, 480, 3840),
        height: clamp(height, 480, 3840),
        fps: fps ?? seq.fps,
      }));
    },
    [updateActiveSequence]
  );

  const loadTemplate = useCallback(
    (templateId: 'creator' | 'montage' | 'vertical' | 'minimal') => {
      commit((prev) => {
        const seq = prev.sequences.find((s) => s.id === prev.activeSequenceId);
        if (!seq) return prev;
        const textTrack = seq.tracks.find((t) => t.type === 'text')?.id || seq.tracks[0].id;
        const fxTrack = seq.tracks.find((t) => t.type === 'effect')?.id || seq.tracks[1]?.id || textTrack;
        const vidTrack = seq.tracks.find((t) => t.type === 'video')?.id || seq.tracks[2]?.id || textTrack;
        const audTrack = seq.tracks.find((t) => t.type === 'audio')?.id || seq.tracks[3]?.id || textTrack;

        let nextWidth = 3840;
        let nextHeight = 2160;
        let clips: TimelineClip[] = [];

        if (templateId === 'creator') {
          return { ...INITIAL_EDITOR_STATE, mediaLibrary: prev.mediaLibrary };
        } else if (templateId === 'montage') {
          clips = [
            {
              id: uid('clip'),
              trackId: textTrack,
              type: 'text',
              name: 'OUTDOOR SERIES · 4K60',
              startTime: 0.4,
              duration: 5.0,
              trimStart: 0,
              sourceDuration: 20,
              text: 'OUTDOOR SERIES · 4K60',
              textStyle: { ...DEFAULT_TEXT_STYLE, fontFamily: 'Syne', fontWeight: 800, fontSize: 9.0, background: false },
              transform: { x: 0, y: 0, scale: 95, rotation: 0, opacity: 100 },
              keyframes: {
                scale: [
                  { id: uid('kf'), time: 0, value: 82, easing: 'ease-out' },
                  { id: uid('kf'), time: 2.5, value: 104, easing: 'ease-in-out' },
                ],
              },
            },
            {
              id: uid('clip'),
              trackId: fxTrack,
              type: 'effect',
              name: 'Cinematic',
              startTime: 0,
              duration: 15,
              trimStart: 0,
              sourceDuration: 30,
              effect: createEffectFromPreset('cinematic'),
            },
            {
              id: uid('clip'),
              trackId: vidTrack,
              type: 'video',
              name: '8053491-uhd_3840_2160_60fps.mp4',
              mediaId: 'media-track',
              startTime: 0,
              duration: 5,
              trimStart: 0,
              sourceDuration: 9,
              transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
              transitionOut: { type: 'cross-dissolve', duration: 0.6 },
            },
            {
              id: uid('clip'),
              trackId: vidTrack,
              type: 'video',
              name: '16703814_3840_2160_60fps.mp4',
              mediaId: 'media-cove',
              startTime: 5,
              duration: 5,
              trimStart: 0,
              sourceDuration: 14,
              transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
              transitionIn: { type: 'cross-dissolve', duration: 0.6 },
              transitionOut: { type: 'zoom-in', duration: 0.5 },
            },
            {
              id: uid('clip'),
              trackId: vidTrack,
              type: 'video',
              name: '16826521_3840_2160_60fps.mp4',
              mediaId: 'media-night',
              startTime: 10,
              duration: 5,
              trimStart: 0,
              sourceDuration: 21,
              transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
              transitionIn: { type: 'zoom-in', duration: 0.5 },
            },
            {
              id: uid('clip'),
              trackId: audTrack,
              type: 'audio',
              name: 'speech-chatterbox_bria-1790259824207.wav',
              mediaId: 'media-speech-1',
              startTime: 0,
              duration: 11.8,
              trimStart: 0,
              sourceDuration: 11.8,
              audio: { volume: 100, fadeIn: 0.2, fadeOut: 0.4, muted: false, speed: 1 },
            },
          ];
        } else if (templateId === 'vertical') {
          nextWidth = 1080;
          nextHeight = 1920;
          clips = [
            {
              id: uid('clip'),
              trackId: textTrack,
              type: 'text',
              name: 'WATCH UNTIL THE END',
              startTime: 0.2,
              duration: 6.5,
              trimStart: 0,
              sourceDuration: 20,
              text: 'WATCH UNTIL THE END',
              textStyle: { ...DEFAULT_TEXT_STYLE, fontFamily: 'Space Grotesk', fontWeight: 700, fontSize: 5.5, color: '#fde047', background: true, backgroundColor: '#111116' },
              transform: { x: 0, y: 0.26, scale: 82, rotation: 0, opacity: 100 },
            },
            {
              id: uid('clip'),
              trackId: fxTrack,
              type: 'effect',
              name: 'Vivid',
              startTime: 0,
              duration: 10,
              trimStart: 0,
              sourceDuration: 20,
              effect: createEffectFromPreset('vivid'),
            },
            {
              id: uid('clip'),
              trackId: vidTrack,
              type: 'video',
              name: '4962731-uhd_3840_2160_60fps.mp4',
              mediaId: 'media-creator',
              startTime: 0,
              duration: 10,
              trimStart: 0,
              sourceDuration: 22,
              transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
            },
          ];
        } else {
          clips = [
            {
              id: uid('clip'),
              trackId: textTrack,
              type: 'text',
              name: 'Spring Collection',
              startTime: 0.5,
              duration: 6,
              trimStart: 0,
              sourceDuration: 20,
              text: 'Spring Collection',
              textStyle: { ...DEFAULT_TEXT_STYLE, fontFamily: 'Playfair Display', italic: true, fontWeight: 600, fontSize: 8.4, background: false },
              transform: { x: 0, y: 0, scale: 95, rotation: 0, opacity: 100 },
            },
            {
              id: uid('clip'),
              trackId: fxTrack,
              type: 'effect',
              name: 'Soft Glow',
              startTime: 0,
              duration: 10,
              trimStart: 0,
              sourceDuration: 20,
              effect: createEffectFromPreset('glow'),
            },
            {
              id: uid('clip'),
              trackId: vidTrack,
              type: 'video',
              name: '16626363_3840_2160_60fps.mp4',
              mediaId: 'media-tulips',
              startTime: 0,
              duration: 10,
              trimStart: 0,
              sourceDuration: 55,
              transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
            },
          ];
        }

        return {
          ...prev,
          selectedClipIds: clips[0] ? [clips[0].id] : [],
          sequences: prev.sequences.map((s) =>
            s.id === seq.id ? { ...s, width: nextWidth, height: nextHeight, clips } : s
          ),
        };
      });
    },
    [commit]
  );

  const resetProject = useCallback(() => {
    commit(() => INITIAL_EDITOR_STATE);
  }, [commit]);

  return {
    state,
    activeSequence,
    selectedClip,
    mediaMap,
    saveStatus,
    canUndo: historyPast.length > 0,
    canRedo: historyFuture.length > 0,
    undo,
    redo,
    pushSnapshot,
    hydrateState,
    setProjectName,
    selectClips,
    setActiveSequenceId,
    addSequence,
    addTrack,
    toggleTrackProp,
    setWorkArea,
    addMarker,
    clearMarkers,
    addMediaItems,
    addMediaToTimeline,
    addTextPresetToTimeline,
    generateAutoCaptions,
    addEffectPresetToTimeline,
    applyTransitionToClip,
    updateClip,
    toggleClipKeyframe,
    splitAtTime,
    deleteClips,
    duplicateClips,
    detachAudio,
    insertFreezeFrame,
    setSequenceFormat,
    loadTemplate,
    resetProject,
  };
}

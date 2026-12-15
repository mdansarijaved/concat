'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Aperture,
  Blend,
  ChevronDown,
  Flag,
  Hand,
  Link2,
  Magnet,
  Maximize2,
  Mic,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Scissors,
  Sliders,
  SlidersHorizontal,
  SplitSquareHorizontal,
  Square,
  Subtitles,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { Sequence, TrackType } from '../types/editor';
import { playbackClock } from '../engine/playbackClock';
import { clamp, formatTimecode, parseTimecode } from '../utils/timecode';
import { StereoBroadcastMeter } from './StereoBroadcastMeter';
import type { EffectsDrawerTab } from './EffectsBrowserDrawer';

export type ToolMode = 'select' | 'blade' | 'hand';

interface FcpCenterToolbarProps {
  activeSequence: Sequence;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  toolMode: ToolMode;
  rippleMode: boolean;
  snapping: boolean;
  masterMuted: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  isRecordingVoice: boolean;
  showGraphEditor: boolean;
  showAudioMixer: boolean;
  zoom: number;
  rightDrawerTab: EffectsDrawerTab | null;
  onChangeToolMode: (mode: ToolMode) => void;
  onToggleRippleMode: () => void;
  onAddTrack: (type: TrackType) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtPlayhead: () => void;
  onDeleteSelected: () => void;
  onQuickAddText: () => void;
  onAutoCaptions: () => void;
  onToggleVoiceRecord: () => void;
  onSeek: (time: number) => void;
  onToggleMasterMute: () => void;
  onToggleGraphEditor: () => void;
  onToggleAudioMixer: () => void;
  onToggleSnapping: () => void;
  onAddMarker: (time: number) => void;
  onClearMarkers: () => void;
  onSetWorkArea: (inPoint: number | null, outPoint: number | null) => void;
  onSetZoom: (zoom: number) => void;
  onFitTimeline: () => void;
  onToggleRightDrawer: (tab: EffectsDrawerTab) => void;
}

const MIN_ZOOM = 0.18;
const MAX_ZOOM = 160;
const LOG_SPAN = Math.log(MAX_ZOOM / MIN_ZOOM);

function zoomToSlider(zoom: number): number {
  const safe = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  return (Math.log(safe / MIN_ZOOM) / LOG_SPAN) * 100;
}

function sliderToZoom(val: number): number {
  const frac = clamp(val, 0, 100) / 100;
  return MIN_ZOOM * Math.exp(frac * LOG_SPAN);
}

export function FcpCenterToolbar({
  activeSequence,
  currentTime,
  totalDuration,
  isPlaying,
  toolMode,
  rippleMode,
  snapping,
  masterMuted,
  canUndo,
  canRedo,
  hasSelection,
  isRecordingVoice,
  showGraphEditor,
  showAudioMixer,
  zoom,
  rightDrawerTab,
  onChangeToolMode,
  onToggleRippleMode,
  onAddTrack,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onDeleteSelected,
  onQuickAddText,
  onAutoCaptions,
  onToggleVoiceRecord,
  onSeek,
  onToggleMasterMute,
  onToggleGraphEditor,
  onToggleAudioMixer,
  onToggleSnapping,
  onAddMarker,
  onClearMarkers,
  onSetWorkArea,
  onSetZoom,
  onFitTimeline,
  onToggleRightDrawer,
}: FcpCenterToolbarProps) {
  const [openMenu, setOpenMenu] = useState<'addTrack' | 'markers' | null>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);
  const isEditingTimeRef = useRef(false);
  const fpsRef = useRef(activeSequence.fps);
  fpsRef.current = activeSequence.fps;

  // Close menus on outside click
  useEffect(() => {
    if (!openMenu) return;
    const onDocClick = () => setOpenMenu(null);
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [openMenu]);

  // Direct-DOM 60fps timecode updates inside FCP LCD Dashboard (zero React re-renders during playback!)
  useEffect(() => {
    const syncTimecode = (t: number) => {
      if (timeInputRef.current && !isEditingTimeRef.current) {
        timeInputRef.current.value = formatTimecode(t, fpsRef.current);
      }
    };
    syncTimecode(playbackClock.time);
    return playbackClock.subscribeFrame((t) => syncTimecode(t));
  }, []);

  useEffect(() => {
    if (timeInputRef.current && !isEditingTimeRef.current) {
      timeInputRef.current.value = formatTimecode(currentTime, activeSequence.fps);
    }
  }, [currentTime, activeSequence.fps]);

  const commitTimecodeEdit = () => {
    isEditingTimeRef.current = false;
    const el = timeInputRef.current;
    if (!el) return;
    const parsed = parseTimecode(el.value, activeSequence.fps);
    if (parsed !== null) {
      onSeek(parsed);
      el.value = formatTimecode(parsed, activeSequence.fps);
    } else {
      el.value = formatTimecode(playbackClock.time, activeSequence.fps);
    }
  };

  const markers = activeSequence.markers || [];
  const hasWorkArea =
    activeSequence.inPoint !== null &&
    activeSequence.inPoint !== undefined &&
    activeSequence.outPoint !== null &&
    activeSequence.outPoint !== undefined &&
    activeSequence.outPoint > activeSequence.inPoint;

  return (
    <div className="fcp-center-bar" onClick={(e) => e.stopPropagation()}>
      {/* LEFT: FCP Tool Selector + Edit / Track / Capture Actions */}
      <div className="fcp-center-left">
        <div className="fcp-tool-group" role="group" aria-label="Edit Tools">
          <button
            type="button"
            className={`fcp-tool-mode-btn ${toolMode === 'select' ? 'active' : ''}`}
            title="Select Tool (A)"
            onClick={() => onChangeToolMode('select')}
          >
            <MousePointer2 size={11.5} />
            <span className="hide-compact">A</span>
          </button>
          <button
            type="button"
            className={`fcp-tool-mode-btn ${toolMode === 'blade' ? 'active' : ''}`}
            title="Blade Tool — Click any clip to split (B)"
            onClick={() => onChangeToolMode(toolMode === 'blade' ? 'select' : 'blade')}
          >
            <Scissors size={11.5} />
            <span className="hide-compact">B</span>
          </button>
          <button
            type="button"
            className={`fcp-tool-mode-btn ${toolMode === 'hand' ? 'active' : ''}`}
            title="Hand Pan Tool (H)"
            onClick={() => onChangeToolMode(toolMode === 'hand' ? 'select' : 'hand')}
          >
            <Hand size={11.5} />
            <span className="hide-compact">H</span>
          </button>
        </div>

        <div className="toolbar-sep" />

        <div style={{ position: 'relative' }}>
          <button
            type="button"
            className={`tool-btn ${openMenu === 'addTrack' ? 'active' : ''}`}
            title="Add Timeline Track"
            onClick={() => setOpenMenu(openMenu === 'addTrack' ? null : 'addTrack')}
          >
            <Plus size={13.5} />
          </button>
          {openMenu === 'addTrack' && (
            <div className="dropdown-menu" style={{ minWidth: 162, top: 'calc(100% + 4px)' }}>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onAddTrack('text');
                  setOpenMenu(null);
                }}
              >
                <span>Add Text Track</span>
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onAddTrack('effect');
                  setOpenMenu(null);
                }}
              >
                <span>Add Effects Track</span>
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onAddTrack('video');
                  setOpenMenu(null);
                }}
              >
                <span>Add Video Track</span>
              </button>
              <button
                type="button"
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

        <button type="button" className="tool-btn" title="Undo (⌘Z)" disabled={!canUndo} onClick={onUndo}>
          <Undo2 size={13} />
        </button>
        <button type="button" className="tool-btn" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={onRedo}>
          <Redo2 size={13} />
        </button>

        <div className="toolbar-sep" />

        <button
          type="button"
          className="tool-btn"
          title="Split Clip at Playhead (⌘B)"
          onClick={onSplitAtPlayhead}
        >
          <SplitSquareHorizontal size={13} />
        </button>
        <button
          type="button"
          className="tool-btn"
          title={rippleMode ? 'Ripple Delete Selected (⌫)' : 'Delete Selected (⌫ · ⇧⌫ Ripple)'}
          disabled={!hasSelection}
          onClick={onDeleteSelected}
        >
          <Trash2 size={13} />
        </button>
        <button
          type="button"
          className={`tool-btn ${rippleMode ? 'active' : ''}`}
          title="Auto-Ripple Delete Mode (Close Gaps)"
          onClick={onToggleRippleMode}
        >
          <Link2 size={13} />
        </button>

        <div className="toolbar-sep" />

        <button type="button" className="tool-btn" title="Quick Add Caption at Playhead" onClick={onQuickAddText}>
          <Type size={13} />
        </button>
        <button type="button" className="tool-btn" title="AI Whisper Auto-Captions" onClick={onAutoCaptions}>
          <Subtitles size={13} />
        </button>
        <button
          type="button"
          className={`tool-btn ${isRecordingVoice ? 'recording-btn' : ''}`}
          title={isRecordingVoice ? 'Stop Recording Voiceover' : 'Record Microphone Voiceover'}
          onClick={onToggleVoiceRecord}
        >
          {isRecordingVoice ? <Square size={10.5} fill="currentColor" /> : <Mic size={13} />}
        </button>
      </div>

      {/* CENTER: Iconic FCP Chamfered Hardware LCD Timecode & Stereo Peak Dashboard */}
      <div className="fcp-lcd-shell">
        <div className="fcp-lcd-body">
          <span
            className={`fcp-lcd-status-dot ${isPlaying ? 'playing' : ''}`}
            title={isPlaying ? 'Playback Active (60fps)' : 'Playback Paused'}
          />
          <input
            ref={timeInputRef}
            type="text"
            className="timecode-box"
            defaultValue={formatTimecode(currentTime, activeSequence.fps)}
            aria-label="Playhead Timecode"
            title="Playhead SMPTE Timecode — Click to type exact HH:MM:SS:FF and press Enter"
            onFocus={(e) => {
              isEditingTimeRef.current = true;
              e.currentTarget.select();
            }}
            onBlur={commitTimecodeEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                isEditingTimeRef.current = false;
                e.currentTarget.value = formatTimecode(playbackClock.time, activeSequence.fps);
                e.currentTarget.blur();
              }
            }}
          />
          <span className="timecode-total">/ {formatTimecode(totalDuration, activeSequence.fps)}</span>
          <span
            style={{
              width: 1,
              height: 16,
              background: 'var(--rule-hairline)',
              flexShrink: 0,
            }}
          />
          <StereoBroadcastMeter
            isPlaying={isPlaying}
            muted={masterMuted}
            onToggleMute={onToggleMasterMute}
          />
        </div>
      </div>

      {/* RIGHT: Curves, Mixer, Snap, Markers, Smooth FCP Zoom Slider, & FX/LUT/Trans Browser Toggles */}
      <div className="fcp-center-right">
        <button
          type="button"
          className={`tool-btn ${showGraphEditor ? 'active' : ''}`}
          title="Keyframe Graph & Easing Curve Editor (G)"
          onClick={onToggleGraphEditor}
        >
          <Activity size={13} />
        </button>
        <button
          type="button"
          className={`tool-btn ${showAudioMixer ? 'active' : ''}`}
          title="Multi-Track Audio Mixer (⇧M)"
          onClick={onToggleAudioMixer}
        >
          <SlidersHorizontal size={13} />
        </button>
        <button
          type="button"
          className={`tool-btn ${snapping ? 'active' : ''}`}
          title="Magnetic Snapping (N)"
          onClick={onToggleSnapping}
        >
          <Magnet size={13} />
        </button>

        <div style={{ position: 'relative' }}>
          <button
            type="button"
            className={`compact-select-btn ${openMenu === 'markers' ? 'active' : ''}`}
            style={{ padding: '0 6px' }}
            title="Markers & In/Out Range (M / I / O)"
            onClick={() => setOpenMenu(openMenu === 'markers' ? null : 'markers')}
          >
            <Flag size={11.5} />
            <ChevronDown size={9.5} />
          </button>
          {openMenu === 'markers' && (
            <div className="dropdown-menu align-right" style={{ minWidth: 204, top: 'calc(100% + 4px)' }}>
              <button
                type="button"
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
                type="button"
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
                type="button"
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
                  type="button"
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
                  type="button"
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
                    type="button"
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

        <div className="toolbar-sep" />

        {/* Smooth Logarithmic FCP Timeline Zoom Slider */}
        <div className="fcp-zoom-slider-wrap" title="Timeline Zoom (⌘/Ctrl + Scroll or - / +)">
          <button
            type="button"
            className="track-ctrl-btn"
            title="Zoom Out (-)"
            onClick={() => onSetZoom(clamp(zoom * 0.72, MIN_ZOOM, MAX_ZOOM))}
          >
            <Minus size={11} />
          </button>
          <input
            type="range"
            className="studio-range fcp-zoom-range"
            min={0}
            max={100}
            step={0.5}
            value={zoomToSlider(zoom)}
            onChange={(e) => onSetZoom(sliderToZoom(Number(e.target.value)))}
            aria-label="Timeline Zoom"
          />
          <button
            type="button"
            className="track-ctrl-btn"
            title="Zoom In (+)"
            onClick={() => onSetZoom(clamp(zoom * 1.38, MIN_ZOOM, MAX_ZOOM))}
          >
            <Plus size={11} />
          </button>
          <button
            type="button"
            className="track-ctrl-btn"
            title="Fit Timeline to View (⇧Z)"
            onClick={onFitTimeline}
          >
            <Maximize2 size={10.5} />
          </button>
        </div>

        <div className="toolbar-sep" />

        {/* Bottom-Right FCP Effects / LUTs / Transitions Browser Toggle Group */}
        <div className="fcp-drawer-toggle-group" role="group" aria-label="Effects & Transitions Browser">
          <button
            type="button"
            className={`fcp-drawer-btn ${rightDrawerTab === 'effects' ? 'active' : ''}`}
            title="Toggle Effects Browser (⌘5)"
            onClick={() => onToggleRightDrawer('effects')}
          >
            <Aperture size={11.5} />
            <span>Effects</span>
          </button>
          <button
            type="button"
            className={`fcp-drawer-btn ${rightDrawerTab === 'filters' ? 'active' : ''}`}
            title="Toggle Color LUTs Browser"
            onClick={() => onToggleRightDrawer('filters')}
          >
            <Sliders size={11.5} />
            <span>LUTs</span>
          </button>
          <button
            type="button"
            className={`fcp-drawer-btn ${rightDrawerTab === 'transitions' ? 'active' : ''}`}
            title="Toggle Transitions Browser"
            onClick={() => onToggleRightDrawer('transitions')}
          >
            <Blend size={11.5} />
            <span>Transitions</span>
          </button>
        </div>
      </div>
    </div>
  );
}

'use client';

import React, { useEffect, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Aperture,
  ChevronDown,
  ChevronRight,
  Diamond,
  Download,
  Film,
  FlipHorizontal2,
  FlipVertical2,
  Info,
  Palette,
  RotateCcw,
  Sliders,
  Type,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  STUDIO_FPS_OPTIONS,
  buildSequenceResolutionOptions,
  clampEvenDimension,
  findResolutionPreset,
} from '../data/resolutionPresets';
import {
  AiCutoutMode,
  AiCutoutProps,
  AnimatableProp,
  BlendMode,
  ClipAspectRatio,
  EffectPresetId,
  MaskMode,
  MaskPoint,
  MaskProps,
  MediaItem,
  Sequence,
  TimelineClip,
  TransitionType,
} from '../types/editor';
import { aiSegmentationEngine } from '../engine/aiSegmentation';
import { CLIP_ASPECT_RATIO_OPTIONS } from '../engine/clipFraming';
import {
  createEffectFromPreset,
  DEFAULT_TEXT_STYLE,
  EFFECT_PRESETS,
  FONT_OPTIONS,
  FONT_WEIGHT_OPTIONS,
  TRANSITION_PRESETS,
} from '../data/initialProject';
import {
  evaluateClipEffectIntensity,
  evaluateClipTransform,
  evaluateClipVolume,
  hasKeyframeNear,
  upsertOrRemoveKeyframe,
} from '../engine/keyframes';
import { clamp, formatShortDuration, uid } from '../utils/timecode';
import { StudioSelect } from './StudioSelect';
import { ColorWheelControl, HslSecondaryMixer, LiveHistogramScope, ToneCurveEditor } from './ColorScopePanel';
import { BUILTIN_3D_LUTS, parseCubeLut } from '../engine/cubeLut';
import { exportGradeAsCubeLut } from '../engine/gradeUtils';

interface InspectorPanelProps {
  selectedClip: TimelineClip | null;
  sequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  currentTime: number;
  width: number;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onToggleKeyframe: (
    clipId: string,
    prop: AnimatableProp,
    globalTime: number,
    value: number
  ) => void;
  onCommitDragHistory: (label?: string) => void;
  onSetSequenceFormat: (width: number, height: number, fps?: number) => void;
  onAddEffectPreset: (presetId: EffectPresetId) => void;
}

type InspectorTab = 'primary' | 'effects' | 'audio' | 'info';

function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={`toggle-switch ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}

function KeyframeDiamondBtn({
  active,
  hasAny,
  onClick,
  label,
}: {
  active: boolean;
  hasAny: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className={`kf-diamond-btn ${active ? 'active' : hasAny ? 'armed' : ''}`}
      title={active ? `Remove ${label} keyframe` : `Add ${label} keyframe at playhead`}
      onClick={onClick}
    >
      <Diamond size={10} fill={active ? 'currentColor' : 'none'} />
    </button>
  );
}

function normalizeHexDisplay(hex: string): string {
  return hex.replace(/^#/, '').toLowerCase();
}

export function InspectorPanel({
  selectedClip,
  sequence,
  mediaMap,
  currentTime,
  width,
  onUpdateClip,
  onToggleKeyframe,
  onCommitDragHistory,
  onSetSequenceFormat,
  onAddEffectPreset,
}: InspectorPanelProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>('primary');
  const [typoOpen, setTypoOpen] = useState(true);
  const [extraOpen, setExtraOpen] = useState(true);
  const [wheelsOpen, setWheelsOpen] = useState(true);
  const [lutOpen, setLutOpen] = useState(true);
  const [lutError, setLutError] = useState<string | null>(null);
  const [curvesOpen, setCurvesOpen] = useState(true);
  const [hslOpen, setHslOpen] = useState(true);
  const [opticalOpen, setOpticalOpen] = useState(true);
  const [cropOpen, setCropOpen] = useState(false);
  const [aiCutoutOpen, setAiCutoutOpen] = useState(true);
  const [aiStatus, setAiStatus] = useState(() => aiSegmentationEngine.getStatus());
  const [maskOpen, setMaskOpen] = useState(true);
  const [chromaOpen, setChromaOpen] = useState(false);

  useEffect(() => {
    return aiSegmentationEngine.subscribe(() => {
      setAiStatus(aiSegmentationEngine.getStatus());
    });
  }, []);
  const [hexDraftColor, setHexDraftColor] = useState('ffffff');
  const [hexDraftBg, setHexDraftBg] = useState('000000');
  const [customSeqMode, setCustomSeqMode] = useState(false);

  useEffect(() => {
    setActiveTab('primary');
  }, [selectedClip?.id, selectedClip?.type]);

  useEffect(() => {
    if (selectedClip?.type === 'text') {
      const st = { ...DEFAULT_TEXT_STYLE, ...selectedClip.textStyle };
      setHexDraftColor(normalizeHexDisplay(st.color));
      setHexDraftBg(normalizeHexDisplay(st.backgroundColor));
    }
  }, [selectedClip?.id, selectedClip?.textStyle, selectedClip?.type]);

  const startScrub = (
    e: React.MouseEvent,
    startVal: number,
    step: number,
    min: number,
    max: number,
    onApply: (val: number) => void
  ) => {
    e.preventDefault();
    const startX = e.clientX;
    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const next = clamp(Number((startVal + dx * step).toFixed(1)), min, max);
      onApply(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const primaryTabLabel = !selectedClip
    ? 'Sequence'
    : selectedClip.type === 'text'
    ? 'Title'
    : selectedClip.type === 'video'
    ? 'Video'
    : selectedClip.type === 'effect'
    ? 'Color'
    : 'Audio';

  const primaryTabIcon = !selectedClip ? (
    <Sliders size={11.5} />
  ) : selectedClip.type === 'text' ? (
    <Type size={11.5} />
  ) : selectedClip.type === 'video' ? (
    <Film size={11.5} />
  ) : selectedClip.type === 'effect' ? (
    <Palette size={11.5} />
  ) : (
    <Volume2 size={11.5} />
  );

  const roleBadge = !selectedClip
    ? 'SEQ'
    : selectedClip.type === 'video'
    ? 'VID'
    : selectedClip.type === 'text'
    ? 'TXT'
    : selectedClip.type === 'effect'
    ? 'FX'
    : 'AUD';

  const handleResetSelectedClip = () => {
    if (!selectedClip) return;
    if (selectedClip.type === 'text') {
      onUpdateClip(selectedClip.id, (c) => ({
        ...c,
        textStyle: { ...DEFAULT_TEXT_STYLE },
        transform: { x: 0, y: 0.37, scale: 69, rotation: 0, opacity: 100 },
        keyframes: undefined,
      }));
    } else if (selectedClip.type === 'video') {
      onUpdateClip(selectedClip.id, (c) => ({
        ...c,
        transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
        chromaKey: undefined,
        mask: undefined,
        aiCutout: undefined,
        keyframes: undefined,
      }));
    } else if (selectedClip.type === 'effect' && selectedClip.effect) {
      onUpdateClip(selectedClip.id, (c) => ({
        ...c,
        effect: createEffectFromPreset(c.effect!.preset),
        keyframes: undefined,
      }));
    } else if (selectedClip.type === 'audio') {
      onUpdateClip(selectedClip.id, (c) => ({
        ...c,
        audio: {
          volume: 100,
          fadeIn: 0,
          fadeOut: 0,
          muted: false,
          speed: 1,
          pan: 0,
          noiseReduction: false,
          eq: { low: 0, mid: 0, high: 0, compressor: false },
        },
        keyframes: undefined,
      }));
    }
  };

  const localTime = selectedClip
    ? clamp(currentTime - selectedClip.startTime, 0, Math.max(0.1, selectedClip.duration))
    : 0;

  const applyMotionPreset = (clip: TimelineClip, preset: 'ken-burns' | 'zoom-out' | 'fade-io' | 'pop-in' | 'clear') => {
    const dur = Math.max(0.6, clip.duration);
    if (preset === 'clear') {
      onUpdateClip(clip.id, (c) => ({ ...c, keyframes: undefined }));
      return;
    }
    if (preset === 'ken-burns') {
      onUpdateClip(clip.id, (c) => ({
        ...c,
        keyframes: {
          ...c.keyframes,
          scale: [
            { id: uid('kf'), time: 0, value: 100, easing: 'linear' },
            { id: uid('kf'), time: dur, value: 118, easing: 'ease-in-out' },
          ],
        },
      }));
    } else if (preset === 'zoom-out') {
      onUpdateClip(clip.id, (c) => ({
        ...c,
        keyframes: {
          ...c.keyframes,
          scale: [
            { id: uid('kf'), time: 0, value: 120, easing: 'ease-out' },
            { id: uid('kf'), time: dur, value: 100, easing: 'ease-out' },
          ],
        },
      }));
    } else if (preset === 'fade-io') {
      const f = Math.min(0.65, dur * 0.25);
      onUpdateClip(clip.id, (c) => ({
        ...c,
        keyframes: {
          ...c.keyframes,
          opacity: [
            { id: uid('kf'), time: 0, value: 0, easing: 'ease-out' },
            { id: uid('kf'), time: f, value: 100, easing: 'ease-out' },
            { id: uid('kf'), time: Math.max(f + 0.1, dur - f), value: 100, easing: 'linear' },
            { id: uid('kf'), time: dur, value: 0, easing: 'ease-in' },
          ],
        },
      }));
    } else if (preset === 'pop-in') {
      const baseScale = clip.transform?.scale ?? (clip.type === 'text' ? 69 : 100);
      onUpdateClip(clip.id, (c) => ({
        ...c,
        keyframes: {
          ...c.keyframes,
          scale: [
            { id: uid('kf'), time: 0, value: Math.max(20, Math.round(baseScale * 0.65)), easing: 'spring' },
            { id: uid('kf'), time: Math.min(0.45, dur * 0.4), value: baseScale, easing: 'spring' },
          ],
        },
      }));
    }
  };

  return (
    <aside className="studio-panel inspector-panel" style={{ width }}>
      {/* Top FCP Contextual Inspector Icon Tabs */}
      <div className="inspector-header">
        <div className="segmented-tabs">
          <button
            className={`segmented-tab ${activeTab === 'primary' ? 'active' : ''}`}
            onClick={() => setActiveTab('primary')}
            title={`${primaryTabLabel} Inspector`}
          >
            {primaryTabIcon}
            <span>{primaryTabLabel}</span>
          </button>
          {selectedClip && selectedClip.type !== 'audio' && selectedClip.type !== 'effect' && (
            <button
              className={`segmented-tab ${activeTab === 'effects' ? 'active' : ''}`}
              onClick={() => setActiveTab('effects')}
              title="Color & Optical Effects"
            >
              <Aperture size={11.5} />
              <span>Color</span>
            </button>
          )}
          {selectedClip?.type === 'video' && (
            <button
              className={`segmented-tab ${activeTab === 'audio' ? 'active' : ''}`}
              onClick={() => setActiveTab('audio')}
              title="Audio Mix & Parametric EQ"
            >
              <Volume2 size={11.5} />
              <span>Audio</span>
            </button>
          )}
          {selectedClip && (
            <button
              className={`segmented-tab ${activeTab === 'info' ? 'active' : ''}`}
              onClick={() => setActiveTab('info')}
              title="Sequence Info & Live Broadcast Scopes"
            >
              <Info size={11.5} />
              <span>Info</span>
            </button>
          )}
        </div>
      </div>

      {/* FCP Active Selection Context Rail */}
      <div className="inspector-context-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
          <span className="spec-chip">{roleBadge}</span>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              color: 'var(--ink-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={selectedClip ? selectedClip.name : sequence.name}
          >
            {selectedClip ? selectedClip.name : sequence.name}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 9.5, color: 'var(--ink-muted)' }}>
            {selectedClip
              ? formatShortDuration(selectedClip.duration)
              : `${sequence.width}×${sequence.height}`}
          </span>
          {selectedClip && (
            <button
              className="icon-btn"
              style={{ width: 22, height: 22 }}
              title="Reset Clip Properties"
              onClick={handleResetSelectedClip}
            >
              <RotateCcw size={11.5} />
            </button>
          )}
        </div>
      </div>

      <div
        className="inspector-scroll"
        onMouseDownCapture={(e) => {
          const el = e.target as HTMLElement | null;
          if (!el) return;
          const isRange = el.tagName === 'INPUT' && ((el as HTMLInputElement).type === 'range' || (el as HTMLInputElement).type === 'color');
          const isInteractiveSvg = Boolean(el.closest('svg') || el.closest('.color-wheel-pad'));
          if (isRange || isInteractiveSvg) {
            const label =
              selectedClip?.type === 'effect'
                ? `Grade · ${selectedClip.name}`
                : selectedClip?.type === 'audio'
                ? `Audio · ${selectedClip.name}`
                : selectedClip
                ? `Adjust · ${selectedClip.name}`
                : 'Inspector Adjust';
            onCommitDragHistory(label);
          }
        }}
      >
        {/* NO CLIP SELECTED or INFO TAB -> Sequence Settings + Live 3-Mode Scopes */}
        {(!selectedClip || activeTab === 'info') && (
          <div className="inspector-section">
            <div className="inspector-section-toggle">
              <span>Project Properties</span>
            </div>
            <div className="prop-row">
              <span className="prop-label">Sequence</span>
              <span style={{ fontSize: 11.5, color: 'var(--text-primary)' }}>{sequence.name}</span>
            </div>
            <div className="prop-row">
              <span className="prop-label">Resolution</span>
              <div className="prop-control">
                <StudioSelect
                  ariaLabel="Sequence resolution"
                  value={
                    !customSeqMode && findResolutionPreset(sequence.width, sequence.height)
                      ? `${sequence.width}x${sequence.height}`
                      : 'custom'
                  }
                  options={buildSequenceResolutionOptions(sequence.width, sequence.height)}
                  onChange={(val) => {
                    if (val === 'custom') {
                      setCustomSeqMode(true);
                      return;
                    }
                    setCustomSeqMode(false);
                    const [w, h] = val.split('x').map(Number);
                    onSetSequenceFormat(w, h);
                  }}
                />
              </div>
            </div>
            {(customSeqMode || !findResolutionPreset(sequence.width, sequence.height)) && (
              <div className="prop-row">
                <span className="prop-label">Custom Size</span>
                <div className="prop-control" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="number"
                    aria-label="Custom sequence width"
                    className="studio-num-input"
                    style={{ width: '100%' }}
                    min={128}
                    max={8192}
                    step={2}
                    defaultValue={sequence.width}
                    key={`seq-w-${sequence.width}`}
                    onBlur={(e) =>
                      onSetSequenceFormat(clampEvenDimension(Number(e.target.value) || sequence.width), sequence.height)
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                  <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>×</span>
                  <input
                    type="number"
                    aria-label="Custom sequence height"
                    className="studio-num-input"
                    style={{ width: '100%' }}
                    min={128}
                    max={8192}
                    step={2}
                    defaultValue={sequence.height}
                    key={`seq-h-${sequence.height}`}
                    onBlur={(e) =>
                      onSetSequenceFormat(sequence.width, clampEvenDimension(Number(e.target.value) || sequence.height))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                </div>
              </div>
            )}
            <div className="prop-row">
              <span className="prop-label">Frame Rate</span>
              <div className="prop-control">
                <StudioSelect
                  ariaLabel="Frame rate"
                  value={String(sequence.fps)}
                  options={STUDIO_FPS_OPTIONS.map((f) => ({ value: f.value, label: f.label }))}
                  onChange={(val) => onSetSequenceFormat(sequence.width, sequence.height, Number(val))}
                />
              </div>
            </div>

            <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
            <LiveHistogramScope sequence={sequence} currentTime={currentTime} mediaMap={mediaMap} />
          </div>
        )}

        {/* TEXT CLIP — PRIMARY TAB (Exact Typography Layout Above the Fold) */}
        {selectedClip?.type === 'text' && activeTab === 'primary' && (() => {
          const st = { ...DEFAULT_TEXT_STYLE, ...selectedClip.textStyle };
          const evalTr = evaluateClipTransform(selectedClip, currentTime);

          const patchStyle = (patch: Partial<typeof st>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, textStyle: { ...DEFAULT_TEXT_STYLE, ...c.textStyle, ...patch } }),
              record
            );
          };

          const patchAnimatedProp = (prop: 'scale' | 'rotation' | 'opacity', val: number) => {
            onUpdateClip(
              selectedClip.id,
              (c) => {
                const base = c.transform || evalTr;
                let updated: TimelineClip = { ...c, transform: { ...base, [prop]: val } };
                if (c.keyframes?.[prop]?.length) {
                  updated = upsertOrRemoveKeyframe(updated, prop, localTime, val, 'upsert');
                }
                return updated;
              },
              false
            );
          };

          return (
            <>
              <div className="inspector-section">
                <button className="inspector-section-toggle" onClick={() => setTypoOpen((v) => !v)}>
                  <span>Typography</span>
                  {typoOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
                </button>

                {typoOpen && (
                  <>
                    <div className="prop-row">
                      <span className="prop-label">Font</span>
                      <div className="prop-control">
                        <StudioSelect
                          ariaLabel="Font family"
                          value={st.fontFamily}
                          options={FONT_OPTIONS.map((f) => ({ value: f, label: f, fontFamily: f }))}
                          onChange={(val) => patchStyle({ fontFamily: val })}
                        />
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">Font Weight</span>
                      <div className="prop-control">
                        <StudioSelect
                          ariaLabel="Font weight"
                          value={String(st.fontWeight)}
                          options={FONT_WEIGHT_OPTIONS.map((w) => ({ value: String(w.value), label: w.label }))}
                          onChange={(val) => patchStyle({ fontWeight: Number(val) })}
                        />
                      </div>
                    </div>

                    <div className="prop-row">
                      <span
                        className="prop-label scrubbable"
                        title="Drag horizontally to scrub size"
                        onMouseDown={(e) =>
                          startScrub(e, st.fontSize, 0.08, 1.5, 24, (val) => patchStyle({ fontSize: val }, false))
                        }
                      >
                        Size
                      </span>
                      <div className="prop-control">
                        <input
                          type="number"
                          step="0.1"
                          min="1.5"
                          max="24"
                          className="studio-num-input"
                          value={st.fontSize}
                          onChange={(e) => patchStyle({ fontSize: clamp(Number(e.target.value) || 6.6, 1.5, 24) })}
                        />
                        <span className="unit-suffix">%</span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">Italic</span>
                      <ToggleSwitch checked={st.italic} onChange={(v) => patchStyle({ italic: v })} ariaLabel="Toggle italic" />
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">Color</span>
                      <div className="hex-input-group">
                        <span className="hex-prefix">#</span>
                        <input
                          className="hex-input"
                          maxLength={6}
                          value={hexDraftColor}
                          onChange={(e) => {
                            const val = e.target.value.replace(/[^0-9a-fA-F]/g, '');
                            setHexDraftColor(val);
                            if (val.length === 6) patchStyle({ color: `#${val}` });
                          }}
                          onBlur={() => setHexDraftColor(normalizeHexDisplay(st.color))}
                        />
                        <label className="color-swatch-label" style={{ backgroundColor: st.color }} title="Pick text color">
                          <input type="color" className="color-swatch-input" value={st.color} onChange={(e) => patchStyle({ color: e.target.value })} />
                        </label>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span
                        className="prop-label scrubbable"
                        title="Drag horizontally to scrub opacity"
                        onMouseDown={(e) =>
                          startScrub(e, st.opacity, 0.5, 0, 100, (val) => patchStyle({ opacity: Math.round(val) }, false))
                        }
                      >
                        Opacity
                      </span>
                      <div className="prop-control">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          className="studio-num-input"
                          value={st.opacity}
                          onChange={(e) => patchStyle({ opacity: clamp(Number(e.target.value) || 0, 0, 100) })}
                        />
                        <span className="unit-suffix">%</span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">
                        Drop shadow
                        <span className="help-dot" title="Adds soft shadow behind caption text">?</span>
                      </span>
                      <ToggleSwitch checked={st.dropShadow} onChange={(v) => patchStyle({ dropShadow: v })} ariaLabel="Toggle drop shadow" />
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">
                        Background
                        <span className="help-dot" title="Renders a rounded pill behind caption text">?</span>
                      </span>
                      <ToggleSwitch checked={st.background} onChange={(v) => patchStyle({ background: v })} ariaLabel="Toggle background" />
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">Background color</span>
                      <div className="hex-input-group">
                        <span className="hex-prefix">#</span>
                        <input
                          className="hex-input"
                          maxLength={6}
                          value={hexDraftBg}
                          onChange={(e) => {
                            const val = e.target.value.replace(/[^0-9a-fA-F]/g, '');
                            setHexDraftBg(val);
                            if (val.length === 6) patchStyle({ backgroundColor: `#${val}` });
                          }}
                          onBlur={() => setHexDraftBg(normalizeHexDisplay(st.backgroundColor))}
                        />
                        <label className="color-swatch-label" style={{ backgroundColor: st.backgroundColor }} title="Pick background color">
                          <input type="color" className="color-swatch-input" value={st.backgroundColor} onChange={(e) => patchStyle({ backgroundColor: e.target.value })} />
                        </label>
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div style={{ height: 1, background: 'var(--border-panel)' }} />

              <div className="inspector-section">
                <button className="inspector-section-toggle" onClick={() => setExtraOpen((v) => !v)}>
                  <span>Content &amp; Motion</span>
                  {extraOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
                </button>

                {extraOpen && (
                  <>
                    <textarea
                      rows={2}
                      value={selectedClip.text ?? selectedClip.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        onUpdateClip(selectedClip.id, (c) => ({ ...c, text: val, name: val.split('\n')[0] || 'Text' }));
                      }}
                      style={{
                        width: '100%',
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 0,
                        padding: '6px 8px',
                        fontSize: 11,
                        resize: 'vertical',
                        outline: 'none',
                      }}
                    />

                    <div className="prop-row">
                      <span className="prop-label">Alignment</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {(
                          [
                            ['left', <AlignLeft key="l" size={13} />],
                            ['center', <AlignCenter key="c" size={13} />],
                            ['right', <AlignRight key="r" size={13} />],
                          ] as const
                        ).map(([al, icon]) => (
                          <button key={al} className={`tool-btn ${st.align === al ? 'active' : ''}`} onClick={() => patchStyle({ align: al })}>
                            {icon}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">
                        <KeyframeDiamondBtn
                          active={hasKeyframeNear(selectedClip, 'scale', localTime)}
                          hasAny={Boolean(selectedClip.keyframes?.scale?.length)}
                          label="Scale"
                          onClick={() => onToggleKeyframe(selectedClip.id, 'scale', currentTime, evalTr.scale)}
                        />
                        Scale
                      </span>
                      <div className="prop-control">
                        <input
                          type="range"
                          className="studio-range"
                          min={20}
                          max={200}
                          value={Math.round(evalTr.scale)}
                          onChange={(e) => patchAnimatedProp('scale', Number(e.target.value))}
                        />
                        <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(evalTr.scale)}%</span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">
                        <KeyframeDiamondBtn
                          active={hasKeyframeNear(selectedClip, 'rotation', localTime)}
                          hasAny={Boolean(selectedClip.keyframes?.rotation?.length)}
                          label="Rotation"
                          onClick={() => onToggleKeyframe(selectedClip.id, 'rotation', currentTime, evalTr.rotation)}
                        />
                        Rotation
                      </span>
                      <div className="prop-control">
                        <input
                          type="range"
                          className="studio-range"
                          min={-180}
                          max={180}
                          value={Math.round(evalTr.rotation)}
                          onChange={(e) => patchAnimatedProp('rotation', Number(e.target.value))}
                        />
                        <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(evalTr.rotation)}°</span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                      <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'pop-in')}>
                        <Diamond size={9} /> Spring Pop
                      </button>
                      <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'fade-io')}>
                        Fade In/Out
                      </button>
                      <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'clear')}>
                        Reset Keys
                      </button>
                    </div>
                  </>
                )}
              </div>
            </>
          );
        })()}

        {/* TEXT CLIP — EFFECTS TAB */}
        {selectedClip?.type === 'text' && activeTab === 'effects' && (() => {
          const st = { ...DEFAULT_TEXT_STYLE, ...selectedClip.textStyle };
          const patchStyle = (patch: Partial<typeof st>) => {
            onUpdateClip(selectedClip.id, (c) => ({ ...c, textStyle: { ...DEFAULT_TEXT_STYLE, ...c.textStyle, ...patch } }));
          };
          return (
            <div className="inspector-section">
              <div className="inspector-section-toggle">Caption Styling</div>
              <div className="prop-row">
                <span className="prop-label">BG Opacity</span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={0} max={100} value={st.backgroundOpacity} onChange={(e) => patchStyle({ backgroundOpacity: Number(e.target.value) })} />
                  <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{st.backgroundOpacity}%</span>
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">Line Height</span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={0.9} max={2.0} step={0.05} value={st.lineHeight} onChange={(e) => patchStyle({ lineHeight: Number(e.target.value) })} />
                  <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{st.lineHeight.toFixed(2)}</span>
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">Tracking</span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={-2} max={10} step={0.5} value={st.letterSpacing} onChange={(e) => patchStyle({ letterSpacing: Number(e.target.value) })} />
                  <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{st.letterSpacing}</span>
                </div>
              </div>
            </div>
          );
        })()}

        {/* EFFECT / COLOR GRADE CLIP INSPECTOR (3-Mode Scopes + 3-Way Wheels + GPU RGB Tone Curves!) */}
        {selectedClip?.type === 'effect' && selectedClip.effect && activeTab !== 'info' && (() => {
          const fx = selectedClip.effect;
          const evalIntensity = evaluateClipEffectIntensity(selectedClip, currentTime);

          const patchFx = (patch: Partial<typeof fx>, record = true) => {
            onUpdateClip(selectedClip.id, (c) => ({ ...c, effect: { ...c.effect!, ...patch } }), record);
          };

          const sliders: { key: keyof typeof fx; label: string; min: number; max: number; unit?: string }[] = [
            { key: 'exposure', label: 'Exposure', min: -100, max: 100 },
            { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
            { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
            { key: 'highlights', label: 'Highlights', min: -100, max: 100 },
            { key: 'shadows', label: 'Shadows', min: -100, max: 100 },
            { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
            { key: 'vibrance', label: 'Vibrance', min: -100, max: 100 },
            { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
            { key: 'tint', label: 'Tint', min: -100, max: 100 },
            { key: 'sharpen', label: 'Sharpen', min: 0, max: 100, unit: '%' },
            { key: 'chromatic', label: 'Chromatic', min: 0, max: 100, unit: '%' },
            { key: 'vignette', label: 'Vignette', min: 0, max: 100, unit: '%' },
            { key: 'grain', label: 'Film Grain', min: 0, max: 100, unit: '%' },
            { key: 'blur', label: 'Blur', min: 0, max: 16, unit: 'px' },
          ];

          return (
            <div className="inspector-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="inspector-section-toggle">WebGPU Color Grade</span>
                <button
                  className="icon-btn"
                  title="Reset to Preset Defaults"
                  onClick={() => onUpdateClip(selectedClip.id, (c) => ({ ...c, effect: createEffectFromPreset(fx.preset) }))}
                >
                  <RotateCcw size={13} />
                </button>
              </div>

              {/* 3-Mode Live Video Scopes (Histogram / RGB Parade / Vectorscope) */}
              <LiveHistogramScope sequence={sequence} currentTime={currentTime} mediaMap={mediaMap} />

              <div className="prop-row">
                <span className="prop-label">Preset</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Effect preset"
                    value={fx.preset}
                    options={Object.values(EFFECT_PRESETS).map((p) => ({ value: p.preset, label: p.label }))}
                    onChange={(val) => {
                      const nextPreset = val as EffectPresetId;
                      const created = createEffectFromPreset(nextPreset);
                      onUpdateClip(selectedClip.id, (c) => ({ ...c, name: created.label, effect: created }));
                    }}
                  />
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">
                  <KeyframeDiamondBtn
                    active={hasKeyframeNear(selectedClip, 'effectIntensity', localTime)}
                    hasAny={Boolean(selectedClip.keyframes?.effectIntensity?.length)}
                    label="Intensity"
                    onClick={() => onToggleKeyframe(selectedClip.id, 'effectIntensity', currentTime, evalIntensity)}
                  />
                  Intensity
                </span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={100}
                    value={Math.round(evalIntensity)}
                    title="Double-click to reset to 100%"
                    onDoubleClick={() => patchFx({ intensity: 100 })}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateClip(
                        selectedClip.id,
                        (c) => {
                          let updated: TimelineClip = { ...c, effect: { ...c.effect!, intensity: val } };
                          if (c.keyframes?.effectIntensity?.length) {
                            updated = upsertOrRemoveKeyframe(updated, 'effectIntensity', localTime, val, 'upsert');
                          }
                          return updated;
                        },
                        false
                      );
                    }}
                  />
                  <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(evalIntensity)}%</span>
                </div>
              </div>

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '2px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setLutOpen((v) => !v)}>
                <span>3D LUT (.cube)</span>
                {lutOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {lutOpen && (() => {
                const activeLut = fx.lut3d;
                const isCustomLut = Boolean(activeLut && !BUILTIN_3D_LUTS.some((b) => b.id === activeLut.id));
                const lutOptions = [
                  { value: 'none', label: 'None (Bypass)' },
                  ...BUILTIN_3D_LUTS.map((b) => ({ value: b.id, label: b.title })),
                  ...(isCustomLut && activeLut ? [{ value: activeLut.id, label: `${activeLut.name} (.cube)` }] : []),
                ];

                const handleImportCube = async (file: File) => {
                  try {
                    setLutError(null);
                    const text = await file.text();
                    const parsed = parseCubeLut(text, file.name.replace(/\.cube$/i, ''));
                    patchFx({
                      lut3d: {
                        id: parsed.id,
                        name: parsed.title,
                        strength: activeLut?.strength ?? 85,
                        // Persist small LUTs cleanly in project JSON; large >250KB files stay hot in runtime registry
                        customCube: text.length <= 260_000 ? text : undefined,
                      },
                    });
                  } catch (err) {
                    setLutError(err instanceof Error ? err.message : 'Invalid .cube file');
                  }
                };

                const handleExportCube = () => {
                  const cubeText = exportGradeAsCubeLut(selectedClip, currentTime, 33);
                  const blob = new Blob([cubeText], { type: 'text/plain;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  const safeName = (selectedClip.name || fx.label || 'concat-grade')
                    .toLowerCase()
                    .replace(/[^a-z0-9-_]+/g, '-');
                  a.download = `${safeName}-33.cube`;
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1500);
                };

                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '2px 0 4px' }}>
                    <div className="prop-row">
                      <span className="prop-label">3D Cube</span>
                      <div className="prop-control">
                        <StudioSelect
                          ariaLabel="3D LUT Selection"
                          value={activeLut?.id || 'none'}
                          options={lutOptions}
                          onChange={(val) => {
                            setLutError(null);
                            if (val === 'none') {
                              patchFx({ lut3d: undefined });
                              return;
                            }
                            const found = BUILTIN_3D_LUTS.find((b) => b.id === val);
                            patchFx({
                              lut3d: {
                                id: val,
                                name: found?.title || activeLut?.name || val,
                                strength: activeLut?.strength ?? 85,
                                customCube: found ? undefined : activeLut?.customCube,
                              },
                            });
                          }}
                        />
                      </div>
                    </div>

                    {activeLut && activeLut.id !== 'none' && (
                      <div className="prop-row">
                        <span className="prop-label">LUT Mix</span>
                        <div className="prop-control">
                          <input
                            type="range"
                            className="studio-range"
                            min={0}
                            max={100}
                            value={Math.round(activeLut.strength ?? 85)}
                            title="Double-click to reset to 100%"
                            onDoubleClick={() => patchFx({ lut3d: { ...activeLut, strength: 100 } })}
                            onChange={(e) =>
                              patchFx({ lut3d: { ...activeLut, strength: Number(e.target.value) } }, false)
                            }
                          />
                          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                            {Math.round(activeLut.strength ?? 85)}%
                          </span>
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label
                        className="anim-preset-chip"
                        style={{ justifyContent: 'center', cursor: 'pointer', padding: '5px 8px' }}
                        title="Import any Adobe/Iridas 3D or 1D .cube LUT file"
                      >
                        <Upload size={11} />
                        <span>Import .cube</span>
                        <input
                          type="file"
                          accept=".cube,text/plain"
                          style={{ display: 'none' }}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleImportCube(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="anim-preset-chip"
                        style={{ justifyContent: 'center', padding: '5px 8px' }}
                        title="Bake current color grade into a 33×33×33 .cube LUT for DaVinci Resolve, Premiere & Photoshop"
                        onClick={handleExportCube}
                      >
                        <Download size={11} />
                        <span>Export .cube</span>
                      </button>
                    </div>
                    {lutError && (
                      <div style={{ fontSize: 10.5, color: 'var(--fcp-red)', lineHeight: 1.3 }}>{lutError}</div>
                    )}
                  </div>
                );
              })()}

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '2px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setWheelsOpen((v) => !v)}>
                <span>3-Way Color Wheels</span>
                {wheelsOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {wheelsOpen && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, padding: '2px 0 4px' }}>
                  <ColorWheelControl label="Lift" value={fx.lift || [0, 0, 0]} onChange={(rgb) => patchFx({ lift: rgb }, false)} />
                  <ColorWheelControl label="Gamma" value={fx.gamma || [0, 0, 0]} onChange={(rgb) => patchFx({ gamma: rgb }, false)} />
                  <ColorWheelControl label="Gain" value={fx.gain || [0, 0, 0]} onChange={(rgb) => patchFx({ gain: rgb }, false)} />
                </div>
              )}

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '2px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setCurvesOpen((v) => !v)}>
                <span>RGB Tone Curves</span>
                {curvesOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {curvesOpen && (
                <ToneCurveEditor curves={fx.curves} onChange={(nextCurves) => patchFx({ curves: nextCurves }, false)} />
              )}

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '2px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setHslOpen((v) => !v)}>
                <span>HSL Secondary (8-Band)</span>
                {hslOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {hslOpen && (
                <HslSecondaryMixer
                  hsl={fx.hsl}
                  soloBand={fx.hslSoloBand}
                  onChange={(nextHsl, rec) => patchFx({ hsl: nextHsl }, Boolean(rec))}
                  onChangeSoloBand={(bandIdx) => patchFx({ hslSoloBand: bandIdx }, false)}
                />
              )}

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '2px 0' }} />

              {sliders.map((s) => {
                const val = Number(fx[s.key] ?? 0);
                return (
                  <div className="prop-row" key={s.key}>
                    <span className="prop-label">{s.label}</span>
                    <div className="prop-control">
                      <input
                        type="range"
                        className="studio-range"
                        min={s.min}
                        max={s.max}
                        step={s.key === 'blur' ? 0.5 : 1}
                        value={val}
                        title={`Double-click to reset ${s.label} to 0`}
                        onDoubleClick={() => patchFx({ [s.key]: 0 })}
                        onChange={(e) => patchFx({ [s.key]: Number(e.target.value) }, false)}
                      />
                      <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                        {val}
                        {s.unit || ''}
                      </span>
                    </div>
                  </div>
                );
              })}

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '2px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setOpticalOpen((v) => !v)}>
                <span>Optical &amp; Stylized FX</span>
                {opticalOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {opticalOpen && (
                <>
                  {(
                    [
                      { key: 'glow', label: 'Bloom Glow', min: 0, max: 100, unit: '%' },
                      { key: 'vhs', label: 'VHS Tape', min: 0, max: 100, unit: '%' },
                      { key: 'glitch', label: 'Glitch Tear', min: 0, max: 100, unit: '%' },
                      { key: 'fisheye', label: 'Lens Warp', min: -100, max: 100, unit: '' },
                      { key: 'pixelate', label: 'Pixelate', min: 0, max: 100, unit: '%' },
                      { key: 'posterize', label: 'Posterize', min: 0, max: 100, unit: '%' },
                      { key: 'halftone', label: 'Halftone', min: 0, max: 100, unit: '%' },
                      { key: 'letterbox', label: 'Scope 2.39:1', min: 0, max: 100, unit: '%' },
                    ] as const
                  ).map((s) => {
                    const val = Number(fx[s.key] ?? 0);
                    return (
                      <div className="prop-row" key={s.key}>
                        <span className="prop-label">{s.label}</span>
                        <div className="prop-control">
                          <input
                            type="range"
                            className="studio-range"
                            min={s.min}
                            max={s.max}
                            value={val}
                            title={`Double-click to reset ${s.label} to 0`}
                            onDoubleClick={() => patchFx({ [s.key]: 0 })}
                            onChange={(e) => patchFx({ [s.key]: Number(e.target.value) }, false)}
                          />
                          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                            {val}
                            {s.unit}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          );
        })()}

        {/* VIDEO CLIP — PRIMARY TAB (Transform, Motion Presets, Crop, Chroma Key, Transitions) */}
        {selectedClip?.type === 'video' && activeTab === 'primary' && (() => {
          const evalTr = evaluateClipTransform(selectedClip, currentTime);
          const crop = evalTr.crop || { top: 0, right: 0, bottom: 0, left: 0, radius: 0 };
          const ck = selectedClip.chromaKey || {
            enabled: false,
            color: '#00d26a',
            similarity: 34,
            smoothness: 14,
            spill: 45,
          };
          const mask: MaskProps = selectedClip.mask || {
            mode: 'none',
            cx: 0.5,
            cy: 0.5,
            rx: 0.34,
            ry: 0.36,
            rotation: 0,
            feather: 14,
            invert: false,
          };
          const patchMask = (patch: Partial<MaskProps>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, mask: { ...mask, ...patch } }),
              record
            );
          };

          const patchAnimated = (prop: 'scale' | 'rotation' | 'opacity', val: number) => {
            onUpdateClip(
              selectedClip.id,
              (c) => {
                const base = c.transform || evalTr;
                let updated: TimelineClip = { ...c, transform: { ...base, [prop]: val } };
                if (c.keyframes?.[prop]?.length) {
                  updated = upsertOrRemoveKeyframe(updated, prop, localTime, val, 'upsert');
                }
                return updated;
              },
              false
            );
          };

          const patchTr = (patch: Partial<typeof evalTr>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, transform: { ...(c.transform || evalTr), ...patch } }),
              record
            );
          };

          const patchCk = (patch: Partial<typeof ck>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, chromaKey: { ...ck, ...patch } }),
              record
            );
          };

          const ai: AiCutoutProps = selectedClip.aiCutout || {
            enabled: false,
            mode: 'transparent',
            threshold: 50,
            feather: 22,
            blurStrength: 58,
            bgColor: '#0a0a0a',
            invert: false,
          };
          const patchAi = (patch: Partial<AiCutoutProps>, record = true) => {
            const next = { ...ai, ...patch };
            if (next.enabled) {
              void aiSegmentationEngine.ensureInitialized();
            }
            onUpdateClip(selectedClip.id, (c) => ({ ...c, aiCutout: next }), record);
          };

          const PEN_PRESETS: { label: string; points: MaskPoint[] }[] = [
            {
              label: 'Diamond',
              points: [
                { x: 0.5, y: 0.14 },
                { x: 0.82, y: 0.5 },
                { x: 0.5, y: 0.86 },
                { x: 0.18, y: 0.5 },
              ],
            },
            {
              label: 'Hexagon',
              points: [
                { x: 0.34, y: 0.16 },
                { x: 0.66, y: 0.16 },
                { x: 0.84, y: 0.5 },
                { x: 0.66, y: 0.84 },
                { x: 0.34, y: 0.84 },
                { x: 0.16, y: 0.5 },
              ],
            },
            {
              label: 'Diagonal',
              points: [
                { x: 0.0, y: 0.0 },
                { x: 0.68, y: 0.0 },
                { x: 0.36, y: 1.0 },
                { x: 0.0, y: 1.0 },
              ],
            },
            {
              label: 'Triangle',
              points: [
                { x: 0.5, y: 0.12 },
                { x: 0.84, y: 0.86 },
                { x: 0.16, y: 0.86 },
              ],
            },
          ];

          return (
            <div className="inspector-section">
              <div className="inspector-section-toggle">Transform &amp; Keyframes</div>

              <div className="prop-row">
                <span className="prop-label">
                  <KeyframeDiamondBtn
                    active={hasKeyframeNear(selectedClip, 'scale', localTime)}
                    hasAny={Boolean(selectedClip.keyframes?.scale?.length)}
                    label="Scale"
                    onClick={() => onToggleKeyframe(selectedClip.id, 'scale', currentTime, evalTr.scale)}
                  />
                  Scale
                </span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={10} max={250} value={Math.round(evalTr.scale)} title="Double-click to reset Scale to 100%" onDoubleClick={() => patchAnimated('scale', 100)} onChange={(e) => patchAnimated('scale', Number(e.target.value))} />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>{Math.round(evalTr.scale)}%</span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">
                  <KeyframeDiamondBtn
                    active={hasKeyframeNear(selectedClip, 'rotation', localTime)}
                    hasAny={Boolean(selectedClip.keyframes?.rotation?.length)}
                    label="Rotation"
                    onClick={() => onToggleKeyframe(selectedClip.id, 'rotation', currentTime, evalTr.rotation)}
                  />
                  Rotation
                </span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={-180} max={180} value={Math.round(evalTr.rotation)} title="Double-click to reset Rotation to 0°" onDoubleClick={() => patchAnimated('rotation', 0)} onChange={(e) => patchAnimated('rotation', Number(e.target.value))} />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>{Math.round(evalTr.rotation)}°</span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">
                  <KeyframeDiamondBtn
                    active={hasKeyframeNear(selectedClip, 'opacity', localTime)}
                    hasAny={Boolean(selectedClip.keyframes?.opacity?.length)}
                    label="Opacity"
                    onClick={() => onToggleKeyframe(selectedClip.id, 'opacity', currentTime, evalTr.opacity)}
                  />
                  Opacity
                </span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={0} max={100} value={Math.round(evalTr.opacity)} title="Double-click to reset Opacity to 100%" onDoubleClick={() => patchAnimated('opacity', 100)} onChange={(e) => patchAnimated('opacity', Number(e.target.value))} />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>{Math.round(evalTr.opacity)}%</span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Flip</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button className={`tool-btn ${evalTr.flipH ? 'active' : ''}`} title="Flip Horizontal" onClick={() => patchTr({ flipH: !evalTr.flipH })}>
                    <FlipHorizontal2 size={14} />
                  </button>
                  <button className={`tool-btn ${evalTr.flipV ? 'active' : ''}`} title="Flip Vertical" onClick={() => patchTr({ flipV: !evalTr.flipV })}>
                    <FlipVertical2 size={14} />
                  </button>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Blend Mode</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="GPU Blend Mode"
                    value={evalTr.blendMode || 'normal'}
                    options={[
                      { value: 'normal', label: 'Normal' },
                      { value: 'screen', label: 'Screen (Lighten)' },
                      { value: 'multiply', label: 'Multiply (Darken)' },
                      { value: 'add', label: 'Linear Dodge (Add)' },
                      { value: 'overlay', label: 'Overlay Contrast' },
                    ]}
                    onChange={(val) => patchTr({ blendMode: val as BlendMode })}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="prop-label" style={{ minWidth: 0 }}>Clip Aspect Ratio</span>
                  <span style={{ fontSize: 9.5, color: 'var(--ink-muted)' }}>Selected clip only</span>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    gap: 4,
                  }}
                >
                  {CLIP_ASPECT_RATIO_OPTIONS.map((opt) => {
                    const active = (evalTr.aspectRatio || 'original') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`anim-preset-chip ${active ? 'active' : ''}`}
                        data-clip-aspect={opt.id}
                        style={{
                          justifyContent: 'center',
                          padding: '4px 4px',
                          background: active ? 'var(--fcp-blue)' : undefined,
                          borderColor: active ? 'var(--fcp-blue)' : undefined,
                          color: active ? '#ffffff' : undefined,
                          fontWeight: active ? 600 : 500,
                        }}
                        title={`Frame only this clip as ${opt.label} without changing timeline canvas`}
                        onClick={() => patchTr({ aspectRatio: opt.id as ClipAspectRatio })}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Fit Mode</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Video fit mode"
                    value={evalTr.fitMode || 'cover'}
                    options={[
                      { value: 'cover', label: 'Fill / Cover' },
                      { value: 'contain', label: 'Fit / Letterbox' },
                    ]}
                    onChange={(val) => patchTr({ fitMode: val as 'cover' | 'contain' })}
                  />
                </div>
              </div>

              {selectedClip.mediaId && (() => {
                const m = mediaMap.get(selectedClip.mediaId);
                if (!m?.width || !m?.height) return null;
                return (
                  <div className="prop-row">
                    <span className="prop-label">Source</span>
                    <button
                      type="button"
                      className="compact-select-btn"
                      title="Match sequence resolution to this video clip"
                      onClick={() => onSetSequenceFormat(m.width!, m.height!)}
                    >
                      Match {m.width}×{m.height}
                    </button>
                  </div>
                );
              })()}

              {/* 1-Click Keyframe Motion Presets */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'ken-burns')}>
                  <Diamond size={9} /> Ken Burns In
                </button>
                <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'zoom-out')}>
                  Zoom Out
                </button>
                <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'fade-io')}>
                  Fade In/Out
                </button>
                <button type="button" className="anim-preset-chip" onClick={() => applyMotionPreset(selectedClip, 'clear')}>
                  Clear Keys
                </button>
              </div>

              {/* GPU Crop & Corner Radius */}
              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setCropOpen((v) => !v)}>
                <span>GPU Crop &amp; Corners</span>
                {cropOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {cropOpen && (
                <>
                  {(
                    [
                      ['left', 'Left'],
                      ['right', 'Right'],
                      ['top', 'Top'],
                      ['bottom', 'Bottom'],
                      ['radius', 'Corner Radius'],
                    ] as const
                  ).map(([key, label]) => (
                    <div className="prop-row" key={key}>
                      <span className="prop-label">{label}</span>
                      <div className="prop-control">
                        <input
                          type="range"
                          className="studio-range"
                          min={0}
                          max={key === 'radius' ? 50 : 45}
                          value={crop[key]}
                          onChange={(e) => patchTr({ crop: { ...crop, [key]: Number(e.target.value) } }, false)}
                        />
                        <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{crop[key]}%</span>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {/* On-Device AI Auto Cutout / Background Removal (Magic Mask) */}
              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setAiCutoutOpen((v) => !v)}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                  <span>AI Auto Cutout</span>
                  {ai.enabled && (
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 600,
                        borderRadius: 4,
                        padding: '1px 5px',
                        border: '1px solid var(--border-card)',
                        background:
                          aiStatus.status === 'error'
                            ? 'var(--fcp-red-dim)'
                            : aiStatus.status === 'ready'
                            ? 'rgba(48, 209, 88, 0.16)'
                            : 'var(--bg-secondary)',
                        color:
                          aiStatus.status === 'error'
                            ? 'var(--fcp-red)'
                            : aiStatus.status === 'ready'
                            ? 'var(--fcp-green)'
                            : 'var(--ink-secondary)',
                      }}
                    >
                      {aiStatus.status === 'loading'
                        ? 'LOADING AI…'
                        : aiStatus.status === 'ready'
                        ? aiStatus.delegate
                        : aiStatus.status === 'error'
                        ? 'ERROR'
                        : 'LOCAL AI'}
                    </span>
                  )}
                </span>
                {aiCutoutOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {aiCutoutOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '2px 0 4px' }}>
                  <div className="prop-row">
                    <span className="prop-label">Remove Background</span>
                    <ToggleSwitch
                      checked={ai.enabled}
                      onChange={(v) => patchAi({ enabled: v })}
                      ariaLabel="Enable AI Background Removal"
                    />
                  </div>

                  {ai.enabled && (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                        {(
                          [
                            ['transparent', 'Cutout'],
                            ['blur', 'Portrait Blur'],
                            ['color', 'Color BG'],
                          ] as [AiCutoutMode, string][]
                        ).map(([modeId, modeLabel]) => {
                          const active = ai.mode === modeId;
                          return (
                            <button
                              key={modeId}
                              type="button"
                              className={`anim-preset-chip ${active ? 'active' : ''}`}
                              style={{
                                justifyContent: 'center',
                                padding: '4px 4px',
                              }}
                              onClick={() => patchAi({ mode: modeId })}
                            >
                              {modeLabel}
                            </button>
                          );
                        })}
                      </div>

                      {ai.mode === 'blur' && (
                        <div className="prop-row">
                          <span className="prop-label">Bokeh Blur</span>
                          <div className="prop-control">
                            <input
                              type="range"
                              className="studio-range"
                              min={10}
                              max={100}
                              value={Math.round(ai.blurStrength)}
                              onDoubleClick={() => patchAi({ blurStrength: 58 })}
                              onChange={(e) => patchAi({ blurStrength: Number(e.target.value) }, false)}
                            />
                            <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                              {Math.round(ai.blurStrength)}%
                            </span>
                          </div>
                        </div>
                      )}

                      {ai.mode === 'color' && (
                        <div className="prop-row">
                          <span className="prop-label">Backdrop</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            {['#121214', '#f5f5f7', '#30d158', '#0a84ff', '#ff453a'].map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                title={hex}
                                onClick={() => patchAi({ bgColor: hex })}
                                style={{
                                  width: 16,
                                  height: 16,
                                  borderRadius: 4,
                                  background: hex,
                                  border:
                                    ai.bgColor.toLowerCase() === hex
                                      ? '2px solid var(--fcp-blue-bright)'
                                      : '1px solid var(--border-card)',
                                  cursor: 'pointer',
                                }}
                              />
                            ))}
                            <label
                              className="color-swatch-label"
                              style={{ backgroundColor: ai.bgColor, width: 20, height: 20 }}
                              title="Pick custom backdrop color"
                            >
                              <input
                                type="color"
                                className="color-swatch-input"
                                value={ai.bgColor}
                                onChange={(e) => patchAi({ bgColor: e.target.value }, false)}
                              />
                            </label>
                          </div>
                        </div>
                      )}

                      <div className="prop-row">
                        <span className="prop-label">Edge Choke</span>
                        <div className="prop-control">
                          <input
                            type="range"
                            className="studio-range"
                            min={15}
                            max={85}
                            value={Math.round(ai.threshold)}
                            onDoubleClick={() => patchAi({ threshold: 50 })}
                            onChange={(e) => patchAi({ threshold: Number(e.target.value) }, false)}
                          />
                          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                            {Math.round(ai.threshold)}%
                          </span>
                        </div>
                      </div>

                      <div className="prop-row">
                        <span className="prop-label">Edge Feather</span>
                        <div className="prop-control">
                          <input
                            type="range"
                            className="studio-range"
                            min={0}
                            max={100}
                            value={Math.round(ai.feather)}
                            onDoubleClick={() => patchAi({ feather: 22 })}
                            onChange={(e) => patchAi({ feather: Number(e.target.value) }, false)}
                          />
                          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                            {Math.round(ai.feather)}%
                          </span>
                        </div>
                      </div>

                      <div className="prop-row">
                        <span className="prop-label">Invert Matte</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <ToggleSwitch
                            checked={ai.invert}
                            onChange={(v) => patchAi({ invert: v })}
                            ariaLabel="Invert AI Cutout"
                          />
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 20, height: 20 }}
                            title="Reset AI Cutout settings"
                            onClick={() =>
                              patchAi({
                                mode: 'transparent',
                                threshold: 50,
                                feather: 22,
                                blurStrength: 58,
                                bgColor: '#0a0a0a',
                                invert: false,
                              })
                            }
                          >
                            <RotateCcw size={10.5} />
                          </button>
                        </div>
                      </div>

                      {aiStatus.status === 'error' && aiStatus.error && (
                        <div style={{ fontSize: 10.5, color: 'var(--fcp-red)', lineHeight: 1.35 }}>
                          {aiStatus.error}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* GPU Shape Mask / Power Window + Freehand Pen Mask (DaVinci / Premiere / Photoshop) */}
              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setMaskOpen((v) => !v)}>
                <span>GPU Shape &amp; Pen Mask</span>
                {maskOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {maskOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '2px 0 4px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 3 }}>
                    {(
                      [
                        ['none', 'Off'],
                        ['ellipse', 'Ellipse'],
                        ['rectangle', 'Rect'],
                        ['linear', 'Linear'],
                        ['polygon', 'Pen'],
                      ] as [MaskMode, string][]
                    ).map(([mId, mLabel]) => {
                      const active = mask.mode === mId;
                      return (
                        <button
                          key={mId}
                          type="button"
                          className={`anim-preset-chip ${active ? 'active' : ''}`}
                          style={{
                            justifyContent: 'center',
                            padding: '4px 2px',
                          }}
                          onClick={() => {
                            if (mId === 'polygon' && (!mask.points || mask.points.length < 3)) {
                              patchMask({ mode: 'polygon', points: PEN_PRESETS[0].points });
                            } else {
                              patchMask({ mode: mId });
                            }
                          }}
                        >
                          {mLabel}
                        </button>
                      );
                    })}
                  </div>

                  {mask.mode === 'polygon' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 3 }}>
                        {PEN_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className="anim-preset-chip"
                            style={{ justifyContent: 'center', padding: '3px 2px', fontSize: 10 }}
                            onClick={() => patchMask({ mode: 'polygon', points: preset.points })}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.35 }}>
                        {(mask.points?.length ?? 0)} vertices — Click preview to add point, drag handles to reshape, double-click vertex to remove.
                      </div>
                    </div>
                  )}

                  {mask.mode !== 'none' && (
                    <>
                      <div className="prop-row">
                        <span className="prop-label">Feather</span>
                        <div className="prop-control">
                          <input
                            type="range"
                            className="studio-range"
                            min={0}
                            max={100}
                            value={Math.round(mask.feather)}
                            title="Double-click to reset Feather"
                            onDoubleClick={() => patchMask({ feather: 14 })}
                            onChange={(e) => patchMask({ feather: Number(e.target.value) }, false)}
                          />
                          <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(mask.feather)}%</span>
                        </div>
                      </div>

                      {mask.mode !== 'linear' && mask.mode !== 'polygon' && (
                        <>
                          <div className="prop-row">
                            <span className="prop-label">Width</span>
                            <div className="prop-control">
                              <input
                                type="range"
                                className="studio-range"
                                min={6}
                                max={95}
                                value={Math.round(mask.rx * 100)}
                                onDoubleClick={() => patchMask({ rx: 0.34 })}
                                onChange={(e) => patchMask({ rx: Number(e.target.value) / 100 }, false)}
                              />
                              <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(mask.rx * 100)}%</span>
                            </div>
                          </div>
                          <div className="prop-row">
                            <span className="prop-label">Height</span>
                            <div className="prop-control">
                              <input
                                type="range"
                                className="studio-range"
                                min={6}
                                max={95}
                                value={Math.round(mask.ry * 100)}
                                onDoubleClick={() => patchMask({ ry: 0.36 })}
                                onChange={(e) => patchMask({ ry: Number(e.target.value) / 100 }, false)}
                              />
                              <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(mask.ry * 100)}%</span>
                            </div>
                          </div>
                        </>
                      )}

                      {mask.mode !== 'polygon' && (
                        <>
                          <div className="prop-row">
                            <span className="prop-label">Rotation</span>
                            <div className="prop-control">
                              <input
                                type="range"
                                className="studio-range"
                                min={-180}
                                max={180}
                                value={Math.round(mask.rotation)}
                                onDoubleClick={() => patchMask({ rotation: 0 })}
                                onChange={(e) => patchMask({ rotation: Number(e.target.value) }, false)}
                              />
                              <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>{Math.round(mask.rotation)}°</span>
                            </div>
                          </div>

                          <div className="prop-row">
                            <span className="prop-label">Center X / Y</span>
                            <div style={{ display: 'flex', gap: 6, flex: 1, alignItems: 'center' }}>
                              <input
                                type="range"
                                className="studio-range"
                                min={5}
                                max={95}
                                value={Math.round(mask.cx * 100)}
                                title="Mask Center X"
                                onDoubleClick={() => patchMask({ cx: 0.5 })}
                                onChange={(e) => patchMask({ cx: Number(e.target.value) / 100 }, false)}
                              />
                              <input
                                type="range"
                                className="studio-range"
                                min={5}
                                max={95}
                                value={Math.round(mask.cy * 100)}
                                title="Mask Center Y"
                                onDoubleClick={() => patchMask({ cy: 0.5 })}
                                onChange={(e) => patchMask({ cy: Number(e.target.value) / 100 }, false)}
                              />
                            </div>
                          </div>
                        </>
                      )}

                      <div className="prop-row">
                        <span className="prop-label">Invert Mask</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <ToggleSwitch checked={mask.invert} onChange={(v) => patchMask({ invert: v })} ariaLabel="Invert GPU Mask" />
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 20, height: 20 }}
                            title="Reset mask shape"
                            onClick={() =>
                              patchMask({
                                cx: 0.5,
                                cy: 0.5,
                                rx: 0.34,
                                ry: 0.36,
                                rotation: 0,
                                feather: 14,
                                invert: false,
                                ...(mask.mode === 'polygon' ? { points: PEN_PRESETS[0].points } : {}),
                              })
                            }
                          >
                            <RotateCcw size={10.5} />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* GPU Chroma Key (Green/Blue Screen) */}
              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <button className="inspector-section-toggle" onClick={() => setChromaOpen((v) => !v)}>
                <span>GPU Chroma Key</span>
                {chromaOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
              </button>
              {chromaOpen && (
                <>
                  <div className="prop-row">
                    <span className="prop-label">Enable Keying</span>
                    <ToggleSwitch checked={ck.enabled} onChange={(v) => patchCk({ enabled: v })} ariaLabel="Enable Chroma Key" />
                  </div>
                  <div className="prop-row">
                    <span className="prop-label">Key Color</span>
                    <label className="color-swatch-label" style={{ backgroundColor: ck.color }} title="Pick chroma key color">
                      <input type="color" className="color-swatch-input" value={ck.color} onChange={(e) => patchCk({ color: e.target.value }, false)} />
                    </label>
                  </div>
                  <div className="prop-row">
                    <span className="prop-label">Similarity</span>
                    <div className="prop-control">
                      <input type="range" className="studio-range" min={5} max={85} value={ck.similarity} onChange={(e) => patchCk({ similarity: Number(e.target.value) }, false)} />
                      <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{ck.similarity}%</span>
                    </div>
                  </div>
                  <div className="prop-row">
                    <span className="prop-label">Smoothness</span>
                    <div className="prop-control">
                      <input type="range" className="studio-range" min={2} max={50} value={ck.smoothness} onChange={(e) => patchCk({ smoothness: Number(e.target.value) }, false)} />
                      <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{ck.smoothness}%</span>
                    </div>
                  </div>
                  <div className="prop-row">
                    <span className="prop-label">Despill</span>
                    <div className="prop-control">
                      <input type="range" className="studio-range" min={0} max={100} value={ck.spill} onChange={(e) => patchCk({ spill: Number(e.target.value) }, false)} />
                      <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>{ck.spill}%</span>
                    </div>
                  </div>
                </>
              )}

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <div className="inspector-section-toggle">GPU Transitions</div>

              <div className="prop-row">
                <span className="prop-label">Intro</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Intro transition"
                    value={selectedClip.transitionIn?.type || 'none'}
                    options={[{ value: 'none', label: 'None' }, ...TRANSITION_PRESETS.map((t) => ({ value: t.id, label: t.name }))]}
                    onChange={(val) => {
                      const next = val as TransitionType;
                      onUpdateClip(selectedClip.id, (c) => ({ ...c, transitionIn: next === 'none' ? undefined : { type: next, duration: 0.6 } }));
                    }}
                  />
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Outro</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Outro transition"
                    value={selectedClip.transitionOut?.type || 'none'}
                    options={[{ value: 'none', label: 'None' }, ...TRANSITION_PRESETS.map((t) => ({ value: t.id, label: t.name }))]}
                    onChange={(val) => {
                      const next = val as TransitionType;
                      onUpdateClip(selectedClip.id, (c) => ({ ...c, transitionOut: next === 'none' ? undefined : { type: next, duration: 0.6 } }));
                    }}
                  />
                </div>
              </div>
            </div>
          );
        })()}

        {/* VIDEO CLIP — EFFECTS TAB */}
        {selectedClip?.type === 'video' && activeTab === 'effects' && (
          <div className="inspector-section">
            <LiveHistogramScope sequence={sequence} currentTime={currentTime} mediaMap={mediaMap} />
            <div className="inspector-section-toggle">Quick WebGPU Cinema LUTs</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {(['vivid', 'cinematic', 'kodak-2383', 'teal-orange', 'fuji-eterna', 'noir', 'vhs', 'cyberpunk'] as EffectPresetId[]).map(
                (pid) => (
                  <button key={pid} className="preset-card" style={{ padding: '7px 9px' }} onClick={() => onAddEffectPreset(pid)}>
                    <span style={{ fontSize: 11, fontWeight: 500 }}>{EFFECT_PRESETS[pid].label}</span>
                  </button>
                )
              )}
            </div>
          </div>
        )}

        {/* AUDIO INSPECTOR (With Real-Time 3-Band Parametric EQ + Dynamics Compressor!) */}
        {((selectedClip?.type === 'audio' && activeTab !== 'info') ||
          (selectedClip?.type === 'video' && activeTab === 'audio')) && (() => {
          const aud = selectedClip.audio || {
            volume: 100,
            fadeIn: 0,
            fadeOut: 0,
            muted: false,
            speed: 1,
            noiseReduction: false,
          };
          const eq = aud.eq || { low: 0, mid: 0, high: 0, compressor: false };
          const evalVol = evaluateClipVolume(selectedClip, currentTime);

          const patchAud = (patch: Partial<typeof aud>, record = true) => {
            onUpdateClip(selectedClip.id, (c) => ({ ...c, audio: { ...aud, ...patch } }), record);
          };

          return (
            <div className="inspector-section">
              <div className="inspector-section-toggle">Audio Mix</div>

              <div className="prop-row">
                <span className="prop-label">
                  <KeyframeDiamondBtn
                    active={hasKeyframeNear(selectedClip, 'volume', localTime)}
                    hasAny={Boolean(selectedClip.keyframes?.volume?.length)}
                    label="Volume"
                    onClick={() => onToggleKeyframe(selectedClip.id, 'volume', currentTime, evalVol)}
                  />
                  Volume
                </span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={200}
                    value={Math.round(evalVol)}
                    title="Double-click to reset Volume to 100%"
                    onDoubleClick={() => patchAud({ volume: 100 })}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateClip(
                        selectedClip.id,
                        (c) => {
                          let updated: TimelineClip = { ...c, audio: { ...aud, volume: val } };
                          if (c.keyframes?.volume?.length) {
                            updated = upsertOrRemoveKeyframe(updated, 'volume', localTime, val, 'upsert');
                          }
                          return updated;
                        },
                        false
                      );
                    }}
                  />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>{Math.round(evalVol)}%</span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Mute Clip</span>
                <ToggleSwitch checked={aud.muted} onChange={(v) => patchAud({ muted: v })} ariaLabel="Mute clip audio" />
              </div>

              <div className="prop-row">
                <span className="prop-label">Fade In</span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={0} max={3} step={0.1} value={aud.fadeIn} title="Double-click to reset Fade In" onDoubleClick={() => patchAud({ fadeIn: 0 })} onChange={(e) => patchAud({ fadeIn: Number(e.target.value) }, false)} />
                  <span className="unit-suffix" style={{ minWidth: 30, textAlign: 'right' }}>{aud.fadeIn.toFixed(1)}s</span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Fade Out</span>
                <div className="prop-control">
                  <input type="range" className="studio-range" min={0} max={3} step={0.1} value={aud.fadeOut} title="Double-click to reset Fade Out" onDoubleClick={() => patchAud({ fadeOut: 0 })} onChange={(e) => patchAud({ fadeOut: Number(e.target.value) }, false)} />
                  <span className="unit-suffix" style={{ minWidth: 30, textAlign: 'right' }}>{aud.fadeOut.toFixed(1)}s</span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Playback Speed</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Playback speed"
                    value={String(aud.speed)}
                    options={[
                      { value: '0.5', label: '0.5×' },
                      { value: '0.75', label: '0.75×' },
                      { value: '1', label: '1.0× (Normal)' },
                      { value: '1.25', label: '1.25×' },
                      { value: '1.5', label: '1.5×' },
                      { value: '2', label: '2.0×' },
                    ]}
                    onChange={(val) => patchAud({ speed: Number(val) })}
                  />
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Stereo Pan</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={-100}
                    max={100}
                    value={Math.round((aud.pan ?? 0) * 100)}
                    title="Double-click to center Pan"
                    onDoubleClick={() => patchAud({ pan: 0 })}
                    onChange={(e) => patchAud({ pan: Number(e.target.value) / 100 }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>
                    {Math.abs(aud.pan ?? 0) < 0.03
                      ? 'C'
                      : (aud.pan ?? 0) < 0
                      ? `L${Math.round(Math.abs(aud.pan ?? 0) * 100)}`
                      : `R${Math.round(Math.abs(aud.pan ?? 0) * 100)}`}
                  </span>
                </div>
              </div>

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <div className="inspector-section-toggle">3-Band Parametric EQ</div>

              {/* Interactive Visual Logarithmic Frequency-Response EQ Curve (20 Hz - 20 kHz) */}
              {(() => {
                const eqW = 220;
                const eqH = 74;
                const evalEqDb = (freqHz: number) => {
                  // Smooth visual shelving + peaking approximation matching BiquadFilterNode (180Hz / 1.2kHz / 6kHz)
                  const lowResp = eq.low / (1 + Math.pow(freqHz / 180, 2.2));
                  const logDist = Math.log2(freqHz / 1200);
                  const midResp = eq.mid * Math.exp(-(logDist * logDist) * 1.15);
                  const highResp = eq.high / (1 + Math.pow(6000 / freqHz, 2.2));
                  return clamp(lowResp + midResp + highResp, -14, 14);
                };
                const freqToX = (hz: number) =>
                  ((Math.log10(hz) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20))) * eqW;
                const dbToY = (db: number) => eqH * 0.5 - (db / 14) * (eqH * 0.44);

                let d = '';
                const steps = 64;
                for (let i = 0; i <= steps; i++) {
                  const t = i / steps;
                  const hz = 20 * Math.pow(1000, t);
                  const x = t * eqW;
                  const y = dbToY(evalEqDb(hz));
                  d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
                }
                const fillD = `${d} L ${eqW} ${eqH * 0.5} L 0 ${eqH * 0.5} Z`;

                const startDragEqNode = (e: React.MouseEvent, band: 'low' | 'mid' | 'high') => {
                  e.preventDefault();
                  const svg = (e.currentTarget as SVGElement).ownerSVGElement;
                  if (!svg) return;
                  const rect = svg.getBoundingClientRect();
                  const onMove = (ev: MouseEvent) => {
                    const normY = clamp((ev.clientY - rect.top) / Math.max(1, rect.height), 0.05, 0.95);
                    const db = clamp(Math.round(((0.5 - normY) / 0.44) * 14 * 2) / 2, -12, 12);
                    patchAud({ eq: { ...eq, [band]: db } }, false);
                  };
                  const onUp = () => {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                  };
                  window.addEventListener('mousemove', onMove);
                  window.addEventListener('mouseup', onUp);
                };

                const nodes: { band: 'low' | 'mid' | 'high'; hz: number; db: number; color: string }[] = [
                  { band: 'low', hz: 180, db: eq.low, color: '#0a84ff' },
                  { band: 'mid', hz: 1200, db: eq.mid, color: '#30d158' },
                  { band: 'high', hz: 6000, db: eq.high, color: '#5ac8fa' },
                ];

                return (
                  <svg
                    viewBox={`0 0 ${eqW} ${eqH}`}
                    style={{
                      width: '100%',
                      height: 76,
                      background: '#141416',
                      border: '1px solid var(--border-card)',
                      borderRadius: 6,
                      display: 'block',
                      marginBottom: 4,
                    }}
                  >
                    {/* 0 dB center & ±6 dB grid */}
                    <line x1={0} y1={eqH * 0.5} x2={eqW} y2={eqH * 0.5} stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
                    <line x1={0} y1={dbToY(6)} x2={eqW} y2={dbToY(6)} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 3" />
                    <line x1={0} y1={dbToY(-6)} x2={eqW} y2={dbToY(-6)} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 3" />
                    {[100, 1000, 10000].map((hz) => (
                      <g key={hz}>
                        <line x1={freqToX(hz)} y1={0} x2={freqToX(hz)} y2={eqH} stroke="rgba(255,255,255,0.08)" />
                        <text x={freqToX(hz) + 2} y={eqH - 4} fill="rgba(255,255,255,0.45)" fontSize="7.5" fontFamily="var(--font-mono)">
                          {hz >= 1000 ? `${hz / 1000}k` : `${hz}`}
                        </text>
                      </g>
                    ))}
                    <path d={fillD} fill="rgba(10, 132, 255, 0.22)" />
                    <path d={d} fill="none" stroke="#409cff" strokeWidth="1.7" />
                    {nodes.map((n) => (
                      <circle
                        key={n.band}
                        cx={freqToX(n.hz)}
                        cy={dbToY(n.db)}
                        r={4.2}
                        fill="#141416"
                        stroke={n.color}
                        strokeWidth="1.8"
                        style={{ cursor: 'ns-resize' }}
                        onMouseDown={(e) => startDragEqNode(e, n.band)}
                        onDoubleClick={() => patchAud({ eq: { ...eq, [n.band]: 0 } })}
                      />
                    ))}
                  </svg>
                );
              })()}

              {(
                [
                  ['low', 'Bass (180 Hz)'],
                  ['mid', 'Presence (1.2 kHz)'],
                  ['high', 'Air (6 kHz)'],
                ] as const
              ).map(([band, label]) => (
                <div className="prop-row" key={band}>
                  <span className="prop-label">{label}</span>
                  <div className="prop-control">
                    <input
                      type="range"
                      className="studio-range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={eq[band]}
                      title={`Double-click to reset ${label} to 0 dB`}
                      onDoubleClick={() => patchAud({ eq: { ...eq, [band]: 0 } })}
                      onChange={(e) => patchAud({ eq: { ...eq, [band]: Number(e.target.value) } }, false)}
                    />
                    <span className="unit-suffix" style={{ minWidth: 38, textAlign: 'right' }}>
                      {eq[band] > 0 ? `+${eq[band]}` : eq[band]} dB
                    </span>
                  </div>
                </div>
              ))}

              <div className="prop-row">
                <span className="prop-label">Studio Compressor</span>
                <ToggleSwitch
                  checked={eq.compressor}
                  onChange={(v) => patchAud({ eq: { ...eq, compressor: v } })}
                  ariaLabel="Toggle broadcast audio compressor"
                />
              </div>
            </div>
          );
        })()}
      </div>
    </aside>
  );
}

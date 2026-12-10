'use client';

import React, { useEffect, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ChevronDown,
  ChevronRight,
  FlipHorizontal2,
  FlipVertical2,
  ListFilter,
  RotateCcw,
} from 'lucide-react';
import {
  EffectPresetId,
  Sequence,
  TimelineClip,
  TransitionType,
} from '../types/editor';
import {
  createEffectFromPreset,
  DEFAULT_TEXT_STYLE,
  EFFECT_PRESETS,
  FONT_OPTIONS,
  FONT_WEIGHT_OPTIONS,
  TRANSITION_PRESETS,
} from '../data/initialProject';
import { clamp } from '../utils/timecode';
import { StudioSelect } from './StudioSelect';

interface InspectorPanelProps {
  selectedClip: TimelineClip | null;
  sequence: Sequence;
  onUpdateClip: (
    clipId: string,
    updater: (clip: TimelineClip) => TimelineClip,
    recordHistory?: boolean
  ) => void;
  onSetSequenceFormat: (width: number, height: number, fps?: number) => void;
  onAddEffectPreset: (presetId: EffectPresetId) => void;
}

type InspectorTab = 'primary' | 'effects' | 'audio';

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

function normalizeHexDisplay(hex: string): string {
  return hex.replace(/^#/, '').toLowerCase();
}

export function InspectorPanel({
  selectedClip,
  sequence,
  onUpdateClip,
  onSetSequenceFormat,
  onAddEffectPreset,
}: InspectorPanelProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>('primary');
  const [typoOpen, setTypoOpen] = useState(true);
  const [extraOpen, setExtraOpen] = useState(true);
  const [hexDraftColor, setHexDraftColor] = useState('ffffff');
  const [hexDraftBg, setHexDraftBg] = useState('000000');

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
    ? 'Canvas'
    : selectedClip.type === 'text'
    ? 'Text'
    : selectedClip.type === 'video'
    ? 'Video'
    : selectedClip.type === 'effect'
    ? 'Effect'
    : 'Audio';

  return (
    <aside className="studio-panel inspector-panel">
      {/* Top Segmented Tabs matching screenshot */}
      <div className="inspector-header">
        <div className="segmented-tabs">
          <button
            className={`segmented-tab ${activeTab === 'primary' ? 'active' : ''}`}
            onClick={() => setActiveTab('primary')}
          >
            {primaryTabLabel}
          </button>
          <button
            className={`segmented-tab ${activeTab === 'effects' ? 'active' : ''}`}
            onClick={() => setActiveTab('effects')}
          >
            Effects
          </button>
          {selectedClip?.type === 'video' && (
            <button
              className={`segmented-tab ${activeTab === 'audio' ? 'active' : ''}`}
              onClick={() => setActiveTab('audio')}
            >
              Audio
            </button>
          )}
        </div>
        <button
          className="icon-btn"
          style={{ width: 26, height: 26 }}
          title="Reset Clip Transform"
          disabled={!selectedClip}
          onClick={() => {
            if (!selectedClip) return;
            if (selectedClip.type === 'text') {
              onUpdateClip(selectedClip.id, (c) => ({
                ...c,
                textStyle: { ...DEFAULT_TEXT_STYLE },
                transform: { x: 0, y: 0.37, scale: 69, rotation: 0, opacity: 100 },
              }));
            } else if (selectedClip.type === 'video') {
              onUpdateClip(selectedClip.id, (c) => ({
                ...c,
                transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
              }));
            } else if (selectedClip.type === 'effect' && selectedClip.effect) {
              onUpdateClip(selectedClip.id, (c) => ({
                ...c,
                effect: createEffectFromPreset(c.effect!.preset),
              }));
            }
          }}
        >
          <ListFilter size={14} />
        </button>
      </div>

      <div className="inspector-scroll">
        {/* NO CLIP SELECTED -> Canvas & Sequence Settings */}
        {!selectedClip && (
          <div className="inspector-section">
            <div className="inspector-section-toggle">
              <span>Sequence Settings</span>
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
                  value={`${sequence.width}x${sequence.height}`}
                  options={[
                    { value: '3840x2160', label: '3840 × 2160 (4K 16:9)' },
                    { value: '1920x1080', label: '1920 × 1080 (HD 16:9)' },
                    { value: '1080x1920', label: '1080 × 1920 (9:16 Reel)' },
                    { value: '1080x1080', label: '1080 × 1080 (1:1 Square)' },
                  ]}
                  onChange={(val) => {
                    const [w, h] = val.split('x').map(Number);
                    onSetSequenceFormat(w, h);
                  }}
                />
              </div>
            </div>
            <div className="prop-row">
              <span className="prop-label">Frame Rate</span>
              <div className="prop-control">
                <StudioSelect
                  ariaLabel="Frame rate"
                  value={String(sequence.fps)}
                  options={[
                    { value: '24', label: '24 fps' },
                    { value: '30', label: '30 fps' },
                    { value: '60', label: '60 fps' },
                  ]}
                  onChange={(val) => onSetSequenceFormat(sequence.width, sequence.height, Number(val))}
                />
              </div>
            </div>
            <div
              style={{
                marginTop: 8,
                padding: 10,
                borderRadius: 8,
                background: '#141419',
                border: '1px solid var(--border-panel)',
                color: 'var(--text-muted)',
                fontSize: 11,
                lineHeight: 1.5,
              }}
            >
              Select any clip on the timeline or click a caption directly on the preview monitor to edit its properties.
            </div>
          </div>
        )}

        {/* TEXT CLIP — PRIMARY TAB (Exact Typography Layout Matching Screenshot!) */}
        {selectedClip?.type === 'text' && activeTab === 'primary' && (() => {
          const st = { ...DEFAULT_TEXT_STYLE, ...selectedClip.textStyle };
          const tr = selectedClip.transform || { x: 0, y: 0.37, scale: 69, rotation: 0, opacity: 100 };

          const patchStyle = (patch: Partial<typeof st>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, textStyle: { ...DEFAULT_TEXT_STYLE, ...c.textStyle, ...patch } }),
              record
            );
          };

          const patchTransform = (patch: Partial<typeof tr>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, transform: { ...tr, ...patch } }),
              record
            );
          };

          return (
            <>
              <div className="inspector-section">
                <button
                  className="inspector-section-toggle"
                  onClick={() => setTypoOpen((v) => !v)}
                >
                  <span>Typography</span>
                  {typoOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
                </button>

                {typoOpen && (
                  <>
                    {/* Font */}
                    <div className="prop-row">
                      <span className="prop-label">Font</span>
                      <div className="prop-control">
                        <StudioSelect
                          ariaLabel="Font family"
                          value={st.fontFamily}
                          options={FONT_OPTIONS.map((f) => ({
                            value: f,
                            label: f,
                            fontFamily: f,
                          }))}
                          onChange={(val) => patchStyle({ fontFamily: val })}
                        />
                      </div>
                    </div>

                    {/* Font Weight */}
                    <div className="prop-row">
                      <span className="prop-label">Font Weight</span>
                      <div className="prop-control">
                        <StudioSelect
                          ariaLabel="Font weight"
                          value={String(st.fontWeight)}
                          options={FONT_WEIGHT_OPTIONS.map((w) => ({
                            value: String(w.value),
                            label: w.label,
                          }))}
                          onChange={(val) => patchStyle({ fontWeight: Number(val) })}
                        />
                      </div>
                    </div>

                    {/* Size (%) */}
                    <div className="prop-row">
                      <span
                        className="prop-label scrubbable"
                        title="Drag horizontally to scrub size"
                        onMouseDown={(e) =>
                          startScrub(e, st.fontSize, 0.08, 1.5, 24, (val) =>
                            patchStyle({ fontSize: val }, false)
                          )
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
                          onChange={(e) =>
                            patchStyle({ fontSize: clamp(Number(e.target.value) || 6.6, 1.5, 24) })
                          }
                        />
                        <span className="unit-suffix">%</span>
                      </div>
                    </div>

                    {/* Italic */}
                    <div className="prop-row">
                      <span className="prop-label">Italic</span>
                      <ToggleSwitch
                        checked={st.italic}
                        onChange={(v) => patchStyle({ italic: v })}
                        ariaLabel="Toggle italic"
                      />
                    </div>

                    {/* Color */}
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
                        <label
                          className="color-swatch-label"
                          style={{ backgroundColor: st.color }}
                          title="Pick text color"
                        >
                          <input
                            type="color"
                            className="color-swatch-input"
                            value={st.color}
                            onChange={(e) => patchStyle({ color: e.target.value })}
                          />
                        </label>
                      </div>
                    </div>

                    {/* Opacity */}
                    <div className="prop-row">
                      <span
                        className="prop-label scrubbable"
                        title="Drag horizontally to scrub opacity"
                        onMouseDown={(e) =>
                          startScrub(e, st.opacity, 0.5, 0, 100, (val) =>
                            patchStyle({ opacity: Math.round(val) }, false)
                          )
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
                          onChange={(e) =>
                            patchStyle({ opacity: clamp(Number(e.target.value) || 0, 0, 100) })
                          }
                        />
                        <span className="unit-suffix">%</span>
                      </div>
                    </div>

                    {/* Drop shadow */}
                    <div className="prop-row">
                      <span className="prop-label">
                        Drop shadow
                        <span className="help-dot" title="Adds soft shadow behind caption text for legibility">
                          ?
                        </span>
                      </span>
                      <ToggleSwitch
                        checked={st.dropShadow}
                        onChange={(v) => patchStyle({ dropShadow: v })}
                        ariaLabel="Toggle drop shadow"
                      />
                    </div>

                    {/* Background */}
                    <div className="prop-row">
                      <span className="prop-label">
                        Background
                        <span className="help-dot" title="Renders a rounded background pill behind caption text">
                          ?
                        </span>
                      </span>
                      <ToggleSwitch
                        checked={st.background}
                        onChange={(v) => patchStyle({ background: v })}
                        ariaLabel="Toggle background"
                      />
                    </div>

                    {/* Background color */}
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
                        <label
                          className="color-swatch-label"
                          style={{ backgroundColor: st.backgroundColor }}
                          title="Pick background color"
                        >
                          <input
                            type="color"
                            className="color-swatch-input"
                            value={st.backgroundColor}
                            onChange={(e) => patchStyle({ backgroundColor: e.target.value })}
                          />
                        </label>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Scrollable secondary Content & Transform section below fold */}
              <div style={{ height: 1, background: 'var(--border-panel)' }} />

              <div className="inspector-section">
                <button
                  className="inspector-section-toggle"
                  onClick={() => setExtraOpen((v) => !v)}
                >
                  <span>Content &amp; Transform</span>
                  {extraOpen ? <ChevronDown size={13} color="var(--text-muted)" /> : <ChevronRight size={13} color="var(--text-muted)" />}
                </button>

                {extraOpen && (
                  <>
                    <textarea
                      rows={2}
                      value={selectedClip.text ?? selectedClip.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        onUpdateClip(selectedClip.id, (c) => ({
                          ...c,
                          text: val,
                          name: val.split('\n')[0] || 'Text',
                        }));
                      }}
                      style={{
                        width: '100%',
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 6,
                        padding: '6px 8px',
                        fontSize: 11.5,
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
                          <button
                            key={al}
                            className={`tool-btn ${st.align === al ? 'active' : ''}`}
                            onClick={() => patchStyle({ align: al })}
                          >
                            {icon}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">Scale</span>
                      <div className="prop-control">
                        <input
                          type="range"
                          className="studio-range"
                          min={20}
                          max={200}
                          value={Math.round(tr.scale)}
                          onChange={(e) => patchTransform({ scale: Number(e.target.value) }, false)}
                        />
                        <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                          {Math.round(tr.scale)}%
                        </span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">Rotation</span>
                      <div className="prop-control">
                        <input
                          type="range"
                          className="studio-range"
                          min={-180}
                          max={180}
                          value={Math.round(tr.rotation)}
                          onChange={(e) => patchTransform({ rotation: Number(e.target.value) }, false)}
                        />
                        <span className="unit-suffix" style={{ minWidth: 34, textAlign: 'right' }}>
                          {Math.round(tr.rotation)}°
                        </span>
                      </div>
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
            onUpdateClip(selectedClip.id, (c) => ({
              ...c,
              textStyle: { ...DEFAULT_TEXT_STYLE, ...c.textStyle, ...patch },
            }));
          };
          return (
            <div className="inspector-section">
              <div className="inspector-section-toggle">Caption Styling</div>
              <div className="prop-row">
                <span className="prop-label">BG Opacity</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={100}
                    value={st.backgroundOpacity}
                    onChange={(e) => patchStyle({ backgroundOpacity: Number(e.target.value) })}
                  />
                  <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>
                    {st.backgroundOpacity}%
                  </span>
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">Line Height</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0.9}
                    max={2.0}
                    step={0.05}
                    value={st.lineHeight}
                    onChange={(e) => patchStyle({ lineHeight: Number(e.target.value) })}
                  />
                  <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>
                    {st.lineHeight.toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">Tracking</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={-2}
                    max={10}
                    step={0.5}
                    value={st.letterSpacing}
                    onChange={(e) => patchStyle({ letterSpacing: Number(e.target.value) })}
                  />
                  <span className="unit-suffix" style={{ minWidth: 32, textAlign: 'right' }}>
                    {st.letterSpacing}
                  </span>
                </div>
              </div>
            </div>
          );
        })()}

        {/* EFFECT CLIP INSPECTOR */}
        {selectedClip?.type === 'effect' && selectedClip.effect && (() => {
          const fx = selectedClip.effect;
          const patchFx = (patch: Partial<typeof fx>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, effect: { ...c.effect!, ...patch } }),
              record
            );
          };

          const sliders: { key: keyof typeof fx; label: string; min: number; max: number; unit?: string }[] = [
            { key: 'intensity', label: 'Intensity', min: 0, max: 100, unit: '%' },
            { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
            { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
            { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
            { key: 'exposure', label: 'Exposure', min: -100, max: 100 },
            { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
            { key: 'vignette', label: 'Vignette', min: 0, max: 100, unit: '%' },
            { key: 'grain', label: 'Film Grain', min: 0, max: 100, unit: '%' },
            { key: 'blur', label: 'Blur', min: 0, max: 16, unit: 'px' },
          ];

          return (
            <div className="inspector-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="inspector-section-toggle">Color &amp; Look</span>
                <button
                  className="icon-btn"
                  title="Reset to Preset Defaults"
                  onClick={() =>
                    onUpdateClip(selectedClip.id, (c) => ({
                      ...c,
                      effect: createEffectFromPreset(fx.preset),
                    }))
                  }
                >
                  <RotateCcw size={13} />
                </button>
              </div>

              <div className="prop-row">
                <span className="prop-label">Preset</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Effect preset"
                    value={fx.preset}
                    options={Object.values(EFFECT_PRESETS).map((p) => ({
                      value: p.preset,
                      label: p.label,
                    }))}
                    onChange={(val) => {
                      const nextPreset = val as EffectPresetId;
                      const created = createEffectFromPreset(nextPreset);
                      onUpdateClip(selectedClip.id, (c) => ({
                        ...c,
                        name: created.label,
                        effect: created,
                      }));
                    }}
                  />
                </div>
              </div>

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
            </div>
          );
        })()}

        {/* VIDEO CLIP — PRIMARY TAB */}
        {selectedClip?.type === 'video' && activeTab === 'primary' && (() => {
          const tr = selectedClip.transform || { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 };
          const patchTr = (patch: Partial<typeof tr>, record = true) => {
            onUpdateClip(selectedClip.id, (c) => ({ ...c, transform: { ...tr, ...patch } }), record);
          };

          return (
            <div className="inspector-section">
              <div className="inspector-section-toggle">Transform</div>

              <div className="prop-row">
                <span className="prop-label">Scale</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={10}
                    max={250}
                    value={Math.round(tr.scale)}
                    onChange={(e) => patchTr({ scale: Number(e.target.value) }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>
                    {Math.round(tr.scale)}%
                  </span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Rotation</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={-180}
                    max={180}
                    value={Math.round(tr.rotation)}
                    onChange={(e) => patchTr({ rotation: Number(e.target.value) }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>
                    {Math.round(tr.rotation)}°
                  </span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Opacity</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={100}
                    value={Math.round(tr.opacity)}
                    onChange={(e) => patchTr({ opacity: Number(e.target.value) }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>
                    {Math.round(tr.opacity)}%
                  </span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Flip</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    className={`tool-btn ${tr.flipH ? 'active' : ''}`}
                    title="Flip Horizontal"
                    onClick={() => patchTr({ flipH: !tr.flipH })}
                  >
                    <FlipHorizontal2 size={14} />
                  </button>
                  <button
                    className={`tool-btn ${tr.flipV ? 'active' : ''}`}
                    title="Flip Vertical"
                    onClick={() => patchTr({ flipV: !tr.flipV })}
                  >
                    <FlipVertical2 size={14} />
                  </button>
                </div>
              </div>

              <div style={{ height: 1, background: 'var(--border-panel)', margin: '4px 0' }} />
              <div className="inspector-section-toggle">Transitions</div>

              <div className="prop-row">
                <span className="prop-label">Intro</span>
                <div className="prop-control">
                  <StudioSelect
                    ariaLabel="Intro transition"
                    value={selectedClip.transitionIn?.type || 'none'}
                    options={[
                      { value: 'none', label: 'None' },
                      ...TRANSITION_PRESETS.map((t) => ({ value: t.id, label: t.name })),
                    ]}
                    onChange={(val) => {
                      const next = val as TransitionType;
                      onUpdateClip(selectedClip.id, (c) => ({
                        ...c,
                        transitionIn: next === 'none' ? undefined : { type: next, duration: 0.6 },
                      }));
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
                    options={[
                      { value: 'none', label: 'None' },
                      ...TRANSITION_PRESETS.map((t) => ({ value: t.id, label: t.name })),
                    ]}
                    onChange={(val) => {
                      const next = val as TransitionType;
                      onUpdateClip(selectedClip.id, (c) => ({
                        ...c,
                        transitionOut: next === 'none' ? undefined : { type: next, duration: 0.6 },
                      }));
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
            <div className="inspector-section-toggle">Quick Look Layers</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Add a non-destructive adjustment clip onto the Effects track:
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {(['vivid', 'cinematic', 'noir', 'warm', 'cool', 'vhs'] as EffectPresetId[]).map(
                (pid) => (
                  <button
                    key={pid}
                    className="preset-card"
                    style={{ padding: '7px 9px' }}
                    onClick={() => onAddEffectPreset(pid)}
                  >
                    <span style={{ fontSize: 11, fontWeight: 500 }}>
                      {EFFECT_PRESETS[pid].label}
                    </span>
                  </button>
                )
              )}
            </div>
          </div>
        )}

        {/* AUDIO INSPECTOR (for Audio clips or Video Audio tab) */}
        {(selectedClip?.type === 'audio' ||
          (selectedClip?.type === 'video' && activeTab === 'audio')) && (() => {
          const aud = selectedClip.audio || {
            volume: 100,
            fadeIn: 0,
            fadeOut: 0,
            muted: false,
            speed: 1,
            noiseReduction: false,
          };
          const patchAud = (patch: Partial<typeof aud>, record = true) => {
            onUpdateClip(
              selectedClip.id,
              (c) => ({ ...c, audio: { ...aud, ...patch } }),
              record
            );
          };

          return (
            <div className="inspector-section">
              <div className="inspector-section-toggle">Audio Mix</div>

              <div className="prop-row">
                <span className="prop-label">Volume</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={200}
                    value={aud.volume}
                    onChange={(e) => patchAud({ volume: Number(e.target.value) }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 36, textAlign: 'right' }}>
                    {aud.volume}%
                  </span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Mute Clip</span>
                <ToggleSwitch
                  checked={aud.muted}
                  onChange={(v) => patchAud({ muted: v })}
                  ariaLabel="Mute clip audio"
                />
              </div>

              <div className="prop-row">
                <span className="prop-label">Fade In</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={3}
                    step={0.1}
                    value={aud.fadeIn}
                    onChange={(e) => patchAud({ fadeIn: Number(e.target.value) }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 30, textAlign: 'right' }}>
                    {aud.fadeIn.toFixed(1)}s
                  </span>
                </div>
              </div>

              <div className="prop-row">
                <span className="prop-label">Fade Out</span>
                <div className="prop-control">
                  <input
                    type="range"
                    className="studio-range"
                    min={0}
                    max={3}
                    step={0.1}
                    value={aud.fadeOut}
                    onChange={(e) => patchAud({ fadeOut: Number(e.target.value) }, false)}
                  />
                  <span className="unit-suffix" style={{ minWidth: 30, textAlign: 'right' }}>
                    {aud.fadeOut.toFixed(1)}s
                  </span>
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
                <span className="prop-label">Voice Isolation</span>
                <ToggleSwitch
                  checked={Boolean(aud.noiseReduction)}
                  onChange={(v) => patchAud({ noiseReduction: v })}
                  ariaLabel="Toggle voice isolation"
                />
              </div>
            </div>
          );
        })()}
      </div>
    </aside>
  );
}

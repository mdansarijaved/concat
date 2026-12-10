'use client';

import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Film,
  LayoutTemplate,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sliders,
  Sparkles,
  Subtitles,
  Type,
  Upload,
  Volume2,
  Blend,
} from 'lucide-react';
import {
  DragPayload,
  EffectPresetId,
  LeftTabId,
  MediaItem,
  MediaSubCategory,
  TransitionType,
} from '../types/editor';
import {
  EFFECT_PRESETS,
  TEXT_PRESETS,
  TRANSITION_PRESETS,
} from '../data/initialProject';
import { formatShortDuration } from '../utils/timecode';

interface LeftLibraryPanelProps {
  mediaLibrary: MediaItem[];
  collapsed: boolean;
  width: number;
  onToggleCollapse: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onTriggerFilePicker: () => void;
  onAddMediaToTimeline: (media: MediaItem) => void;
  onAddTextPreset: (presetId: string) => void;
  onAutoCaptions: () => void;
  onAddEffectPreset: (presetId: EffectPresetId) => void;
  onApplyTransition: (type: TransitionType, duration: number) => void;
  onLoadTemplate: (templateId: 'creator' | 'montage' | 'vertical' | 'minimal') => void;
}

const TOP_TABS: { id: LeftTabId; label: string; icon: React.ReactNode }[] = [
  { id: 'media', label: 'Media', icon: <Film size={14} /> },
  { id: 'text', label: 'Text', icon: <Type size={14} /> },
  { id: 'transitions', label: 'Transitions', icon: <Blend size={14} /> },
  { id: 'effects', label: 'Effects', icon: <Sparkles size={14} /> },
  { id: 'filters', label: 'Filters', icon: <Sliders size={14} /> },
  { id: 'templates', label: 'Templates', icon: <LayoutTemplate size={14} /> },
];

type SortMode = 'recent' | 'name' | 'duration';

export function LeftLibraryPanel({
  mediaLibrary,
  collapsed,
  width,
  onToggleCollapse,
  onImportFiles,
  onTriggerFilePicker,
  onAddMediaToTimeline,
  onAddTextPreset,
  onAutoCaptions,
  onAddEffectPreset,
  onApplyTransition,
  onLoadTemplate,
}: LeftLibraryPanelProps) {
  const [activeTab, setActiveTab] = useState<LeftTabId>('media');
  const [subCategory, setSubCategory] = useState<MediaSubCategory>('all');
  const [mediaGroupOpen, setMediaGroupOpen] = useState(true);
  const [generatedGroupOpen, setGeneratedGroupOpen] = useState(true);
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const counts = useMemo(() => {
    const standard = mediaLibrary.filter(
      (m) => m.subCategory === 'video' || m.subCategory === 'audio' || m.subCategory === 'images'
    );
    return {
      all: standard.length,
      video: mediaLibrary.filter((m) => m.subCategory === 'video').length,
      audio: mediaLibrary.filter((m) => m.subCategory === 'audio').length,
      images: mediaLibrary.filter((m) => m.subCategory === 'images').length,
      speech: mediaLibrary.filter((m) => m.subCategory === 'speech').length,
      processed: mediaLibrary.filter((m) => m.subCategory === 'processed').length,
    };
  }, [mediaLibrary]);

  const filteredMedia = useMemo(() => {
    let list: MediaItem[];
    if (subCategory === 'all') {
      list = mediaLibrary.filter(
        (m) => m.subCategory === 'video' || m.subCategory === 'audio' || m.subCategory === 'images'
      );
    } else {
      list = mediaLibrary.filter((m) => m.subCategory === subCategory);
    }

    const sorted = [...list];
    if (sortMode === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortMode === 'duration') {
      sorted.sort((a, b) => b.duration - a.duration);
    } else {
      sorted.sort((a, b) => a.createdAt - b.createdAt);
    }
    return sorted;
  }, [mediaLibrary, subCategory, sortMode]);

  const setDragPayload = (e: React.DragEvent, payload: DragPayload) => {
    e.dataTransfer.setData('application/x-concat-item', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onImportFiles(e.dataTransfer.files);
    }
  };

  if (collapsed) {
    return (
      <aside className="studio-panel left-panel collapsed">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 4px', gap: 6 }}>
          <button className="icon-btn" title="Expand Library" onClick={onToggleCollapse}>
            <PanelLeftOpen size={15} />
          </button>
          {TOP_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`left-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              style={{ minWidth: 42, padding: '6px 4px' }}
              title={tab.label}
              onClick={() => {
                setActiveTab(tab.id);
                onToggleCollapse();
              }}
            >
              {tab.icon}
            </button>
          ))}
        </div>
      </aside>
    );
  }

  return (
    <aside className="studio-panel left-panel" style={{ width }}>
      {/* Top 6 Category Tabs */}
      <div className="left-tabs-header">
        <div className="left-tabs-group">
          {TOP_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`left-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          className="icon-btn"
          style={{ width: 24, height: 26, flexShrink: 0 }}
          title="Collapse Panel"
          onClick={onToggleCollapse}
        >
          <PanelLeftClose size={14} />
        </button>
      </div>

      {/* TAB 1: MEDIA */}
      {activeTab === 'media' && (
        <div className="media-body">
          <nav className="media-sidebar" aria-label="Media categories">
            <div>
              <button
                className="sidebar-group-btn"
                onClick={() => setMediaGroupOpen((v) => !v)}
              >
                {mediaGroupOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>Media</span>
              </button>
              {mediaGroupOpen && (
                <div className="sidebar-nav-list">
                  {(
                    [
                      ['all', 'All media', counts.all],
                      ['video', 'Video', counts.video],
                      ['audio', 'Audio', counts.audio],
                      ['images', 'Images', counts.images],
                    ] as [MediaSubCategory, string, number][]
                  ).map(([key, label, count]) => (
                    <button
                      key={key}
                      className={`sidebar-nav-item ${subCategory === key ? 'active' : ''}`}
                      onClick={() => setSubCategory(key)}
                    >
                      <span>{label}</span>
                      {count > 0 && <span className="sidebar-count">{count}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <button
                className="sidebar-group-btn"
                onClick={() => setGeneratedGroupOpen((v) => !v)}
              >
                {generatedGroupOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>Generated</span>
              </button>
              {generatedGroupOpen && (
                <div className="sidebar-nav-list">
                  {(
                    [
                      ['speech', 'Speech', counts.speech],
                      ['processed', 'Processed', counts.processed],
                    ] as [MediaSubCategory, string, number][]
                  ).map(([key, label, count]) => (
                    <button
                      key={key}
                      className={`sidebar-nav-item ${subCategory === key ? 'active' : ''}`}
                      onClick={() => setSubCategory(key)}
                    >
                      <span>{label}</span>
                      {count > 0 && <span className="sidebar-count">{count}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </nav>

          <div
            className={`media-content-area ${isDragOver ? 'drag-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleFileDrop}
          >
            <div className="media-toolbar">
              <button className="import-btn" onClick={onTriggerFilePicker}>
                <Upload size={13} />
                <span>Import</span>
              </button>

              <div style={{ position: 'relative' }}>
                <button
                  className="sort-pill-btn"
                  title="Sort Media"
                  onClick={() => setSortMenuOpen((v) => !v)}
                >
                  <Clock size={12} />
                  <ChevronDown size={11} />
                </button>
                {sortMenuOpen && (
                  <div className="dropdown-menu align-right" style={{ minWidth: 130 }}>
                    {(
                      [
                        ['recent', 'Date Added'],
                        ['name', 'Name (A–Z)'],
                        ['duration', 'Duration'],
                      ] as [SortMode, string][]
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        className="dropdown-item"
                        onClick={() => {
                          setSortMode(mode);
                          setSortMenuOpen(false);
                        }}
                      >
                        <span>{label}</span>
                        {sortMode === mode && (
                          <span style={{ color: '#a89bff', fontSize: 10 }}>●</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {filteredMedia.length === 0 ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  color: 'var(--text-muted)',
                  textAlign: 'center',
                  padding: 16,
                  border: '1px dashed var(--border-subtle)',
                  borderRadius: 8,
                }}
              >
                <Upload size={18} />
                <div style={{ fontSize: 11.5 }}>Drop video, image, or audio files here</div>
                <button
                  style={{ color: 'var(--accent-violet-bright)', fontSize: 11, fontWeight: 500 }}
                  onClick={onTriggerFilePicker}
                >
                  Browse local files
                </button>
              </div>
            ) : (
              <div className="media-grid">
                {filteredMedia.map((item) => (
                  <div
                    key={item.id}
                    className="media-card"
                    draggable
                    onDragStart={(e) => setDragPayload(e, { source: 'media', id: item.id })}
                    onDoubleClick={() => onAddMediaToTimeline(item)}
                    title={`${item.name} — Drag to timeline or double-click to add`}
                  >
                    <div className="media-thumb-wrap">
                      {item.kind === 'audio' ? (
                        <div
                          style={{
                            width: '100%',
                            height: '100%',
                            background: 'linear-gradient(145deg, #13281d 0%, #101614 100%)',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '6px 5px',
                            gap: 4,
                          }}
                        >
                          <Volume2 size={14} color="#58d68d" />
                          <div style={{ display: 'flex', alignItems: 'center', gap: 1.5, width: '100%', height: 18 }}>
                            {(item.waveform || []).slice(0, 22).map((amp, i) => (
                              <span
                                key={i}
                                style={{
                                  flex: 1,
                                  height: `${Math.max(18, Math.round(amp * 100))}%`,
                                  background: '#45b66e',
                                  borderRadius: 1,
                                }}
                              />
                            ))}
                          </div>
                        </div>
                      ) : (
                        <img
                          className="media-thumb-img"
                          src={item.thumbnailUrl || item.url}
                          alt={item.name}
                          draggable={false}
                        />
                      )}
                      <span className="media-duration-badge">
                        {formatShortDuration(item.duration)}
                      </span>
                      <button
                        className="media-add-hover"
                        title="Add to Timeline at Playhead"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddMediaToTimeline(item);
                        }}
                      >
                        <Plus size={12} strokeWidth={2.5} />
                      </button>
                    </div>
                    <div className="media-filename">{item.name}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: TEXT PRESETS + AUTO CAPTIONS */}
      {activeTab === 'text' && (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <div style={{ padding: '10px 10px 0 10px' }}>
            <button
              className="auto-caption-banner"
              onClick={onAutoCaptions}
            >
              <Subtitles size={14} color="#c4b5fd" />
              <div style={{ textAlign: 'left', flex: 1 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: '#ffffff' }}>
                  Auto-Generate Captions
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  Sync timed Hanken Grotesk captions to audio tracks
                </div>
              </div>
            </button>
          </div>
          <div className="preset-grid-2">
            {TEXT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              className="preset-card"
              draggable
              onDragStart={(e) => setDragPayload(e, { source: 'text-preset', id: preset.id })}
              onClick={() => onAddTextPreset(preset.id)}
            >
              <div
                className="preset-preview-box"
                style={{ background: '#111116', border: '1px solid #262630' }}
              >
                <span
                  style={{
                    fontFamily: preset.style.fontFamily,
                    fontWeight: preset.style.fontWeight,
                    fontStyle: preset.style.italic ? 'italic' : 'normal',
                    color: preset.style.color || '#ffffff',
                    background: preset.style.background
                      ? preset.style.backgroundColor || '#000000'
                      : 'transparent',
                    padding: preset.style.background ? '3px 7px' : '0',
                    borderRadius: 4,
                    fontSize: 11,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: '100%',
                  }}
                >
                  {preset.sampleText}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-primary)' }}>
                  {preset.name}
                </span>
                <Plus size={12} color="var(--text-muted)" />
              </div>
            </button>
          ))}
          </div>
        </div>
      )}

      {/* TAB 3: TRANSITIONS */}
      {activeTab === 'transitions' && (
        <div className="preset-grid-2">
          {TRANSITION_PRESETS.map((tr) => (
            <button
              key={tr.id}
              className="preset-card"
              onClick={() => onApplyTransition(tr.id, tr.duration)}
            >
              <div
                className="preset-preview-box"
                style={{
                  background: 'linear-gradient(135deg, #27233f 0%, #191922 100%)',
                  border: '1px solid #302c4a',
                }}
              >
                <Blend size={20} color="#a496ff" />
              </div>
              <div>
                <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-primary)' }}>
                  {tr.name}
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  {tr.description} · {tr.duration}s
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* TAB 4: EFFECTS */}
      {activeTab === 'effects' && (
        <div className="preset-grid-2">
          {Object.values(EFFECT_PRESETS)
            .filter((e) => e.category === 'effect')
            .map((fx) => (
              <button
                key={fx.preset}
                className="preset-card"
                draggable
                onDragStart={(e) => setDragPayload(e, { source: 'effect-preset', id: fx.preset })}
                onClick={() => onAddEffectPreset(fx.preset)}
              >
                <div className="preset-preview-box" style={{ background: fx.gradient }}>
                  <Sparkles size={18} color="#ffffff" />
                  <span
                    className="fx-pill-badge"
                    style={{ position: 'absolute', bottom: 5, right: 5 }}
                  >
                    {fx.badge}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, fontWeight: 500 }}>{fx.label}</span>
                  <Plus size={12} color="var(--text-muted)" />
                </div>
              </button>
            ))}
        </div>
      )}

      {/* TAB 5: FILTERS */}
      {activeTab === 'filters' && (
        <div className="preset-grid-2">
          {Object.values(EFFECT_PRESETS)
            .filter((e) => e.category === 'filter')
            .map((fx) => (
              <button
                key={fx.preset}
                className="preset-card"
                draggable
                onDragStart={(e) => setDragPayload(e, { source: 'filter-preset', id: fx.preset })}
                onClick={() => onAddEffectPreset(fx.preset)}
              >
                <div className="preset-preview-box" style={{ background: fx.gradient }}>
                  <span
                    className="fx-pill-badge"
                    style={{ position: 'absolute', bottom: 5, right: 5 }}
                  >
                    LUT
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, fontWeight: 500 }}>{fx.label}</span>
                  <Plus size={12} color="var(--text-muted)" />
                </div>
              </button>
            ))}
        </div>
      )}

      {/* TAB 6: TEMPLATES */}
      {activeTab === 'templates' && (
        <div className="preset-grid-2">
          {(
            [
              {
                id: 'creator',
                title: 'Creator Vlog + Captions',
                meta: '16:9 · 4K · Vivid',
                thumb: '/media/clip-creator.jpg',
              },
              {
                id: 'montage',
                title: 'Outdoor Action Montage',
                meta: '16:9 · 3 Clips · Cinematic',
                thumb: '/media/clip-track.jpg',
              },
              {
                id: 'vertical',
                title: 'Social Vertical Reel',
                meta: '9:16 · 1080×1920 · Captions',
                thumb: '/media/clip-cove.jpg',
              },
              {
                id: 'minimal',
                title: 'Editorial Promo',
                meta: '16:9 · Serif · Soft Glow',
                thumb: '/media/clip-tulips.jpg',
              },
            ] as const
          ).map((tpl) => (
            <button
              key={tpl.id}
              className="preset-card"
              onClick={() => onLoadTemplate(tpl.id)}
            >
              <div className="preset-preview-box" style={{ padding: 0 }}>
                <img
                  src={tpl.thumb}
                  alt={tpl.title}
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              </div>
              <div>
                <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-primary)' }}>
                  {tpl.title}
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{tpl.meta}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

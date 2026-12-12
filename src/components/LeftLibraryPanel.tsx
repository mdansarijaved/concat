'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Aperture,
  Blend,
  ChevronDown,
  ChevronRight,
  Clock,
  Film,
  LayoutTemplate,
  Link2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Sliders,
  Subtitles,
  Type,
  Upload,
  Volume2,
  X,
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
  EFFECTS_CATALOG,
  EFFECT_SUBGROUPS,
  EffectSubGroup,
  FILTERS_CATALOG,
  FILTER_SUBGROUPS,
  FilterSubGroup,
  TEXT_PRESETS,
  TRANSITION_PRESETS,
} from '../data/initialProject';
import { formatShortDuration } from '../utils/timecode';
import { LookPreviewThumb } from './LookPreviewThumb';

interface LeftLibraryPanelProps {
  mediaLibrary: MediaItem[];
  activePreviewThumbUrl: string;
  collapsed: boolean;
  width: number;
  onToggleCollapse: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onTriggerFilePicker: () => void;
  onAddMediaToTimeline: (media: MediaItem) => void;
  onRelinkMedia?: (mediaId: string) => void;
  onAddTextPreset: (presetId: string) => void;
  onAutoCaptions: () => void;
  onAddEffectPreset: (presetId: EffectPresetId) => void;
  onHoverEffectPreset: (presetId: EffectPresetId | null) => void;
  onApplyTransition: (type: TransitionType, duration: number) => void;
  onLoadTemplate: (templateId: 'creator' | 'montage' | 'vertical' | 'minimal' | 'feature45') => void;
}

const TOP_TABS: { id: LeftTabId; label: string; icon: React.ReactNode }[] = [
  { id: 'media', label: 'Media', icon: <Film size={14} /> },
  { id: 'text', label: 'Text', icon: <Type size={14} /> },
  { id: 'transitions', label: 'Transitions', icon: <Blend size={14} /> },
  { id: 'effects', label: 'Effects', icon: <Aperture size={14} /> },
  { id: 'filters', label: 'Filters', icon: <Sliders size={14} /> },
  { id: 'templates', label: 'Templates', icon: <LayoutTemplate size={14} /> },
];

type SortMode = 'recent' | 'name' | 'duration';

function MediaCardTile({
  item,
  onDragStart,
  onAdd,
  onRelink,
}: {
  item: MediaItem;
  onDragStart: (e: React.DragEvent) => void;
  onAdd: () => void;
  onRelink?: () => void;
}) {
  const [hoverFrac, setHoverFrac] = useState<number | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const scrubVideoRef = useRef<HTMLVideoElement | null>(null);

  const isVideo = item.kind === 'video';
  const hasFilmstrip = Boolean(item.filmstripFrames && item.filmstripFrames.length > 1);
  const canLiveVideoScrub = isVideo && !hasFilmstrip && !item.isDemoStillVideo && Boolean(item.url);

  const resTag = useMemo(() => {
    if (item.kind === 'audio') return null;
    if (item.kind === 'image') return 'IMG';
    if ((item.width || 0) >= 3800) return '4K';
    if ((item.width || 0) >= 1900) return 'HD';
    return null;
  }, [item.kind, item.width]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isVideo) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.min(0.999, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    setHoverFrac(frac);

    const v = scrubVideoRef.current;
    if (v && canLiveVideoScrub && v.readyState >= 1 && !v.seeking) {
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : item.duration;
      const target = Math.min(Math.max(0, frac * dur), Math.max(0.01, dur - 0.05));
      if (Math.abs(v.currentTime - target) > 0.08) {
        try {
          v.currentTime = target;
        } catch {
          // ignore transient seek errors
        }
      }
    }
  };

  const handleMouseLeave = () => {
    setHoverFrac(null);
    setVideoReady(false);
  };

  const displayThumb = useMemo(() => {
    if (hoverFrac !== null && hasFilmstrip && item.filmstripFrames) {
      const idx = Math.min(
        item.filmstripFrames.length - 1,
        Math.floor(hoverFrac * item.filmstripFrames.length)
      );
      return item.filmstripFrames[idx];
    }
    return item.thumbnailUrl || item.url;
  }, [hoverFrac, hasFilmstrip, item.filmstripFrames, item.thumbnailUrl, item.url]);

  const badgeTime =
    hoverFrac !== null && isVideo
      ? formatShortDuration(hoverFrac * item.duration)
      : formatShortDuration(item.duration);

  return (
    <div
      className="media-card"
      draggable={!item.offline}
      onDragStart={onDragStart}
      onDoubleClick={item.offline && onRelink ? onRelink : onAdd}
      title={
        item.offline
          ? `${item.name} is offline — click Relink to reconnect this file`
          : `${item.name} — Hover to skim frames, drag to timeline or double-click to add`
      }
    >
      <div
        className="media-thumb-wrap"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        {item.kind === 'audio' ? (
          <div
            style={{
              width: '100%',
              height: '100%',
              background: '#111a16',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '6px 5px',
              gap: 4,
            }}
          >
            <Volume2 size={13} color="#4ad4a0" />
            <div style={{ display: 'flex', alignItems: 'center', gap: 1.5, width: '100%', height: 18 }}>
              {(item.waveform || []).slice(0, 22).map((amp, i) => (
                <span
                  key={i}
                  style={{
                    flex: 1,
                    height: `${Math.max(18, Math.round(amp * 100))}%`,
                    background: '#2aa476',
                    borderRadius: 1,
                  }}
                />
              ))}
            </div>
          </div>
        ) : (
          <>
            <img
              className="media-thumb-img"
              src={displayThumb}
              alt={item.name}
              draggable={false}
            />
            {hoverFrac !== null && canLiveVideoScrub && (
              <video
                ref={scrubVideoRef}
                src={item.url}
                muted
                playsInline
                preload="metadata"
                onLoadedData={() => setVideoReady(true)}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  opacity: videoReady ? 1 : 0,
                  pointerEvents: 'none',
                }}
              />
            )}
          </>
        )}

        {resTag && <span className="media-res-badge">{resTag}</span>}

        {hoverFrac !== null && isVideo && (
          <>
            <div
              className="media-skimmer-line"
              style={{ left: `${(hoverFrac * 100).toFixed(2)}%` }}
            />
            <div className="media-skimmer-track">
              <div
                className="media-skimmer-fill"
                style={{ width: `${(hoverFrac * 100).toFixed(2)}%` }}
              />
            </div>
          </>
        )}

        {item.offline && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRelink?.();
            }}
            style={{
              position: 'absolute',
              top: 4,
              left: 4,
              zIndex: 5,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '2px 5px',
              borderRadius: 4,
              background: 'rgba(180, 83, 9, 0.92)',
              border: '1px solid rgba(251, 191, 36, 0.65)',
              color: '#fef3c7',
              fontSize: 9,
              fontWeight: 700,
              letterSpacing: '0.03em',
              cursor: 'pointer',
            }}
            title="Click to relink offline source file"
          >
            <Link2 size={9} />
            <span>OFFLINE</span>
          </button>
        )}
        <span className="media-duration-badge">{badgeTime}</span>
        <button
          className="media-add-hover"
          title="Add to Timeline at Playhead"
          onClick={(e) => {
            e.stopPropagation();
            onAdd();
          }}
        >
          <Plus size={12} strokeWidth={2.5} />
        </button>
      </div>
      <div className="media-filename">{item.name}</div>
    </div>
  );
}

export function LeftLibraryPanel({
  mediaLibrary,
  activePreviewThumbUrl,
  collapsed,
  width,
  onToggleCollapse,
  onImportFiles,
  onTriggerFilePicker,
  onAddMediaToTimeline,
  onRelinkMedia,
  onAddTextPreset,
  onAutoCaptions,
  onAddEffectPreset,
  onHoverEffectPreset,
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
  const [searchQuery, setSearchQuery] = useState('');
  const [effectGroup, setEffectGroup] = useState<'all' | EffectSubGroup>('all');
  const [filterGroup, setFilterGroup] = useState<'all' | FilterSubGroup>('all');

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

    const mq = searchQuery.trim().toLowerCase();
    if (mq && activeTab === 'media') {
      list = list.filter((m) => m.name.toLowerCase().includes(mq));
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
  }, [mediaLibrary, subCategory, sortMode, searchQuery, activeTab]);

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

  const offlineItems = useMemo(
    () => mediaLibrary.filter((m) => m.offline),
    [mediaLibrary]
  );

  const thumbBase = activePreviewThumbUrl || '/media/clip-creator.jpg';
  const q = searchQuery.trim().toLowerCase();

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
              onClick={() => {
                setActiveTab(tab.id);
                setSearchQuery('');
                onHoverEffectPreset(null);
              }}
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
              <button className="sidebar-group-btn" onClick={() => setMediaGroupOpen((v) => !v)}>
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
              <button className="sidebar-group-btn" onClick={() => setGeneratedGroupOpen((v) => !v)}>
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

              <div className="media-search-compact">
                <Search size={11} color="var(--text-muted)" />
                <input
                  className="library-search-input"
                  placeholder="Filter bin…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    style={{ color: 'var(--text-muted)', display: 'flex' }}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>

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
                          <span style={{ color: '#f26353', fontSize: 10 }}>●</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {offlineItems.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '6px 8px',
                  marginBottom: 6,
                  borderRadius: 6,
                  background: 'rgba(180, 83, 9, 0.16)',
                  border: '1px solid rgba(245, 158, 11, 0.42)',
                  fontSize: 10.5,
                  color: '#fde68a',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                  <AlertTriangle size={12} color="#fbbf24" style={{ flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {offlineItems.length} offline file{offlineItems.length > 1 ? 's' : ''}
                  </span>
                </span>
                {onRelinkMedia && (
                  <button
                    type="button"
                    onClick={() => onRelinkMedia(offlineItems[0].id)}
                    style={{
                      flexShrink: 0,
                      padding: '2px 7px',
                      borderRadius: 4,
                      background: 'rgba(245, 158, 11, 0.28)',
                      border: '1px solid rgba(251, 191, 36, 0.5)',
                      color: '#fffbeb',
                      fontSize: 10,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Relink…
                  </button>
                )}
              </div>
            )}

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
                  borderRadius: 6,
                }}
              >
                <Upload size={18} />
                <div style={{ fontSize: 11.5 }}>Drop video, image, or audio files here</div>
                <button
                  style={{ color: 'var(--accent-bright)', fontSize: 11, fontWeight: 500 }}
                  onClick={onTriggerFilePicker}
                >
                  Browse local files
                </button>
              </div>
            ) : (
              <div className="media-grid">
                {filteredMedia.map((item) => (
                  <MediaCardTile
                    key={item.id}
                    item={item}
                    onDragStart={(e) => setDragPayload(e, { source: 'media', id: item.id })}
                    onAdd={() => onAddMediaToTimeline(item)}
                    onRelink={onRelinkMedia ? () => onRelinkMedia(item.id) : undefined}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: TEXT PRESETS (Clean Neutral Studio Specimen Cards) */}
      {activeTab === 'text' && (
        <div className="library-browser-wrap">
          <div style={{ padding: '8px 9px 4px' }}>
            <button className="studio-action-row" onClick={onAutoCaptions}>
              <Subtitles size={14} color="#f26353" />
              <div style={{ textAlign: 'left', flex: 1 }}>
                <div style={{ fontSize: 11.5, fontWeight: 500 }}>AI Transcribe &amp; Auto Captions</div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  On-device Whisper speech-to-text · .SRT / .VTT
                </div>
              </div>
              <Plus size={13} color="var(--text-muted)" />
            </button>
          </div>
          <div className="asset-grid-2">
            {TEXT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                className="text-specimen-card"
                draggable
                onDragStart={(e) => setDragPayload(e, { source: 'text-preset', id: preset.id })}
                onClick={() => onAddTextPreset(preset.id)}
              >
                <div className="text-specimen-preview">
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
                      borderRadius: 3,
                      fontSize: 10.5,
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
                  <span className="look-tile-title" style={{ color: 'var(--text-primary)' }}>
                    {preset.name}
                  </span>
                  <Plus size={11} color="var(--text-muted)" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: TRANSITIONS (Real Animated Split-Frame Footage Previews!) */}
      {activeTab === 'transitions' && (
        <div className="library-browser-wrap">
          <div className="library-search-bar">
            <div className="library-search-input-wrap">
              <Search size={12} color="var(--text-muted)" />
              <input
                className="library-search-input"
                placeholder="Search transitions…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button onClick={() => setSearchQuery('')} style={{ color: 'var(--text-muted)', display: 'flex' }}>
                  <X size={11} />
                </button>
              )}
            </div>
          </div>

          <div className="asset-grid-2">
            {TRANSITION_PRESETS.filter(
              (tr) => !q || tr.name.toLowerCase().includes(q) || tr.description.toLowerCase().includes(q)
            ).map((tr) => (
              <button
                key={tr.id}
                className="look-tile"
                onClick={() => onApplyTransition(tr.id, tr.duration)}
                title={`${tr.name} — Hover to preview motion, click to apply to active video clip`}
              >
                <div className="trans-stage">
                  <img src={thumbBase} alt="" className="trans-img-a" draggable={false} />
                  <img
                    src="/media/clip-track.jpg"
                    alt=""
                    className={`trans-img-b mode-${tr.id}`}
                    draggable={false}
                  />
                  <div className="trans-split-seam" />
                  <span className="media-duration-badge">{tr.duration}s</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <span className="look-tile-title">{tr.name}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: 50 EFFECTS (Real Live-Graded Optical & Stylized Frame Previews + Category Chips + Live 4K Hover!) */}
      {activeTab === 'effects' && (() => {
        const filteredEffects = EFFECTS_CATALOG.filter(
          (e) => effectGroup === 'all' || e.subGroup === effectGroup
        ).filter((e) => !q || e.label.toLowerCase().includes(q) || e.subGroup.includes(q));

        return (
          <div className="library-browser-wrap" onMouseLeave={() => onHoverEffectPreset(null)}>
            <div className="library-search-bar">
              <div className="library-search-input-wrap">
                <Search size={12} color="var(--text-muted)" />
                <input
                  className="library-search-input"
                  placeholder={`Search ${EFFECTS_CATALOG.length} optical & stylized effects…`}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button onClick={() => setSearchQuery('')} style={{ color: 'var(--text-muted)', display: 'flex' }}>
                    <X size={11} />
                  </button>
                )}
              </div>
              <span style={{ fontSize: 10, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                {filteredEffects.length}
              </span>
            </div>

            <div className="filter-cat-strip">
              {EFFECT_SUBGROUPS.map((g) => (
                <button
                  key={g.id}
                  className={`filter-cat-pill ${effectGroup === g.id ? 'active' : ''}`}
                  onClick={() => setEffectGroup(g.id)}
                >
                  {g.label}
                </button>
              ))}
            </div>

            <div className="asset-grid-3">
              {filteredEffects.map((fx) => (
                <button
                  key={fx.preset}
                  className="look-tile"
                  draggable
                  onDragStart={(e) => setDragPayload(e, { source: 'effect-preset', id: fx.preset })}
                  onMouseEnter={() => onHoverEffectPreset(fx.preset)}
                  onMouseLeave={() => onHoverEffectPreset(null)}
                  onClick={() => {
                    onHoverEffectPreset(null);
                    onAddEffectPreset(fx.preset);
                  }}
                  title={`${fx.label} — Hover to live-preview on 4K canvas, click or drag to apply`}
                >
                  <div className="look-thumb-box">
                    <LookPreviewThumb presetId={fx.preset} sourceUrl={thumbBase} alt={fx.label} />
                    <span className="look-add-dot">
                      <Plus size={11} strokeWidth={2.5} />
                    </span>
                  </div>
                  <span className="look-tile-title">{fx.label}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })()}

      {/* TAB 5: 50 FILTERS & 35mm LUTs (Real Live-Graded Video Frame Previews + Category Chips + Live 4K Hover!) */}
      {activeTab === 'filters' && (() => {
        const filteredFilters = FILTERS_CATALOG.filter(
          (e) => filterGroup === 'all' || e.subGroup === filterGroup
        ).filter((e) => !q || e.label.toLowerCase().includes(q) || e.subGroup.includes(q));

        return (
          <div className="library-browser-wrap" onMouseLeave={() => onHoverEffectPreset(null)}>
            <div className="library-search-bar">
              <div className="library-search-input-wrap">
                <Search size={12} color="var(--text-muted)" />
                <input
                  className="library-search-input"
                  placeholder={`Search ${FILTERS_CATALOG.length} filters & 35mm LUTs…`}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button onClick={() => setSearchQuery('')} style={{ color: 'var(--text-muted)', display: 'flex' }}>
                    <X size={11} />
                  </button>
                )}
              </div>
              <span style={{ fontSize: 10, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                {filteredFilters.length}
              </span>
            </div>

            <div className="filter-cat-strip">
              {FILTER_SUBGROUPS.map((g) => (
                <button
                  key={g.id}
                  className={`filter-cat-pill ${filterGroup === g.id ? 'active' : ''}`}
                  onClick={() => setFilterGroup(g.id)}
                >
                  {g.label}
                </button>
              ))}
            </div>

            <div className="asset-grid-3">
              {filteredFilters.map((fx) => (
                <button
                  key={fx.preset}
                  className="look-tile"
                  draggable
                  onDragStart={(e) => setDragPayload(e, { source: 'filter-preset', id: fx.preset })}
                  onMouseEnter={() => onHoverEffectPreset(fx.preset)}
                  onMouseLeave={() => onHoverEffectPreset(null)}
                  onClick={() => {
                    onHoverEffectPreset(null);
                    onAddEffectPreset(fx.preset);
                  }}
                  title={`${fx.label} — Hover to live-preview on 4K canvas, click or drag to apply`}
                >
                  <div className="look-thumb-box">
                    <LookPreviewThumb presetId={fx.preset} sourceUrl={thumbBase} alt={fx.label} />
                    {fx.badge === '35mm' && <span className="look-corner-tag">35mm</span>}
                    <span className="look-add-dot">
                      <Plus size={11} strokeWidth={2.5} />
                    </span>
                  </div>
                  <span className="look-tile-title">{fx.label}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })()}

      {/* TAB 6: TEMPLATES */}
      {activeTab === 'templates' && (
        <div className="asset-grid-2">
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
              {
                id: 'feature45',
                title: 'Feature Documentary · 45m',
                meta: '16:9 · 4K 60fps · 45:00 Master',
                thumb: '/media/clip-night.jpg',
              },
            ] as const
          ).map((tpl) => (
            <button
              key={tpl.id}
              className="look-tile"
              onClick={() => onLoadTemplate(tpl.id)}
            >
              <div className="look-thumb-box">
                <img
                  src={tpl.thumb}
                  alt={tpl.title}
                  className="media-thumb-img"
                  draggable={false}
                />
              </div>
              <div>
                <div className="look-tile-title" style={{ color: 'var(--text-primary)' }}>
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

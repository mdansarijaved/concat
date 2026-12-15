'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  Film,
  LayoutGrid,
  LayoutTemplate,
  Link2,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Subtitles,
  Trash2,
  Type,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  DragPayload,
  EffectPresetId,
  MediaItem,
  MediaSubCategory,
  TransitionType,
} from '../types/editor';
import { TEXT_PRESETS } from '../data/initialProject';
import { formatShortDuration } from '../utils/timecode';

interface LeftLibraryPanelProps {
  mediaLibrary: MediaItem[];
  activePreviewThumbUrl?: string;
  collapsed: boolean;
  width: number;
  onToggleCollapse: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onTriggerFilePicker: () => void;
  onAddMediaToTimeline: (media: MediaItem) => void;
  onRelinkMedia?: (mediaId: string) => void;
  onRemoveMedia?: (mediaId: string) => void;
  onAddTextPreset: (presetId: string) => void;
  onAutoCaptions: () => void;
  onAddEffectPreset?: (presetId: EffectPresetId) => void;
  onHoverEffectPreset?: (presetId: EffectPresetId | null) => void;
  onApplyTransition?: (type: TransitionType, duration: number) => void;
  onLoadTemplate: (templateId: 'creator' | 'montage' | 'vertical' | 'minimal' | 'feature45') => void;
}

type BrowserTabId = 'media' | 'text' | 'templates';
type SortMode = 'recent' | 'name' | 'duration';
type ViewMode = 'grid' | 'list';

const BROWSER_TABS: { id: BrowserTabId; index: string; label: string; icon: React.ReactNode }[] = [
  { id: 'media', index: '01', label: 'Media', icon: <Film size={12} /> },
  { id: 'text', index: '02', label: 'Titles', icon: <Type size={12} /> },
  { id: 'templates', index: '03', label: 'Templates', icon: <LayoutTemplate size={12} /> },
];

function MediaCardTile({
  item,
  onDragStart,
  onAdd,
  onRelink,
  onRemove,
  onContextMenu,
}: {
  item: MediaItem;
  onDragStart: (e: React.DragEvent) => void;
  onAdd: () => void;
  onRelink?: () => void;
  onRemove?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const [hoverFrac, setHoverFrac] = useState<number | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const scrubVideoRef = useRef<HTMLVideoElement | null>(null);

  const isVideo = item.kind === 'video';
  const hasFilmstrip = Boolean(item.filmstripFrames && item.filmstripFrames.length > 1);
  const canLiveVideoScrub = isVideo && !hasFilmstrip && !item.isDemoStillVideo && Boolean(item.url);

  const resTag = useMemo(() => {
    if (item.kind === 'audio') return 'AUD';
    if (item.kind === 'image') return 'IMG';
    if ((item.width || 0) >= 3800) return '4K';
    if ((item.width || 0) >= 1900) return 'HD';
    return 'VID';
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
      onContextMenu={onContextMenu}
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
              background: '#163324',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '6px 6px',
              gap: 5,
            }}
          >
            <Volume2 size={13} color="#4cd986" />
            <div style={{ display: 'flex', alignItems: 'center', gap: 1.5, width: '100%', height: 18 }}>
              {(item.waveform || []).slice(0, 22).map((amp, i) => (
                <span
                  key={i}
                  style={{
                    flex: 1,
                    height: `${Math.max(18, Math.round(amp * 100))}%`,
                    background: '#4cd986',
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
              borderRadius: 3,
              background: 'var(--fcp-red)',
              border: '1px solid rgba(255, 255, 255, 0.2)',
              color: '#ffffff',
              fontSize: 9,
              fontWeight: 700,
              cursor: 'pointer',
            }}
            title="Click to relink offline source file"
          >
            <Link2 size={9} />
            <span>Offline</span>
          </button>
        )}

        <span className="media-duration-badge">{badgeTime}</span>
        <button
          className="media-add-hover"
          title="Append to Timeline at Playhead"
          onClick={(e) => {
            e.stopPropagation();
            onAdd();
          }}
        >
          <Plus size={12} strokeWidth={2.5} />
        </button>
      </div>
      <div className="media-card-meta">
        <div className="media-filename">{item.name}</div>
        {onRemove && (
          <button
            type="button"
            className="media-remove-btn"
            title="Remove clip from Media Library"
            aria-label={`Remove ${item.name}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
          >
            <Trash2 size={11} />
          </button>
        )}
      </div>
    </div>
  );
}

function MediaListRow({
  item,
  onDragStart,
  onAdd,
  onRelink,
  onRemove,
  onContextMenu,
}: {
  item: MediaItem;
  onDragStart: (e: React.DragEvent) => void;
  onAdd: () => void;
  onRelink?: () => void;
  onRemove?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const resTag =
    item.kind === 'audio'
      ? 'AUD'
      : item.kind === 'image'
      ? 'IMG'
      : (item.width || 0) >= 3800
      ? '4K'
      : (item.width || 0) >= 1900
      ? 'HD'
      : 'VID';

  return (
    <div
      className="media-list-row"
      draggable={!item.offline}
      onDragStart={onDragStart}
      onDoubleClick={item.offline && onRelink ? onRelink : onAdd}
      onContextMenu={onContextMenu}
      title={`${item.name} — Drag to timeline or double-click to add`}
    >
      <div
        style={{
          width: 44,
          height: 25,
          borderRadius: 4,
          background: '#141416',
          border: '1px solid var(--border-card)',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {item.kind === 'audio' ? (
          <Volume2 size={11} color="#4cd986" />
        ) : (
          <img
            src={item.thumbnailUrl || item.url}
            alt={item.name}
            draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        )}
      </div>

      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span className="media-filename">{item.name}</span>
        {item.offline && (
          <span style={{ fontSize: 9, color: 'var(--fcp-red)', fontWeight: 600 }}>
            Offline · Click to relink
          </span>
        )}
      </div>

      <span className="spec-chip" style={{ justifyContent: 'center', padding: '1px 3px' }}>
        {resTag}
      </span>

      <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--ink-secondary)', textAlign: 'right' }}>
        {formatShortDuration(item.duration)}
      </span>

      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 22, height: 22 }}
          title="Add to Timeline"
          onClick={(e) => {
            e.stopPropagation();
            if (item.offline && onRelink) onRelink();
            else onAdd();
          }}
        >
          <Plus size={11.5} color="var(--fcp-blue-bright)" />
        </button>
        {onRemove && (
          <button
            type="button"
            className="media-remove-btn"
            style={{ width: 22, height: 22 }}
            title="Remove clip from Media Library"
            aria-label={`Remove ${item.name}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
          >
            <Trash2 size={11.5} />
          </button>
        )}
      </div>
    </div>
  );
}

export function LeftLibraryPanel({
  mediaLibrary,
  collapsed,
  width,
  onToggleCollapse,
  onImportFiles,
  onTriggerFilePicker,
  onAddMediaToTimeline,
  onRelinkMedia,
  onRemoveMedia,
  onAddTextPreset,
  onAutoCaptions,
  onHoverEffectPreset,
  onLoadTemplate,
}: LeftLibraryPanelProps) {
  const [activeTab, setActiveTab] = useState<BrowserTabId>('media');
  const [subCategory, setSubCategory] = useState<MediaSubCategory>('all');
  const [mediaGroupOpen, setMediaGroupOpen] = useState(true);
  const [generatedGroupOpen, setGeneratedGroupOpen] = useState(true);
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [mediaContextMenu, setMediaContextMenu] = useState<{
    x: number;
    y: number;
    item: MediaItem;
  } | null>(null);

  useEffect(() => {
    if (!mediaContextMenu) return;
    const close = () => setMediaContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [mediaContextMenu]);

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

  if (collapsed) {
    return (
      <aside className="studio-panel left-panel collapsed">
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '8px 4px',
            gap: 6,
            background: 'var(--bg-rail)',
            height: '100%',
          }}
        >
          <button className="icon-btn" title="Expand Browser" onClick={onToggleCollapse}>
            <PanelLeftOpen size={14} />
          </button>
          <div style={{ width: 22, height: 1, background: 'var(--rule-hairline)' }} />
          {BROWSER_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`icon-btn ${activeTab === tab.id ? 'active' : ''}`}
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
      {/* FCP 3-Tab Browser Rail: MEDIA · TITLES · PRESETS */}
      <div className="left-tabs-header">
        <div className="left-tabs-group">
          {BROWSER_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`left-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(tab.id);
                setSearchQuery('');
                onHoverEffectPreset?.(null);
              }}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          className="icon-btn"
          style={{ width: 24, height: 24, alignSelf: 'center', flexShrink: 0 }}
          title="Collapse Browser"
          onClick={onToggleCollapse}
        >
          <PanelLeftClose size={13.5} />
        </button>
      </div>

      {/* TAB 01: FCP MEDIA LIBRARIES & EVENTS */}
      {activeTab === 'media' && (
        <div className="media-body">
          <nav className="media-sidebar" aria-label="Media libraries">
            <div>
              <button className="sidebar-group-btn" onClick={() => setMediaGroupOpen((v) => !v)}>
                {mediaGroupOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>Library</span>
              </button>
              {mediaGroupOpen && (
                <div className="sidebar-nav-list">
                  {(
                    [
                      ['all', 'All Clips', counts.all],
                      ['video', 'Video', counts.video],
                      ['audio', 'Audio', counts.audio],
                      ['images', 'Stills', counts.images],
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
                <span>Smart Bins</span>
              </button>
              {generatedGroupOpen && (
                <div className="sidebar-nav-list">
                  {(
                    [
                      ['speech', 'Speech', counts.speech],
                      ['processed', 'Cutouts', counts.processed],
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
              <div className="media-toolbar-row">
                <button className="import-btn" onClick={onTriggerFilePicker} title="Import Media (⌘I)">
                  <Upload size={11.5} />
                  <span>Import</span>
                </button>

                {/* FCP Filmstrip Grid vs List Toggle */}
                <div
                  style={{
                    display: 'inline-flex',
                    border: '1px solid var(--border-card)',
                    borderRadius: 5,
                    background: 'var(--bg-secondary)',
                    overflow: 'hidden',
                    flexShrink: 0,
                  }}
                >
                  <button
                    style={{
                      width: 24,
                      height: 24,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: viewMode === 'grid' ? 'var(--fcp-blue)' : 'transparent',
                      color: viewMode === 'grid' ? '#ffffff' : 'var(--ink-muted)',
                    }}
                    title="Filmstrip Grid View"
                    onClick={() => setViewMode('grid')}
                  >
                    <LayoutGrid size={11.5} />
                  </button>
                  <button
                    style={{
                      width: 24,
                      height: 24,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderLeft: '1px solid var(--rule-hairline)',
                      background: viewMode === 'list' ? 'var(--fcp-blue)' : 'transparent',
                      color: viewMode === 'list' ? '#ffffff' : 'var(--ink-muted)',
                    }}
                    title="Compact List View"
                    onClick={() => setViewMode('list')}
                  >
                    <List size={11.5} />
                  </button>
                </div>

                <div style={{ position: 'relative', flexShrink: 0 }}>
                  <button
                    className="sort-pill-btn"
                    title="Sort Media"
                    onClick={() => setSortMenuOpen((v) => !v)}
                  >
                    <Clock size={11} />
                    <ChevronDown size={10} />
                  </button>
                  {sortMenuOpen && (
                    <div className="dropdown-menu align-right" style={{ minWidth: 144 }}>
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
                            <span style={{ fontSize: 11, fontWeight: 700 }}>✓</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="media-search-compact">
                <Search size={11.5} color="var(--ink-muted)" />
                <input
                  className="library-search-input"
                  placeholder="Search media…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    style={{ color: 'var(--ink-muted)', display: 'flex' }}
                  >
                    <X size={10} />
                  </button>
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
                  borderRadius: 6,
                  background: 'rgba(255, 69, 58, 0.14)',
                  border: '1px solid var(--fcp-red)',
                  fontSize: 10.5,
                  color: 'var(--ink-primary)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                  <AlertTriangle size={12} color="var(--fcp-red)" style={{ flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {offlineItems.length} Offline File{offlineItems.length > 1 ? 's' : ''}
                  </span>
                </span>
                {onRelinkMedia && (
                  <button
                    type="button"
                    onClick={() => onRelinkMedia(offlineItems[0].id)}
                    style={{
                      flexShrink: 0,
                      padding: '2px 8px',
                      borderRadius: 4,
                      background: 'var(--fcp-red)',
                      color: '#ffffff',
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
                  gap: 9,
                  color: 'var(--ink-muted)',
                  textAlign: 'center',
                  padding: 18,
                  borderRadius: 6,
                  background: 'var(--bg-secondary)',
                  border: '1px dashed var(--border-card)',
                }}
              >
                <Film size={24} color="var(--ink-muted)" />
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: 'var(--ink-secondary)',
                  }}
                >
                  Drop video, audio, or still files here
                </div>
                <button
                  style={{
                    color: '#ffffff',
                    fontSize: 11,
                    fontWeight: 500,
                    borderRadius: 5,
                    padding: '5px 11px',
                    background: 'var(--fcp-blue)',
                  }}
                  onClick={onTriggerFilePicker}
                >
                  Import Media…
                </button>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="media-grid">
                {filteredMedia.map((item) => (
                  <MediaCardTile
                    key={item.id}
                    item={item}
                    onDragStart={(e) => setDragPayload(e, { source: 'media', id: item.id })}
                    onAdd={() => onAddMediaToTimeline(item)}
                    onRelink={onRelinkMedia ? () => onRelinkMedia(item.id) : undefined}
                    onRemove={onRemoveMedia ? () => onRemoveMedia(item.id) : undefined}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMediaContextMenu({ x: e.clientX, y: e.clientY, item });
                    }}
                  />
                ))}
              </div>
            ) : (
              <div className="media-list-table">
                {filteredMedia.map((item) => (
                  <MediaListRow
                    key={item.id}
                    item={item}
                    onDragStart={(e) => setDragPayload(e, { source: 'media', id: item.id })}
                    onAdd={() => onAddMediaToTimeline(item)}
                    onRelink={onRelinkMedia ? () => onRelinkMedia(item.id) : undefined}
                    onRemove={onRemoveMedia ? () => onRemoveMedia(item.id) : undefined}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMediaContextMenu({ x: e.clientX, y: e.clientY, item });
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 02: FCP TITLES & AI AUTO-CAPTIONS */}
      {activeTab === 'text' && (
        <div className="library-browser-wrap">
          <div style={{ padding: '8px 8px 4px' }}>
            <button className="studio-action-row" onClick={onAutoCaptions}>
              <Subtitles size={15} color="var(--fcp-blue-bright)" />
              <div style={{ textAlign: 'left', flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ink-primary)',
                  }}
                >
                  AI Whisper Auto-Captions
                </div>
                <div style={{ fontSize: 10, color: 'var(--ink-muted)' }}>
                  On-device speech-to-text · SRT / VTT
                </div>
              </div>
              <Plus size={13} color="var(--fcp-blue-bright)" />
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
                  <span className="look-tile-title" style={{ color: 'var(--ink-primary)' }}>
                    {preset.name}
                  </span>
                  <Plus size={11} color="var(--ink-muted)" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* TAB 03: STARTER SEQUENCE TEMPLATES */}
      {activeTab === 'templates' && (
        <div className="library-browser-wrap">
          <div className="asset-grid-2">
            {(
              [
                {
                  id: 'creator',
                  idx: '01',
                  title: 'Creator Vlog + Captions',
                  meta: '16:9 · 4K · VIVID',
                  thumb: '/media/clip-creator.jpg',
                },
                {
                  id: 'montage',
                  idx: '02',
                  title: 'Outdoor Action Montage',
                  meta: '16:9 · 3 CLIPS · FILM',
                  thumb: '/media/clip-track.jpg',
                },
                {
                  id: 'vertical',
                  idx: '03',
                  title: 'Social Vertical Reel',
                  meta: '9:16 · 1080×1920',
                  thumb: '/media/clip-cove.jpg',
                },
                {
                  id: 'minimal',
                  idx: '04',
                  title: 'Editorial Promo',
                  meta: '16:9 · SERIF · GLOW',
                  thumb: '/media/clip-tulips.jpg',
                },
                {
                  id: 'feature45',
                  idx: '05',
                  title: 'Feature Doc · 45m',
                  meta: '16:9 · 4K 60FPS · 45:00',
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
                  <span className="look-corner-tag">{tpl.idx}</span>
                </div>
                <div style={{ width: '100%' }}>
                  <div className="look-tile-title" style={{ color: 'var(--ink-primary)' }}>
                    {tpl.title}
                  </div>
                  <div style={{ fontSize: 9, color: 'var(--ink-muted)', letterSpacing: '0.04em' }}>
                    {tpl.meta}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {mediaContextMenu && (
        <div
          className="context-menu"
          style={{
            left: Math.min(mediaContextMenu.x, window.innerWidth - 200),
            top: Math.min(mediaContextMenu.y, window.innerHeight - 130),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {mediaContextMenu.item.offline && onRelinkMedia ? (
            <button
              className="dropdown-item"
              onClick={() => {
                onRelinkMedia(mediaContextMenu.item.id);
                setMediaContextMenu(null);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Link2 size={12} />
                Relink Offline File…
              </span>
            </button>
          ) : (
            <button
              className="dropdown-item"
              onClick={() => {
                onAddMediaToTimeline(mediaContextMenu.item);
                setMediaContextMenu(null);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Plus size={12} />
                Add to Timeline
              </span>
            </button>
          )}
          {onRemoveMedia && (
            <>
              <div className="dropdown-divider" />
              <button
                className="dropdown-item danger"
                onClick={() => {
                  onRemoveMedia(mediaContextMenu.item.id);
                  setMediaContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Trash2 size={12} />
                  Remove from Library
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

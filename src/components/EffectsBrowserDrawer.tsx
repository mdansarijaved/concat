'use client';

import React, { useMemo, useState } from 'react';
import { Aperture, Blend, Search, Sliders, X } from 'lucide-react';
import { DragPayload, EffectPresetId, TransitionType } from '../types/editor';
import {
  EFFECTS_CATALOG,
  EFFECT_SUBGROUPS,
  EffectSubGroup,
  FILTERS_CATALOG,
  FILTER_SUBGROUPS,
  FilterSubGroup,
  TRANSITION_PRESETS,
} from '../data/initialProject';
import { LookPreviewThumb } from './LookPreviewThumb';

export type EffectsDrawerTab = 'effects' | 'filters' | 'transitions';

interface EffectsBrowserDrawerProps {
  activeTab: EffectsDrawerTab;
  onChangeTab: (tab: EffectsDrawerTab) => void;
  onClose: () => void;
  width: number;
  activePreviewThumbUrl: string;
  onAddEffectPreset: (presetId: EffectPresetId) => void;
  onHoverEffectPreset: (presetId: EffectPresetId | null) => void;
  onApplyTransition: (type: TransitionType, duration: number) => void;
}

const DRAWER_TABS: { id: EffectsDrawerTab; label: string; count: number; icon: React.ReactNode }[] = [
  { id: 'effects', label: 'Effects', count: EFFECTS_CATALOG.length, icon: <Aperture size={11.5} /> },
  { id: 'filters', label: 'LUTs', count: FILTERS_CATALOG.length, icon: <Sliders size={11.5} /> },
  { id: 'transitions', label: 'Transitions', count: TRANSITION_PRESETS.length, icon: <Blend size={11.5} /> },
];

function TransitionGlyph({ id }: { id: TransitionType }) {
  switch (id) {
    case 'cross-dissolve':
      return (
        <svg viewBox="0 0 64 28" width="54" height="24" fill="none">
          <rect x="4" y="4" width="28" height="20" rx="2" stroke="#64b5ff" strokeWidth="1.2" fill="rgba(10,132,255,0.14)" />
          <rect x="32" y="4" width="28" height="20" rx="2" stroke="#409cff" strokeWidth="1.2" fill="rgba(64,156,255,0.22)" />
          <line x1="20" y1="24" x2="44" y2="4" stroke="#ffffff" strokeWidth="1.4" />
          <line x1="20" y1="4" x2="44" y2="24" stroke="#409cff" strokeWidth="1.4" />
        </svg>
      );
    case 'dip-black':
      return (
        <svg viewBox="0 0 64 28" width="54" height="24" fill="none">
          <rect x="4" y="4" width="56" height="20" rx="2" stroke="#3a3a3e" strokeWidth="1.2" fill="#141416" />
          <path d="M4 24 L26 24 L32 6 L38 24 L60 24" stroke="#409cff" strokeWidth="1.5" />
          <rect x="28" y="18" width="8" height="6" fill="#64b5ff" opacity="0.3" />
        </svg>
      );
    case 'slide-left':
      return (
        <svg viewBox="0 0 64 28" width="54" height="24" fill="none">
          <rect x="4" y="4" width="24" height="20" rx="2" stroke="#6c6c73" strokeWidth="1.2" />
          <rect x="30" y="4" width="30" height="20" rx="2" stroke="#409cff" strokeWidth="1.2" fill="rgba(10,132,255,0.2)" />
          <path d="M48 14 H22 M27 9 L22 14 L27 19" stroke="#ffffff" strokeWidth="1.5" />
        </svg>
      );
    case 'zoom-in':
      return (
        <svg viewBox="0 0 64 28" width="54" height="24" fill="none">
          <rect x="8" y="4" width="48" height="20" rx="2" stroke="#6c6c73" strokeWidth="1" strokeDasharray="3 2" />
          <rect x="20" y="8" width="24" height="12" rx="2" stroke="#409cff" strokeWidth="1.5" fill="rgba(10,132,255,0.2)" />
          <path d="M12 7 L19 10 M52 7 L45 10 M12 21 L19 18 M52 21 L45 18" stroke="#ffffff" strokeWidth="1.2" />
        </svg>
      );
    case 'wipe-right':
      return (
        <svg viewBox="0 0 64 28" width="54" height="24" fill="none">
          <rect x="4" y="4" width="56" height="20" rx="2" stroke="#6c6c73" strokeWidth="1.2" />
          <polygon points="4,4 38,4 28,24 4,24" fill="rgba(10,132,255,0.34)" />
          <line x1="38" y1="4" x2="28" y2="24" stroke="#ffffff" strokeWidth="1.8" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 64 28" width="54" height="24" fill="none">
          <rect x="6" y="5" width="52" height="18" rx="2" stroke="#64b5ff" strokeWidth="1.1" opacity="0.45" />
          <rect x="14" y="7" width="36" height="14" rx="2" stroke="#64b5ff" strokeWidth="1.2" opacity="0.72" />
          <rect x="22" y="9" width="20" height="10" rx="2" stroke="#409cff" strokeWidth="1.5" fill="rgba(10,132,255,0.22)" />
        </svg>
      );
  }
}

export function EffectsBrowserDrawer({
  activeTab,
  onChangeTab,
  onClose,
  width,
  activePreviewThumbUrl,
  onAddEffectPreset,
  onHoverEffectPreset,
  onApplyTransition,
}: EffectsBrowserDrawerProps) {
  const [search, setSearch] = useState('');
  const [effectSub, setEffectSub] = useState<'all' | EffectSubGroup>('all');
  const [filterSub, setFilterSub] = useState<'all' | FilterSubGroup>('all');

  const filteredEffects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return EFFECTS_CATALOG.filter((fx) => {
      if (effectSub !== 'all' && fx.subGroup !== effectSub) return false;
      if (!q) return true;
      return (
        fx.label.toLowerCase().includes(q) ||
        fx.badge.toLowerCase().includes(q) ||
        fx.subGroup.toLowerCase().includes(q)
      );
    });
  }, [effectSub, search]);

  const filteredFilters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return FILTERS_CATALOG.filter((flt) => {
      if (filterSub !== 'all' && flt.subGroup !== filterSub) return false;
      if (!q) return true;
      return (
        flt.label.toLowerCase().includes(q) ||
        flt.badge.toLowerCase().includes(q) ||
        flt.subGroup.toLowerCase().includes(q)
      );
    });
  }, [filterSub, search]);

  const startDrag = (e: React.DragEvent, payload: DragPayload) => {
    e.dataTransfer.setData('application/x-concat-item', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <aside
      className="effects-drawer-panel"
      style={{ width }}
      onMouseLeave={() => onHoverEffectPreset(null)}
    >
      {/* Drawer Tab Rail */}
      <div className="left-tabs-header">
        <div className="left-tabs-list">
          {DRAWER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`left-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => {
                onChangeTab(tab.id);
                setSearch('');
              }}
              style={{ padding: '0 7px' }}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="collapse-btn"
          title="Close Effects Browser (⌘5)"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      {/* Search + Category Controls for FX / LUTs */}
      {(activeTab === 'effects' || activeTab === 'filters') && (
        <div style={{ padding: '8px 10px 6px', borderBottom: '1px solid var(--rule-hairline)', display: 'flex', flexDirection: 'column', gap: 6, background: 'var(--bg-secondary)' }}>
          <div className="search-input-wrap">
            <Search size={11.5} color="var(--ink-muted)" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={activeTab === 'effects' ? 'Filter 50 GPU effects…' : 'Filter 50 35mm LUTs…'}
              className="search-input"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} style={{ color: 'var(--ink-muted)' }}>
                <X size={11} />
              </button>
            )}
          </div>

          <div className="filter-cat-strip">
            {(activeTab === 'effects' ? EFFECT_SUBGROUPS : FILTER_SUBGROUPS).map((g) => {
              const isAct = activeTab === 'effects' ? effectSub === g.id : filterSub === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  className={`filter-cat-pill ${isAct ? 'active' : ''}`}
                  onClick={() => {
                    if (activeTab === 'effects') {
                      setEffectSub(g.id as 'all' | EffectSubGroup);
                    } else {
                      setFilterSub(g.id as 'all' | FilterSubGroup);
                    }
                  }}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Drawer Content Grid */}
      <div className="left-scroll-body" style={{ padding: '8px 10px 14px' }}>
        {activeTab === 'effects' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7 }}>
              <span className="section-caption">
                Hover to preview · Click or drag
              </span>
              <span className="spec-chip">{filteredEffects.length} Effects</span>
            </div>
            <div className="asset-grid-2">
              {filteredEffects.map((fx) => (
                <div
                  key={fx.preset}
                  className="media-card"
                  draggable
                  title={`${fx.label} — Hover to live-preview on 4K canvas, click or drag to timeline`}
                  onDragStart={(e) =>
                    startDrag(e, { source: 'effect-preset', id: fx.preset })
                  }
                  onMouseEnter={() => onHoverEffectPreset(fx.preset)}
                  onMouseLeave={() => onHoverEffectPreset(null)}
                  onClick={() => onAddEffectPreset(fx.preset)}
                >
                  <div className="media-thumb-box" style={{ aspectRatio: '16 / 10' }}>
                    <LookPreviewThumb
                      presetId={fx.preset}
                      sourceUrl={activePreviewThumbUrl}
                      alt={fx.label}
                    />
                    <span className="media-badge">{fx.badge}</span>
                  </div>
                  <div className="media-name-line" title={fx.label}>
                    {fx.label}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {activeTab === 'filters' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7 }}>
              <span className="section-caption">
                35mm Film &amp; Cinema LUTs
              </span>
              <span className="spec-chip">{filteredFilters.length} LUTs</span>
            </div>
            <div className="asset-grid-2">
              {filteredFilters.map((flt) => (
                <div
                  key={flt.preset}
                  className="media-card"
                  draggable
                  title={`${flt.label} — Hover to live-preview on 4K canvas, click or drag to timeline`}
                  onDragStart={(e) =>
                    startDrag(e, { source: 'filter-preset', id: flt.preset })
                  }
                  onMouseEnter={() => onHoverEffectPreset(flt.preset)}
                  onMouseLeave={() => onHoverEffectPreset(null)}
                  onClick={() => onAddEffectPreset(flt.preset)}
                >
                  <div className="media-thumb-box" style={{ aspectRatio: '16 / 10' }}>
                    <LookPreviewThumb
                      presetId={flt.preset}
                      sourceUrl={activePreviewThumbUrl}
                      alt={flt.label}
                    />
                    <span className="media-badge">{flt.badge}</span>
                  </div>
                  <div className="media-name-line" title={flt.label}>
                    {flt.label}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {activeTab === 'transitions' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="section-caption">
                GPU Clip Transitions
              </span>
              <span className="spec-chip">1-Click Apply</span>
            </div>
            <div className="asset-grid-2">
              {TRANSITION_PRESETS.map((tr) => (
                <button
                  key={tr.id}
                  type="button"
                  draggable
                  className="text-specimen-card"
                  onDragStart={(e) => startDrag(e, { source: 'transition-preset', id: tr.id })}
                  onClick={() => onApplyTransition(tr.id, tr.duration)}
                  title={`Apply ${tr.name} (${tr.duration}s) to selected clip or drag to timeline`}
                >
                  <div className="text-specimen-preview" style={{ height: 42 }}>
                    <TransitionGlyph id={tr.id} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                    <span style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ink-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {tr.name}
                    </span>
                    <span className="spec-chip">{tr.duration}s</span>
                  </div>
                  <span style={{ fontSize: 8.5, color: 'var(--ink-muted)', lineHeight: 1.3 }}>
                    {tr.description}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

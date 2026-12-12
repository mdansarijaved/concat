'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Command,
  FolderOpen,
  History,
  LayoutGrid,
  Save,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import type { HistoryLogEntry } from '../hooks/useEditorStore';

interface TopBarProps {
  projectName: string;
  saveStatus: 'saved' | 'saving' | 'error';
  lastSavedAt?: number | null;
  projectCount?: number;
  fps: number;
  snapping: boolean;
  safeGuides: boolean;
  canUndo: boolean;
  canRedo: boolean;
  historyEntries: HistoryLogEntry[];
  onJumpToHistory: (index: number) => void;
  hasSelection: boolean;
  showLeftPanel: boolean;
  showInspector: boolean;
  onRenameProject: (name: string) => void;
  onSaveNow: () => void;
  onOpenProjects: () => void;
  onNewProject: () => void;
  onImportClick: () => void;
  onNewSequence: () => void;
  onResetProject: () => void;
  onOpenExport: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onToggleSafeGuides: () => void;
  onToggleSnapping: () => void;
  onToggleLeftPanel: () => void;
  onToggleInspector: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitTimeline: () => void;
  onChangeFps: (fps: number) => void;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
  onExportProjectJson: () => void;
  onImportProjectJson: () => void;
}

type OpenMenu = 'file' | 'edit' | 'view' | 'history' | 'layout' | 'settings' | null;

export function TopBar({
  projectName,
  saveStatus,
  lastSavedAt,
  projectCount,
  fps,
  snapping,
  safeGuides,
  canUndo,
  canRedo,
  historyEntries,
  onJumpToHistory,
  hasSelection,
  showLeftPanel,
  showInspector,
  onRenameProject,
  onSaveNow,
  onOpenProjects,
  onNewProject,
  onImportClick,
  onNewSequence,
  onResetProject,
  onOpenExport,
  onUndo,
  onRedo,
  onSplit,
  onDuplicate,
  onDelete,
  onToggleSafeGuides,
  onToggleSnapping,
  onToggleLeftPanel,
  onToggleInspector,
  onZoomIn,
  onZoomOut,
  onFitTimeline,
  onChangeFps,
  onOpenCommandPalette,
  onOpenShortcuts,
  onExportProjectJson,
  onImportProjectJson,
}: TopBarProps) {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(projectName);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraftTitle(projectName);
  }, [projectName]);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  const commitTitle = () => {
    setEditingTitle(false);
    onRenameProject(draftTitle);
  };

  return (
    <header className="top-bar" ref={barRef}>
      {/* Left: Real Web Brand Mark (NO fake macOS traffic lights!) & File / Edit / View */}
      <div className="top-bar-left">
        <div className="brand-mark" aria-label="Concat Studio">
          <span className="brand-icon-box" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <rect x="2" y="3" width="5" height="10" rx="1.2" fill="currentColor" />
              <rect x="9" y="3" width="5" height="6" rx="1.2" fill="currentColor" opacity="0.55" />
              <rect x="9" y="10.5" width="5" height="2.5" rx="0.8" fill="#e64b3c" />
            </svg>
          </span>
          <span>Concat</span>
        </div>

        <div className="header-divider" />

        <nav className="menu-bar" aria-label="Editor menu">
          <div style={{ position: 'relative' }}>
            <button
              className={`menu-trigger ${openMenu === 'file' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
            >
              File
            </button>
            {openMenu === 'file' && (
              <div className="dropdown-menu">
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onOpenProjects(); }}>
                  <span>Projects Hub…</span>
                  <span className="dropdown-shortcut">⌘O</span>
                </button>
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onNewProject(); }}>
                  <span>New Blank Project</span>
                </button>
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onSaveNow(); }}>
                  <span>Save Project Now</span>
                  <span className="dropdown-shortcut">⌘S</span>
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onImportClick(); }}>
                  <span>Import Media…</span>
                  <span className="dropdown-shortcut">⌘I</span>
                </button>
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onNewSequence(); }}>
                  <span>New Timeline Sequence</span>
                  <span className="dropdown-shortcut">⌘N</span>
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onExportProjectJson(); }}>
                  <span>Export Project File (.json)</span>
                </button>
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onImportProjectJson(); }}>
                  <span>Import Project File…</span>
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onOpenExport(); }}>
                  <span>Export Video…</span>
                  <span className="dropdown-shortcut">⌘E</span>
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item danger" onClick={() => { setOpenMenu(null); onResetProject(); }}>
                  <span>Reset Demo Project</span>
                </button>
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button
              className={`menu-trigger ${openMenu === 'edit' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'edit' ? null : 'edit')}
            >
              Edit
            </button>
            {openMenu === 'edit' && (
              <div className="dropdown-menu">
                <button className="dropdown-item" disabled={!canUndo} onClick={() => { setOpenMenu(null); onUndo(); }}>
                  <span>Undo</span>
                  <span className="dropdown-shortcut">⌘Z</span>
                </button>
                <button className="dropdown-item" disabled={!canRedo} onClick={() => { setOpenMenu(null); onRedo(); }}>
                  <span>Redo</span>
                  <span className="dropdown-shortcut">⇧⌘Z</span>
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onSplit(); }}>
                  <span>Split at Playhead</span>
                  <span className="dropdown-shortcut">⌘B</span>
                </button>
                <button className="dropdown-item" disabled={!hasSelection} onClick={() => { setOpenMenu(null); onDuplicate(); }}>
                  <span>Duplicate Clip</span>
                  <span className="dropdown-shortcut">⌘D</span>
                </button>
                <button className="dropdown-item danger" disabled={!hasSelection} onClick={() => { setOpenMenu(null); onDelete(); }}>
                  <span>Delete Selected</span>
                  <span className="dropdown-shortcut">⌫</span>
                </button>
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button
              className={`menu-trigger ${openMenu === 'view' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
            >
              View
            </button>
            {openMenu === 'view' && (
              <div className="dropdown-menu">
                <button className="dropdown-item" onClick={() => { onZoomIn(); setOpenMenu(null); }}>
                  <span>Zoom In Timeline</span>
                  <span className="dropdown-shortcut">+</span>
                </button>
                <button className="dropdown-item" onClick={() => { onZoomOut(); setOpenMenu(null); }}>
                  <span>Zoom Out Timeline</span>
                  <span className="dropdown-shortcut">-</span>
                </button>
                <button className="dropdown-item" onClick={() => { onFitTimeline(); setOpenMenu(null); }}>
                  <span>Fit Timeline to View</span>
                  <span className="dropdown-shortcut">⇧Z</span>
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item" onClick={() => { onToggleSafeGuides(); setOpenMenu(null); }}>
                  <span>Title Safe Guides</span>
                  {safeGuides && <Check size={13} color="#f26353" />}
                </button>
                <button className="dropdown-item" onClick={() => { onToggleSnapping(); setOpenMenu(null); }}>
                  <span>Magnetic Snapping</span>
                  {snapping && <Check size={13} color="#f26353" />}
                </button>
                <div className="dropdown-divider" />
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onOpenCommandPalette(); }}>
                  <span>Command Palette…</span>
                  <span className="dropdown-shortcut">⌘K</span>
                </button>
                <button className="dropdown-item" onClick={() => { setOpenMenu(null); onOpenShortcuts(); }}>
                  <span>Keyboard Shortcuts</span>
                  <span className="dropdown-shortcut">?</span>
                </button>
              </div>
            )}
          </div>
        </nav>
      </div>

      {/* Center: Projects Switcher + Inline Editable Project Title + Live Vault Save Status */}
      <div className="top-bar-center">
        <button
          className="compact-select-btn"
          style={{ height: 22, padding: '0 8px', gap: 5, fontSize: 11 }}
          title="Open Projects Hub (⌘O)"
          onClick={onOpenProjects}
        >
          <FolderOpen size={11.5} color="#f26353" />
          <span>Projects{projectCount && projectCount > 1 ? ` (${projectCount})` : ''}</span>
        </button>

        {editingTitle ? (
          <input
            className="project-title-input"
            value={draftTitle}
            autoFocus
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTitle();
              if (e.key === 'Escape') {
                setDraftTitle(projectName);
                setEditingTitle(false);
              }
            }}
          />
        ) : (
          <button
            className="project-title-btn"
            title="Click to rename project"
            onClick={() => setEditingTitle(true)}
          >
            {projectName}
          </button>
        )}

        <button
          type="button"
          className="project-status"
          onClick={onSaveNow}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            cursor: 'pointer',
            color:
              saveStatus === 'error'
                ? '#fca5a5'
                : saveStatus === 'saving'
                ? '#fcd34d'
                : 'var(--text-muted)',
          }}
          title={
            saveStatus === 'error'
              ? 'Browser storage quota error — click to retry saving'
              : lastSavedAt
              ? `Saved to browser vault at ${new Date(lastSavedAt).toLocaleTimeString()} — click or press ⌘S to save now`
              : 'Auto-saved to browser vault — click or press ⌘S to save now'
          }
        >
          <Save size={10} />
          <span>
            {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'error' ? 'Save Failed' : 'Saved'}
          </span>
        </button>
      </div>

      {/* Right: Quick Search ⌘K, Photoshop History Stack, Layout, Settings, Clean White Export CTA */}
      <div className="top-bar-right">
        <button
          className="cmd-trigger-btn"
          title="Command Palette (⌘K)"
          onClick={onOpenCommandPalette}
        >
          <Command size={11} />
          <span>K</span>
        </button>

        <div style={{ position: 'relative' }}>
          <button
            className={`icon-btn ${openMenu === 'history' ? 'active' : ''}`}
            title={`Edit History (${historyEntries.length} states)`}
            onClick={() => setOpenMenu(openMenu === 'history' ? null : 'history')}
          >
            <History size={14.5} />
          </button>
          {openMenu === 'history' && (
            <div
              className="dropdown-menu align-right"
              style={{ width: 256, maxHeight: 320, display: 'flex', flexDirection: 'column', padding: 0 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderBottom: '1px solid var(--border-subtle)',
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                }}
              >
                <span>History Stack</span>
                <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 500 }}>
                  {historyEntries.length} {historyEntries.length === 1 ? 'step' : 'steps'}
                </span>
              </div>
              <div style={{ overflowY: 'auto', padding: 4, display: 'flex', flexDirection: 'column', gap: 1 }}>
                {historyEntries.map((entry) => {
                  const timeStr = new Date(entry.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  });
                  return (
                    <button
                      key={`${entry.id}-${entry.index}`}
                      className="dropdown-item"
                      style={{
                        opacity: entry.isFuture ? 0.48 : 1,
                        background: entry.isCurrent ? '#232328' : undefined,
                        color: entry.isCurrent ? '#f2f2f5' : undefined,
                        padding: '5px 8px',
                      }}
                      onClick={() => {
                        onJumpToHistory(entry.index);
                        setOpenMenu(null);
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            flexShrink: 0,
                            background: entry.isCurrent
                              ? '#f26353'
                              : entry.isFuture
                              ? 'rgba(255,255,255,0.2)'
                              : 'rgba(255,255,255,0.45)',
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {entry.label}
                        </span>
                      </span>
                      <span className="dropdown-shortcut" style={{ fontSize: 9.5 }}>
                        {timeStr}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div style={{ position: 'relative' }}>
          <button
            className={`icon-btn ${openMenu === 'layout' ? 'active' : ''}`}
            title="Workspace Panels"
            onClick={() => setOpenMenu(openMenu === 'layout' ? null : 'layout')}
          >
            <LayoutGrid size={15} />
          </button>
          {openMenu === 'layout' && (
            <div className="dropdown-menu align-right">
              <button className="dropdown-item" onClick={() => { onToggleLeftPanel(); setOpenMenu(null); }}>
                <span>Media Library Panel</span>
                {showLeftPanel && <Check size={13} color="#f26353" />}
              </button>
              <button className="dropdown-item" onClick={() => { onToggleInspector(); setOpenMenu(null); }}>
                <span>Inspector Panel</span>
                {showInspector && <Check size={13} color="#f26353" />}
              </button>
              <button className="dropdown-item" onClick={() => { onToggleSafeGuides(); setOpenMenu(null); }}>
                <span>Preview Safe Guides</span>
                {safeGuides && <Check size={13} color="#f26353" />}
              </button>
            </div>
          )}
        </div>

        <div style={{ position: 'relative' }}>
          <button
            className={`icon-btn ${openMenu === 'settings' ? 'active' : ''}`}
            title="Sequence Settings"
            onClick={() => setOpenMenu(openMenu === 'settings' ? null : 'settings')}
          >
            <SlidersHorizontal size={15} />
          </button>
          {openMenu === 'settings' && (
            <div className="dropdown-menu align-right">
              <div style={{ padding: '5px 9px', fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 600 }}>
                Frame Rate
              </div>
              {[24, 30, 60].map((rate) => (
                <button key={rate} className="dropdown-item" onClick={() => { onChangeFps(rate); setOpenMenu(null); }}>
                  <span>{rate} fps</span>
                  {fps === rate && <Check size={13} color="#f26353" />}
                </button>
              ))}
              <div className="dropdown-divider" />
              <button className="dropdown-item" onClick={() => { onToggleSnapping(); setOpenMenu(null); }}>
                <span>Timeline Snapping</span>
                {snapping && <Check size={13} color="#f26353" />}
              </button>
            </div>
          )}
        </div>

        <button className="export-btn" onClick={onOpenExport}>
          <Upload size={13} strokeWidth={2.2} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}

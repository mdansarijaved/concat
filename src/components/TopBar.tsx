'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  LayoutGrid,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';

interface TopBarProps {
  projectName: string;
  saveStatus: 'saved' | 'saving';
  fps: number;
  snapping: boolean;
  safeGuides: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  showLeftPanel: boolean;
  showInspector: boolean;
  onRenameProject: (name: string) => void;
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

type OpenMenu = 'file' | 'edit' | 'view' | 'layout' | 'settings' | null;

export function TopBar({
  projectName,
  saveStatus,
  fps,
  snapping,
  safeGuides,
  canUndo,
  canRedo,
  hasSelection,
  showLeftPanel,
  showInspector,
  onRenameProject,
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
      {/* Left: Traffic lights & File / Edit / View */}
      <div className="top-bar-left">
        <div className="traffic-lights" aria-hidden="true">
          <span className="traffic-dot red" />
          <span className="traffic-dot yellow" />
          <span className="traffic-dot green" />
        </div>

        <nav className="menu-bar" aria-label="Editor menu">
          {/* File Menu */}
          <div style={{ position: 'relative' }}>
            <button
              className={`menu-trigger ${openMenu === 'file' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
            >
              File
            </button>
            {openMenu === 'file' && (
              <div className="dropdown-menu">
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onImportClick();
                  }}
                >
                  <span>Import Media…</span>
                  <span className="dropdown-shortcut">⌘I</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onNewSequence();
                  }}
                >
                  <span>New Timeline Sequence</span>
                  <span className="dropdown-shortcut">⌘N</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onExportProjectJson();
                  }}
                >
                  <span>Save Project File (.json)</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onImportProjectJson();
                  }}
                >
                  <span>Open Project File…</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenExport();
                  }}
                >
                  <span>Export Video…</span>
                  <span className="dropdown-shortcut">⌘E</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item danger"
                  onClick={() => {
                    setOpenMenu(null);
                    onResetProject();
                  }}
                >
                  <span>Reset Demo Project</span>
                </button>
              </div>
            )}
          </div>

          {/* Edit Menu */}
          <div style={{ position: 'relative' }}>
            <button
              className={`menu-trigger ${openMenu === 'edit' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'edit' ? null : 'edit')}
            >
              Edit
            </button>
            {openMenu === 'edit' && (
              <div className="dropdown-menu">
                <button
                  className="dropdown-item"
                  disabled={!canUndo}
                  onClick={() => {
                    setOpenMenu(null);
                    onUndo();
                  }}
                >
                  <span>Undo</span>
                  <span className="dropdown-shortcut">⌘Z</span>
                </button>
                <button
                  className="dropdown-item"
                  disabled={!canRedo}
                  onClick={() => {
                    setOpenMenu(null);
                    onRedo();
                  }}
                >
                  <span>Redo</span>
                  <span className="dropdown-shortcut">⇧⌘Z</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onSplit();
                  }}
                >
                  <span>Split at Playhead</span>
                  <span className="dropdown-shortcut">⌘B</span>
                </button>
                <button
                  className="dropdown-item"
                  disabled={!hasSelection}
                  onClick={() => {
                    setOpenMenu(null);
                    onDuplicate();
                  }}
                >
                  <span>Duplicate Clip</span>
                  <span className="dropdown-shortcut">⌘D</span>
                </button>
                <button
                  className="dropdown-item danger"
                  disabled={!hasSelection}
                  onClick={() => {
                    setOpenMenu(null);
                    onDelete();
                  }}
                >
                  <span>Delete Selected</span>
                  <span className="dropdown-shortcut">⌫</span>
                </button>
              </div>
            )}
          </div>

          {/* View Menu */}
          <div style={{ position: 'relative' }}>
            <button
              className={`menu-trigger ${openMenu === 'view' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
            >
              View
            </button>
            {openMenu === 'view' && (
              <div className="dropdown-menu">
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onZoomIn();
                    setOpenMenu(null);
                  }}
                >
                  <span>Zoom In Timeline</span>
                  <span className="dropdown-shortcut">+</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onZoomOut();
                    setOpenMenu(null);
                  }}
                >
                  <span>Zoom Out Timeline</span>
                  <span className="dropdown-shortcut">-</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onFitTimeline();
                    setOpenMenu(null);
                  }}
                >
                  <span>Fit Timeline to View</span>
                  <span className="dropdown-shortcut">⇧Z</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onToggleSafeGuides();
                    setOpenMenu(null);
                  }}
                >
                  <span>Title Safe Guides</span>
                  {safeGuides && <Check size={13} color="#a89bff" />}
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    onToggleSnapping();
                    setOpenMenu(null);
                  }}
                >
                  <span>Magnetic Snapping</span>
                  {snapping && <Check size={13} color="#a89bff" />}
                </button>
                <div className="dropdown-divider" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenCommandPalette();
                  }}
                >
                  <span>Command Palette…</span>
                  <span className="dropdown-shortcut">⌘K</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenShortcuts();
                  }}
                >
                  <span>Keyboard Shortcuts</span>
                  <span className="dropdown-shortcut">?</span>
                </button>
              </div>
            )}
          </div>
        </nav>
      </div>

      {/* Center: Project Name + Save Status */}
      <div className="top-bar-center">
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
        <span className="project-status">
          {saveStatus === 'saving' ? 'saving…' : 'saved'}
        </span>
      </div>

      {/* Right: Layout, Settings, Export */}
      <div className="top-bar-right">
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
              <button
                className="dropdown-item"
                onClick={() => {
                  onToggleLeftPanel();
                  setOpenMenu(null);
                }}
              >
                <span>Media Library Panel</span>
                {showLeftPanel && <Check size={13} color="#a89bff" />}
              </button>
              <button
                className="dropdown-item"
                onClick={() => {
                  onToggleInspector();
                  setOpenMenu(null);
                }}
              >
                <span>Inspector Panel</span>
                {showInspector && <Check size={13} color="#a89bff" />}
              </button>
              <button
                className="dropdown-item"
                onClick={() => {
                  onToggleSafeGuides();
                  setOpenMenu(null);
                }}
              >
                <span>Preview Safe Guides</span>
                {safeGuides && <Check size={13} color="#a89bff" />}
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
                <button
                  key={rate}
                  className="dropdown-item"
                  onClick={() => {
                    onChangeFps(rate);
                    setOpenMenu(null);
                  }}
                >
                  <span>{rate} fps</span>
                  {fps === rate && <Check size={13} color="#a89bff" />}
                </button>
              ))}
              <div className="dropdown-divider" />
              <button
                className="dropdown-item"
                onClick={() => {
                  onToggleSnapping();
                  setOpenMenu(null);
                }}
              >
                <span>Timeline Snapping</span>
                {snapping && <Check size={13} color="#a89bff" />}
              </button>
            </div>
          )}
        </div>

        <button className="export-btn" onClick={onOpenExport}>
          <Upload size={13} strokeWidth={2.3} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}

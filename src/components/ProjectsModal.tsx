'use client';

import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Film,
  FolderOpen,
  HardDrive,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  StoredProjectSummary,
  VaultStorageEstimate,
  getVaultStorageEstimate,
  listProjectsInVault,
} from '../utils/projectVault';
import { formatTimecode } from '../utils/timecode';

interface ProjectsModalProps {
  activeProjectId: string;
  onClose: () => void;
  onOpenProject: (projectId: string) => Promise<void>;
  onCreateProject: () => Promise<void>;
  onDuplicateProject: (projectId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
  onExportProjectJsonById: (projectId: string) => Promise<void>;
  onImportProjectJson: () => void;
}

function formatStorageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function ProjectsModal({
  activeProjectId,
  onClose,
  onOpenProject,
  onCreateProject,
  onDuplicateProject,
  onDeleteProject,
  onExportProjectJsonById,
  onImportProjectJson,
}: ProjectsModalProps) {
  const [projects, setProjects] = useState<StoredProjectSummary[]>([]);
  const [storage, setStorage] = useState<VaultStorageEstimate | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    const [list, est] = await Promise.all([listProjectsInVault(), getVaultStorageEstimate()]);
    setProjects(list);
    setStorage(est);
    setLoading(false);
  };

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleOpen = async (id: string) => {
    if (id === activeProjectId) {
      onClose();
      return;
    }
    setBusyId(id);
    try {
      await onOpenProject(id);
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (id: string) => {
    setBusyId(id);
    try {
      await onDuplicateProject(id);
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setBusyId(id);
    try {
      await onDeleteProject(id);
      setConfirmDeleteId(null);
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async () => {
    setBusyId('__new__');
    try {
      await onCreateProject();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="projects-modal-title"
        style={{ width: 720, maxWidth: '92vw', maxHeight: '84vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 16px',
            borderBottom: '1px solid var(--border-panel)',
          }}
        >
          <div
            id="projects-modal-title"
            style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}
          >
            <FolderOpen size={15} color="#f26353" />
            <span>Projects · Browser Vault</span>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                padding: '1px 7px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.06)',
                color: 'var(--text-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {projects.length}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="compact-select-btn"
              style={{ height: 27, padding: '0 10px', gap: 5 }}
              onClick={() => {
                onClose();
                onImportProjectJson();
              }}
            >
              <Upload size={12} />
              <span>Import .json</span>
            </button>
            <button
              className="export-btn"
              style={{ height: 27, padding: '0 12px', gap: 5 }}
              disabled={busyId !== null}
              onClick={handleCreate}
            >
              <Plus size={13} />
              <span>New Project</span>
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close projects hub">
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Vault persistence telemetry bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '9px 16px',
            background: '#121212',
            borderBottom: '1px solid var(--border-panel)',
            fontSize: 11,
            color: 'var(--text-secondary)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <HardDrive size={12} color="#f26353" />
            <span>
              Projects &amp; imported local media auto-save to this browser&apos;s{' '}
              {storage?.opfsSupported ? 'OPFS disk vault' : 'IndexedDB vault'} — close the tab anytime and resume days later.
            </span>
          </span>
          {storage && (
            <span
              style={{
                flexShrink: 0,
                fontVariantNumeric: 'tabular-nums',
                color: 'var(--text-muted)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>
                {formatStorageSize(storage.usageBytes)}
                {storage.quotaBytes > 0 ? ` / ${formatStorageSize(storage.quotaBytes)}` : ''}
              </span>
              {storage.persisted && (
                <span
                  style={{
                    color: '#86efac',
                    background: 'rgba(68, 181, 109, 0.14)',
                    border: '1px solid rgba(68, 181, 109, 0.35)',
                    borderRadius: 4,
                    padding: '1px 5px',
                    fontSize: 9.5,
                    fontWeight: 600,
                  }}
                >
                  Persistent
                </span>
              )}
            </span>
          )}
        </div>

        {/* Project Cards Grid */}
        <div
          style={{
            padding: 16,
            overflowY: 'auto',
            flex: 1,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: 12,
            alignContent: 'start',
          }}
        >
          {loading ? (
            <div
              style={{
                gridColumn: '1 / -1',
                padding: '36px 0',
                textAlign: 'center',
                color: 'var(--text-muted)',
                fontSize: 12,
              }}
            >
              Loading saved projects…
            </div>
          ) : projects.length === 0 ? (
            <div
              style={{
                gridColumn: '1 / -1',
                padding: '36px 0',
                textAlign: 'center',
                color: 'var(--text-muted)',
                fontSize: 12,
              }}
            >
              No saved projects yet. Click &ldquo;New Project&rdquo; to create one.
            </div>
          ) : (
            projects.map((proj) => {
              const isActive = proj.id === activeProjectId;
              const isBusy = busyId === proj.id;
              const confirmingDelete = confirmDeleteId === proj.id;

              return (
                <div
                  key={proj.id}
                  style={{
                    background: isActive ? '#1e1919' : '#161616',
                    border: `1px solid ${isActive ? 'rgba(230, 75, 60, 0.55)' : 'var(--border-panel)'}`,
                    borderRadius: 8,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    transition: 'border-color 0.15s ease',
                  }}
                >
                  {/* Poster Preview */}
                  <button
                    type="button"
                    onClick={() => void handleOpen(proj.id)}
                    style={{
                      position: 'relative',
                      width: '100%',
                      aspectRatio: '16 / 9',
                      background: '#0c0c0c',
                      overflow: 'hidden',
                      borderBottom: '1px solid var(--border-panel)',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'block',
                    }}
                  >
                    {proj.thumbnailUrl ? (
                      <img
                        src={proj.thumbnailUrl}
                        alt={proj.name}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        draggable={false}
                      />
                    ) : (
                      <div
                        style={{
                          width: '100%',
                          height: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#525252',
                        }}
                      >
                        <Film size={24} />
                      </div>
                    )}

                    {isActive && (
                      <span
                        style={{
                          position: 'absolute',
                          top: 7,
                          left: 7,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 7px',
                          borderRadius: 4,
                          background: 'rgba(230, 75, 60, 0.92)',
                          color: '#ffffff',
                          fontSize: 9.5,
                          fontWeight: 700,
                          letterSpacing: '0.04em',
                        }}
                      >
                        <Check size={10} strokeWidth={3} />
                        ACTIVE
                      </span>
                    )}

                    <span
                      style={{
                        position: 'absolute',
                        top: 7,
                        right: 7,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'rgba(0, 0, 0, 0.72)',
                        color: '#e5e5e5',
                        fontSize: 10,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {proj.width}×{proj.height} · {proj.fps}fps
                    </span>

                    <span
                      style={{
                        position: 'absolute',
                        bottom: 6,
                        right: 7,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'rgba(0, 0, 0, 0.76)',
                        color: '#ffffff',
                        fontSize: 10,
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatTimecode(proj.duration, proj.fps)}
                    </span>
                  </button>

                  {/* Metadata & Actions */}
                  <div style={{ padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={proj.name}
                        >
                          {proj.name}
                        </div>
                        <div
                          style={{
                            marginTop: 2,
                            fontSize: 10.5,
                            color: 'var(--text-muted)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <Clock size={10} />
                            {formatRelativeTime(proj.updatedAt)}
                          </span>
                          <span>·</span>
                          <span>{proj.clipCount} clips</span>
                          <span>·</span>
                          <span>{proj.mediaCount} assets</span>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <button
                        type="button"
                        className="compact-select-btn"
                        style={{
                          height: 26,
                          padding: '0 10px',
                          background: isActive ? 'rgba(230, 75, 60, 0.16)' : undefined,
                          borderColor: isActive ? 'rgba(230, 75, 60, 0.45)' : undefined,
                          color: isActive ? '#fca5a5' : undefined,
                        }}
                        disabled={isBusy}
                        onClick={() => void handleOpen(proj.id)}
                      >
                        {isBusy ? 'Opening…' : isActive ? 'Continue Editing' : 'Open Project'}
                      </button>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 26, height: 26 }}
                          title="Duplicate Project"
                          disabled={isBusy}
                          onClick={() => void handleDuplicate(proj.id)}
                        >
                          <Copy size={12.5} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 26, height: 26 }}
                          title="Download .concat.json Backup"
                          disabled={isBusy}
                          onClick={() => void onExportProjectJsonById(proj.id)}
                        >
                          <Download size={12.5} />
                        </button>
                        {projects.length > 1 && (
                          <button
                            type="button"
                            className="icon-btn"
                            style={{
                              width: confirmingDelete ? 'auto' : 26,
                              height: 26,
                              padding: confirmingDelete ? '0 7px' : 0,
                              color: confirmingDelete ? '#fca5a5' : undefined,
                              background: confirmingDelete ? 'rgba(239, 68, 68, 0.2)' : undefined,
                              fontSize: 10,
                              fontWeight: 600,
                            }}
                            title={confirmingDelete ? 'Click again to permanently delete' : 'Delete Project'}
                            disabled={isBusy}
                            onClick={() => void handleDelete(proj.id)}
                            onMouseLeave={() => {
                              if (confirmingDelete) setConfirmDeleteId(null);
                            }}
                          >
                            {confirmingDelete ? 'Delete?' : <Trash2 size={12.5} />}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

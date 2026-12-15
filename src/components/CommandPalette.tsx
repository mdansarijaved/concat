'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Command, Search } from 'lucide-react';

export interface PaletteAction {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  actions: PaletteAction[];
  onClose: () => void;
}

export function CommandPalette({ actions, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) || a.category.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && filtered[activeIdx]) {
        e.preventDefault();
        filtered[activeIdx].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIdx, filtered, onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        style={{ width: 520, maxHeight: '70vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-rail-header" style={{ padding: '0 14px', gap: 10 }}>
          <Search size={14} color="var(--ink-muted)" style={{ flexShrink: 0 }} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search commands, effects, resolution, or shortcuts…"
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontSize: 12.5,
              color: 'var(--ink-primary)',
            }}
          />
          <span className="kbd-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <Command size={10} />K
          </span>
        </div>

        <div style={{ overflowY: 'auto', padding: 6, maxHeight: 360 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--ink-muted)', fontSize: 12 }}>
              No matching commands
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                className="dropdown-item"
                style={{
                  padding: '7px 10px',
                  borderRadius: 6,
                  background: idx === activeIdx ? 'var(--fcp-blue)' : undefined,
                  color: idx === activeIdx ? '#ffffff' : undefined,
                }}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  item.run();
                  onClose();
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  <span
                    className="spec-chip"
                    style={{
                      minWidth: 68,
                      textAlign: 'center',
                      borderColor: idx === activeIdx ? 'rgba(255,255,255,0.28)' : undefined,
                      background: idx === activeIdx ? 'rgba(255,255,255,0.16)' : undefined,
                      color: idx === activeIdx ? '#ffffff' : undefined,
                    }}
                  >
                    {item.category}
                  </span>
                  <span>{item.label}</span>
                </div>
                {item.shortcut && (
                  <kbd
                    className="kbd-chip"
                    style={
                      idx === activeIdx
                        ? {
                            background: 'rgba(255,255,255,0.18)',
                            borderColor: 'rgba(255,255,255,0.32)',
                            color: '#ffffff',
                          }
                        : undefined
                    }
                  >
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

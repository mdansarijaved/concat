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
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 14px',
            borderBottom: '1px solid var(--border-panel)',
          }}
        >
          <Search size={15} color="#8b7cf6" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command, effect, resolution, or shortcut…"
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontSize: 13,
              color: 'var(--text-primary)',
            }}
          />
          <span
            style={{
              fontSize: 10,
              color: 'var(--text-muted)',
              padding: '2px 6px',
              borderRadius: 4,
              background: '#24242f',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
            }}
          >
            <Command size={10} />K
          </span>
        </div>

        <div style={{ overflowY: 'auto', padding: 6, maxHeight: 360 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>
              No matching studio commands
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                className="dropdown-item"
                style={{
                  padding: '8px 10px',
                  background: idx === activeIdx ? 'rgba(139, 124, 246, 0.22)' : undefined,
                }}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  item.run();
                  onClose();
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  <span
                    style={{
                      fontSize: 10,
                      color: '#a89bff',
                      background: 'rgba(139, 124, 246, 0.14)',
                      padding: '1px 6px',
                      borderRadius: 4,
                      minWidth: 62,
                      textAlign: 'center',
                    }}
                  >
                    {item.category}
                  </span>
                  <span>{item.label}</span>
                </div>
                {item.shortcut && <span className="dropdown-shortcut">{item.shortcut}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

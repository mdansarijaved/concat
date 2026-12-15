'use client';

import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface ShortcutsModalProps {
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: 'Playback & Shuttle',
    items: [
      ['Play / Pause (60fps WebGPU)', 'Space'],
      ['Shuttle Forward (1× / 2× / 4×)', 'L'],
      ['Shuttle Reverse (-1× / -2× / -4×)', 'J'],
      ['Pause Shuttle', 'K'],
      ['Step Previous / Next Frame', '← / →'],
      ['Jump ±10 Frames', '⇧← / ⇧→'],
      ['Jump to In / Out Point', 'Home / End'],
    ],
  },
  {
    title: 'Final Cut Tools & Timeline',
    items: [
      ['Select / Blade / Hand Tool', 'A / B / H'],
      ['Split Clip at Playhead', '⌘B'],
      ['Insert Freeze Frame (2s)', '⇧F'],
      ['Delete Selected Clip', '⌫'],
      ['Ripple Delete (Close Gap)', '⇧⌫'],
      ['Duplicate Selected Clip', '⌘D'],
      ['Undo / Redo (80 Steps)', '⌘Z / ⇧⌘Z'],
      ['Toggle Magnetic Snapping', 'N'],
      ['Set Work Area In / Out', 'I / O'],
      ['Add Timeline Marker', 'M'],
      ['Zoom Timeline In / Out', '+ / -'],
    ],
  },
  {
    title: 'Workspace & Mastering',
    items: [
      ['Open Command Palette', '⌘K'],
      ['Toggle Inspector Pane', '⌘4'],
      ['Toggle Effects / LUTs Drawer', '⌘5'],
      ['Keyframe Graph Editor', 'G'],
      ['Multi-Track Audio Mixer', '⇧M'],
      ['Grab Gallery Still Frame', '⇧S'],
      ['Import Local Video / Audio', '⌘I'],
      ['Share 4K 60fps Master', '⌘E'],
      ['Open Shortcuts Reference', '?'],
    ],
  },
];

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
        style={{ width: 620, maxHeight: '82vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-rail-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--ink-primary)',
              }}
            >
              Keyboard Shortcuts
            </span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close shortcuts">
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: 16, overflowY: 'auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--ink-primary)',
                  paddingBottom: 5,
                  borderBottom: '1px solid var(--rule-hairline)',
                }}
              >
                {group.title}
              </div>
              {group.items.map(([label, key]) => (
                <div
                  key={label}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 11.5,
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <span>{label}</span>
                  <kbd className="kbd-chip">{key}</kbd>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

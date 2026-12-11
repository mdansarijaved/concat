'use client';

import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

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
    title: 'Editing & Timeline',
    items: [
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
    title: 'Studio Workflow',
    items: [
      ['Open Command Palette', '⌘K'],
      ['Keyframe Graph & Easing Editor', 'G'],
      ['Multi-Track Audio Mixer Console', '⇧M'],
      ['Grab Gallery Still Frame (PNG)', '⇧S'],
      ['Import Local Video / Audio', '⌘I'],
      ['Export 4K 60fps Master', '⌘E'],
      ['Open Shortcuts Cheat Sheet', '?'],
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
        style={{ width: 580, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 16px',
            borderBottom: '1px solid var(--border-panel)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
            <Keyboard size={15} color="#e5e5e5" />
            <span>Studio Keyboard Shortcuts</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: 16, overflowY: 'auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: '#a0a0a0', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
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
                    color: 'var(--text-secondary)',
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

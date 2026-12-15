'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface StudioSelectOption {
  value: string;
  label: string;
  fontFamily?: string;
}

interface StudioSelectProps {
  value: string;
  options: StudioSelectOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
  ariaLabel?: string;
}

export function StudioSelect({
  value,
  options,
  disabled,
  onChange,
  ariaLabel,
}: StudioSelectProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeOption = options.find((o) => o.value === value) || options[0];

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="studio-select-btn"
        onClick={() => setOpen((v) => !v)}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontFamily: activeOption?.fontFamily,
          }}
        >
          {activeOption?.label ?? value}
        </span>
        <ChevronDown size={12} color="var(--ink-muted)" style={{ flexShrink: 0 }} />
      </button>

      {open && (
        <div
          role="listbox"
          className="dropdown-menu"
          style={{
            width: '100%',
            minWidth: 160,
            maxHeight: 268,
            overflowY: 'auto',
          }}
        >
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              className="dropdown-item"
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontFamily: opt.fontFamily,
                }}
              >
                {opt.label}
              </span>
              {opt.value === value && <Check size={12} color="currentColor" style={{ flexShrink: 0 }} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

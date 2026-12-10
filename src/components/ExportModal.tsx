'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Film, Loader2, X } from 'lucide-react';
import { MediaItem, Sequence } from '../types/editor';
import { renderCompositeFrame } from '../utils/compositor';
import { formatTimecode } from '../utils/timecode';
import { StudioSelect } from './StudioSelect';

interface ExportModalProps {
  projectName: string;
  sequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  totalDuration: number;
  onClose: () => void;
}

export function ExportModal({
  projectName,
  sequence,
  mediaMap,
  totalDuration,
  onClose,
}: ExportModalProps) {
  const [fileName, setFileName] = useState(projectName || 'ProjectOne');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '4k'>('1080p');
  const [fps, setFps] = useState<number>(sequence.fps || 30);
  const [status, setStatus] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef(false);

  const getExportDims = () => {
    const aspect = sequence.width / Math.max(1, sequence.height);
    const baseH = resolution === '4k' ? 2160 : resolution === '1080p' ? 1080 : 720;
    if (aspect >= 1) {
      return { w: Math.round(baseH * aspect), h: baseH };
    }
    return { w: baseH, h: Math.round(baseH / aspect) };
  };

  const handleStartExport = async () => {
    setStatus('rendering');
    setProgress(0);
    setErrorMsg(null);
    abortRef.current = false;

    try {
      const { w, h } = getExportDims();
      // Keep canvas size performant for real-time MediaRecorder in browser
      const scaleLimit = Math.min(1, 1920 / Math.max(w, h));
      const canvasW = Math.max(320, Math.round(w * scaleLimit));
      const canvasH = Math.max(180, Math.round(h * scaleLimit));

      const offscreen = document.createElement('canvas');
      offscreen.width = canvasW;
      offscreen.height = canvasH;
      const ctx = offscreen.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable');

      if (typeof MediaRecorder === 'undefined') {
        throw new Error('MediaRecorder is not supported in this browser.');
      }

      const stream = offscreen.captureStream(fps);
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : 'video/webm';

      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: resolution === '4k' ? 12_000_000 : resolution === '1080p' ? 6_000_000 : 3_000_000,
      });

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          resolve(new Blob(chunks, { type: mimeType }));
        };
      });

      recorder.start();

      // Render sequence cleanly across its full duration (at 2x speed so export feels snappy)
      const durationToRender = Math.min(Math.max(totalDuration, 2), 60);
      const stepMs = Math.max(16, Math.round(1000 / fps));
      const startWall = performance.now();

      await new Promise<void>((resolve) => {
        const tick = () => {
          if (abortRef.current) {
            resolve();
            return;
          }
          const elapsedSec = (performance.now() - startWall) / 1000;
          if (elapsedSec >= durationToRender) {
            renderCompositeFrame(ctx, canvasW, canvasH, sequence, durationToRender, mediaMap);
            setProgress(100);
            resolve();
            return;
          }
          renderCompositeFrame(ctx, canvasW, canvasH, sequence, elapsedSec, mediaMap);
          setProgress(Math.min(99, Math.round((elapsedSec / durationToRender) * 100)));
          window.setTimeout(tick, stepMs);
        };
        tick();
      });

      recorder.stop();
      const blob = await donePromise;
      if (abortRef.current) {
        setStatus('idle');
        return;
      }

      const url = URL.createObjectURL(blob);
      setDownloadUrl(url);
      setStatus('done');

      // Auto trigger download
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne'}.webm`;
      a.click();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
      setStatus('error');
    }
  };

  const handleClose = () => {
    abortRef.current = true;
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        abortRef.current = true;
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const dims = getExportDims();

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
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
          <div
            id="export-modal-title"
            style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}
          >
            <Film size={15} color="#b8a8ff" />
            <span>Export Video</span>
          </div>
          <button className="icon-btn" onClick={handleClose}>
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="prop-row">
            <span className="prop-label">File Name</span>
            <input
              className="studio-num-input"
              style={{ width: 220 }}
              value={fileName}
              disabled={status === 'rendering'}
              onChange={(e) => setFileName(e.target.value)}
            />
          </div>

          <div className="prop-row">
            <span className="prop-label">Format</span>
            <span style={{ fontSize: 11.5, color: 'var(--text-primary)' }}>
              WebM (VP9 Client Compositor)
            </span>
          </div>

          <div className="prop-row">
            <span className="prop-label">Resolution</span>
            <div style={{ width: 220 }}>
              <StudioSelect
                ariaLabel="Export resolution"
                value={resolution}
                disabled={status === 'rendering'}
                options={[
                  { value: '720p', label: '720p HD' },
                  { value: '1080p', label: '1080p Full HD' },
                  { value: '4k', label: '4K UHD (Master)' },
                ]}
                onChange={(val) => setResolution(val as '720p' | '1080p' | '4k')}
              />
            </div>
          </div>

          <div className="prop-row">
            <span className="prop-label">Frame Rate</span>
            <div style={{ width: 220 }}>
              <StudioSelect
                ariaLabel="Export frame rate"
                value={String(fps)}
                disabled={status === 'rendering'}
                options={[
                  { value: '24', label: '24 fps' },
                  { value: '30', label: '30 fps' },
                  { value: '60', label: '60 fps' },
                ]}
                onChange={(val) => setFps(Number(val))}
              />
            </div>
          </div>

          <div
            style={{
              background: '#131318',
              border: '1px solid var(--border-panel)',
              borderRadius: 8,
              padding: '10px 12px',
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-secondary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span>
              Output: {dims.w} × {dims.h} · {fps} fps
            </span>
            <span>Duration: {formatTimecode(totalDuration, sequence.fps)}</span>
          </div>

          {status === 'rendering' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#b8a8ff' }}>
                  <Loader2 size={13} className="animate-spin" /> Rendering timeline frames…
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{progress}%</span>
              </div>
              <div
                style={{
                  height: 6,
                  borderRadius: 999,
                  background: '#262632',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${progress}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #8b7cf6, #c4b5fd)',
                    transition: 'width 0.12s linear',
                  }}
                />
              </div>
            </div>
          )}

          {status === 'done' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(68, 181, 109, 0.14)',
                border: '1px solid rgba(68, 181, 109, 0.4)',
                color: '#86efac',
                fontSize: 11.5,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={14} /> Export complete and downloaded
              </span>
              {downloadUrl && (
                <a
                  href={downloadUrl}
                  download={`${fileName || 'ProjectOne'}.webm`}
                  style={{
                    color: '#ffffff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    textDecoration: 'underline',
                  }}
                >
                  <Download size={12} /> Save again
                </a>
              )}
            </div>
          )}

          {status === 'error' && errorMsg && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(248, 113, 113, 0.14)',
                border: '1px solid rgba(248, 113, 113, 0.4)',
                color: '#fca5a5',
                fontSize: 11.5,
              }}
            >
              {errorMsg}
            </div>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '12px 16px',
            borderTop: '1px solid var(--border-panel)',
            background: '#15151b',
          }}
        >
          <button
            className="compact-select-btn"
            style={{ height: 30, padding: '0 14px' }}
            onClick={handleClose}
          >
            {status === 'rendering' ? 'Cancel' : 'Close'}
          </button>
          <button
            className="export-btn"
            style={{ height: 30, padding: '0 16px' }}
            disabled={status === 'rendering'}
            onClick={handleStartExport}
          >
            <Download size={13} />
            <span>{status === 'done' ? 'Export Again' : 'Start Export'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

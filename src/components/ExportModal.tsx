'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Cpu, Download, Film, Loader2, X } from 'lucide-react';
import { MediaItem, Sequence } from '../types/editor';
import { HybridCompositor } from '../engine/webgpuCompositor';
import { formatTimecode } from '../utils/timecode';
import { StudioSelect } from './StudioSelect';
import {
  BitrateProfile,
  STUDIO_FPS_OPTIONS,
  STUDIO_RESOLUTION_PRESETS,
  buildExportResolutionOptions,
  clampEvenDimension,
  computeExportBitrate,
  formatMbps,
} from '../data/resolutionPresets';
import { exportTimelineToVideo } from '../utils/mp4Exporter';
import { playbackClock } from '../engine/playbackClock';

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
  const hasWorkArea =
    sequence.inPoint !== null &&
    sequence.inPoint !== undefined &&
    sequence.outPoint !== null &&
    sequence.outPoint !== undefined &&
    sequence.outPoint > sequence.inPoint;

  const [fileName, setFileName] = useState(projectName || 'ProjectOne');
  const [resPreset, setResPreset] = useState<string>('match');
  const [customWidth, setCustomWidth] = useState<number>(sequence.width || 3840);
  const [customHeight, setCustomHeight] = useState<number>(sequence.height || 2160);
  const [fps, setFps] = useState<number>(sequence.fps || 60);
  const [bitrateProfile, setBitrateProfile] = useState<BitrateProfile>('master');
  const [rangeMode, setRangeMode] = useState<'full' | 'workarea'>(hasWorkArea ? 'workarea' : 'full');
  const [includeAudio, setIncludeAudio] = useState(true);

  const [status, setStatus] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [renderMeta, setRenderMeta] = useState<{
    backend: string;
    frame: number;
    totalFrames: number;
    codecLabel: string;
    phase: string;
  }>({
    backend: 'WebGPU',
    frame: 0,
    totalFrames: 0,
    codecLabel: 'H.264 MP4',
    phase: 'Encoding MP4',
  });
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [downloadExt, setDownloadExt] = useState<'mp4' | 'webm'>('mp4');
  const [fileSizeMb, setFileSizeMb] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortRef = useRef(false);
  const previewHostRef = useRef<HTMLDivElement>(null);

  const exportStart = rangeMode === 'workarea' && hasWorkArea ? sequence.inPoint! : 0;
  const exportEnd = rangeMode === 'workarea' && hasWorkArea ? sequence.outPoint! : totalDuration;
  const exportDuration = Math.max(0.5, exportEnd - exportStart);

  const getExportDims = () => {
    if (resPreset === 'match') {
      return {
        w: clampEvenDimension(sequence.width || 3840),
        h: clampEvenDimension(sequence.height || 2160),
      };
    }
    if (resPreset === 'custom') {
      return {
        w: clampEvenDimension(customWidth),
        h: clampEvenDimension(customHeight),
      };
    }
    const found = STUDIO_RESOLUTION_PRESETS.find((p) => p.id === resPreset);
    if (found) {
      return { w: found.width, h: found.height };
    }
    return {
      w: clampEvenDimension(sequence.width || 3840),
      h: clampEvenDimension(sequence.height || 2160),
    };
  };

  const dims = getExportDims();
  const masterBitrate = computeExportBitrate(dims.w, dims.h, fps, 'master');
  const highBitrate = computeExportBitrate(dims.w, dims.h, fps, 'high');
  const balancedBitrate = computeExportBitrate(dims.w, dims.h, fps, 'balanced');
  const selectedBitrate = computeExportBitrate(dims.w, dims.h, fps, bitrateProfile);

  const handleStartExport = async () => {
    setStatus('rendering');
    setProgress(0);
    setErrorMsg(null);
    setFileSizeMb(null);
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }
    abortRef.current = false;
    if (playbackClock.isPlaying) {
      playbackClock.pause();
    }

    let compositor: HybridCompositor | null = null;

    try {
      const { w, h } = dims;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.objectFit = 'contain';

      if (previewHostRef.current) {
        previewHostRef.current.innerHTML = '';
        previewHostRef.current.appendChild(canvas);
      }

      compositor = new HybridCompositor(canvas);
      const { backend } = await compositor.init(true);
      const backendLabel =
        backend === 'webgpu'
          ? 'WebGPU WGSL'
          : backend === 'webgl2'
          ? 'WebGL2 GPU'
          : 'Canvas 2D';

      const durationToRender = Math.min(exportDuration, 180);
      const renderEnd = exportStart + durationToRender;
      const expectedTotalFrames = Math.max(1, Math.round(durationToRender * fps));

      setRenderMeta({
        backend: backendLabel,
        frame: 0,
        totalFrames: expectedTotalFrames,
        codecLabel: 'H.264 / AAC MP4',
        phase: 'Preparing',
      });

      const result = await exportTimelineToVideo({
        compositor,
        sequence,
        mediaMap,
        width: w,
        height: h,
        fps,
        bitrate: selectedBitrate,
        startTime: exportStart,
        endTime: renderEnd,
        includeAudio,
        canvas,
        shouldAbort: () => abortRef.current,
        onProgress: (frame, totalFrames, phase) => {
          setProgress(Math.min(100, Math.round((frame / Math.max(1, totalFrames)) * 100)));
          setRenderMeta((m) => ({
            ...m,
            frame,
            totalFrames,
            phase,
          }));
        },
      });

      // Render crisp midpoint preview thumbnail before closing compositor
      compositor.render(w, h, sequence, exportStart + durationToRender * 0.45, mediaMap, { isPlaying: false });
      compositor.dispose();
      compositor = null;

      if (abortRef.current) {
        setStatus('idle');
        return;
      }

      const url = URL.createObjectURL(result.blob);
      setDownloadUrl(url);
      setDownloadExt(result.ext);
      setFileSizeMb(`${(result.blob.size / (1024 * 1024)).toFixed(2)} MB`);
      setRenderMeta((m) => ({ ...m, codecLabel: result.codecLabel }));
      setStatus('done');

      const safeBaseName = fileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne';
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeBaseName}.${result.ext}`;
      a.click();
    } catch (err) {
      compositor?.dispose();
      if (abortRef.current) {
        setStatus('idle');
        return;
      }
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

  const safeBaseName = fileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne';
  const resolutionOptions = buildExportResolutionOptions(sequence.width || 3840, sequence.height || 2160);

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        style={{ width: 500 }}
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
            <Film size={15} color="#f0f0f0" />
            <span>Export Master · {dims.w} × {dims.h} MP4</span>
          </div>
          <button className="icon-btn" onClick={handleClose}>
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* Live GPU Render Preview Monitor during export */}
          <div
            ref={previewHostRef}
            style={{
              height: status === 'rendering' || status === 'done' ? 140 : 0,
              overflow: 'hidden',
              borderRadius: 8,
              background: '#0a0a0a',
              border: status === 'rendering' || status === 'done' ? '1px solid var(--border-subtle)' : 'none',
              transition: 'height 0.2s ease',
            }}
          />

          <div className="prop-row">
            <span className="prop-label">File Name</span>
            <input
              className="studio-num-input"
              style={{ width: 240 }}
              value={fileName}
              disabled={status === 'rendering'}
              onChange={(e) => setFileName(e.target.value)}
            />
          </div>

          <div className="prop-row">
            <span className="prop-label">Resolution</span>
            <div style={{ width: 240 }}>
              <StudioSelect
                ariaLabel="Export resolution"
                value={resPreset}
                disabled={status === 'rendering'}
                options={resolutionOptions}
                onChange={(val) => {
                  setResPreset(val);
                  if (val !== 'custom') {
                    const matched = STUDIO_RESOLUTION_PRESETS.find((p) => p.id === val);
                    if (matched) {
                      setCustomWidth(matched.width);
                      setCustomHeight(matched.height);
                    }
                  }
                }}
              />
            </div>
          </div>

          {resPreset === 'custom' && (
            <div className="prop-row">
              <span className="prop-label">Custom Size</span>
              <div style={{ width: 240, display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="number"
                  aria-label="Custom export width"
                  className="studio-num-input"
                  style={{ width: '100%' }}
                  min={128}
                  max={8192}
                  step={2}
                  disabled={status === 'rendering'}
                  value={customWidth}
                  onChange={(e) => setCustomWidth(Number(e.target.value) || 1920)}
                  onBlur={() => setCustomWidth((w) => clampEvenDimension(w))}
                />
                <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>×</span>
                <input
                  type="number"
                  aria-label="Custom export height"
                  className="studio-num-input"
                  style={{ width: '100%' }}
                  min={128}
                  max={8192}
                  step={2}
                  disabled={status === 'rendering'}
                  value={customHeight}
                  onChange={(e) => setCustomHeight(Number(e.target.value) || 1080)}
                  onBlur={() => setCustomHeight((h) => clampEvenDimension(h))}
                />
              </div>
            </div>
          )}

          <div className="prop-row">
            <span className="prop-label">Frame Rate</span>
            <div style={{ width: 240 }}>
              <StudioSelect
                ariaLabel="Export frame rate"
                value={String(fps)}
                disabled={status === 'rendering'}
                options={STUDIO_FPS_OPTIONS.map((f) => ({ value: f.value, label: f.label }))}
                onChange={(val) => setFps(Number(val))}
              />
            </div>
          </div>

          <div className="prop-row">
            <span className="prop-label">Bitrate Quality</span>
            <div style={{ width: 240 }}>
              <StudioSelect
                ariaLabel="Bitrate quality"
                value={bitrateProfile}
                disabled={status === 'rendering'}
                options={[
                  { value: 'master', label: `Master (${formatMbps(masterBitrate)})` },
                  { value: 'high', label: `High (${formatMbps(highBitrate)})` },
                  { value: 'balanced', label: `Balanced (${formatMbps(balancedBitrate)})` },
                ]}
                onChange={(val) => setBitrateProfile(val as BitrateProfile)}
              />
            </div>
          </div>

          {hasWorkArea && (
            <div className="prop-row">
              <span className="prop-label">Range</span>
              <div style={{ width: 240 }}>
                <StudioSelect
                  ariaLabel="Export range"
                  value={rangeMode}
                  disabled={status === 'rendering'}
                  options={[
                    { value: 'workarea', label: 'Work Area (In → Out)' },
                    { value: 'full', label: 'Entire Sequence' },
                  ]}
                  onChange={(val) => setRangeMode(val as 'full' | 'workarea')}
                />
              </div>
            </div>
          )}

          <div className="prop-row">
            <span className="prop-label">Include Audio Mix</span>
            <button
              type="button"
              role="switch"
              aria-checked={includeAudio}
              className={`toggle-switch ${includeAudio ? 'on' : ''}`}
              disabled={status === 'rendering'}
              onClick={() => setIncludeAudio((v) => !v)}
            >
              <span className="toggle-knob" />
            </button>
          </div>

          <div
            style={{
              background: '#111111',
              border: '1px solid var(--border-panel)',
              borderRadius: 8,
              padding: '9px 12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11,
              color: 'var(--text-secondary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Cpu size={12} color="#f26353" />
              {dims.w} × {dims.h} · {fps} fps
            </span>
            <span>Duration: {formatTimecode(exportDuration, sequence.fps)}</span>
          </div>

          {status === 'rendering' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#e5e5e5' }}>
                  <Loader2 size={13} className="animate-spin" />
                  {renderMeta.backend} · {renderMeta.phase} · {renderMeta.frame}/{renderMeta.totalFrames}
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{progress}%</span>
              </div>
              <div style={{ height: 6, borderRadius: 999, background: '#262626', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${progress}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #c93b2d, #f26353)',
                    transition: 'width 0.1s linear',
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
                <CheckCircle2 size={14} /> {renderMeta.codecLabel} · {renderMeta.totalFrames}f ({fileSizeMb || 'Ready'})
              </span>
              {downloadUrl && (
                <a
                  href={downloadUrl}
                  download={`${safeBaseName}.${downloadExt}`}
                  style={{ color: '#ffffff', display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'underline' }}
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
            background: '#121212',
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
            <span>{status === 'done' ? 'Export Again' : 'Render & Export'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

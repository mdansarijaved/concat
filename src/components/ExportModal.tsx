'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Cpu, Download, Film, HardDrive, Loader2, X } from 'lucide-react';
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
import {
  ExportWritableFileStream,
  exportTimelineToVideo,
} from '../utils/mp4Exporter';
import { mediaCache } from '../utils/mediaLoader';
import { playbackClock } from '../engine/playbackClock';

interface ExportModalProps {
  projectName: string;
  sequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  totalDuration: number;
  onClose: () => void;
}

interface SaveFilePickerHandle {
  name?: string;
  createWritable: () => Promise<ExportWritableFileStream>;
}

type ShowSaveFilePickerFn = (options?: {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}) => Promise<SaveFilePickerHandle>;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

function formatClock(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return '—';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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

  const supportsDiskStreaming =
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showSaveFilePicker?: ShowSaveFilePickerFn }).showSaveFilePicker ===
      'function';

  const [fileName, setFileName] = useState(projectName || 'ProjectOne');
  const [resPreset, setResPreset] = useState<string>('match');
  const [customWidth, setCustomWidth] = useState<number>(sequence.width || 3840);
  const [customHeight, setCustomHeight] = useState<number>(sequence.height || 2160);
  const [fps, setFps] = useState<number>(sequence.fps || 60);
  const [bitrateProfile, setBitrateProfile] = useState<BitrateProfile>('master');
  const [rangeMode, setRangeMode] = useState<'full' | 'workarea' | 'custom'>(
    hasWorkArea ? 'workarea' : 'full'
  );
  const [customStartSec, setCustomStartSec] = useState<number>(0);
  const [customEndSec, setCustomEndSec] = useState<number>(Math.round(totalDuration * 10) / 10);
  const [includeAudio, setIncludeAudio] = useState(true);

  const clampedCustomStart = Math.max(0, Math.min(totalDuration - 0.5, customStartSec));
  const clampedCustomEnd = Math.max(clampedCustomStart + 0.5, Math.min(totalDuration, customEndSec));

  const exportStart =
    rangeMode === 'workarea' && hasWorkArea
      ? sequence.inPoint!
      : rangeMode === 'custom'
      ? clampedCustomStart
      : 0;
  const exportEnd =
    rangeMode === 'workarea' && hasWorkArea
      ? sequence.outPoint!
      : rangeMode === 'custom'
      ? clampedCustomEnd
      : totalDuration;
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
  const estimatedBytes = Math.round(((selectedBitrate + (includeAudio ? 192_000 : 0)) / 8) * exportDuration);
  const expectedTotalFrames = Math.max(1, Math.round(exportDuration * fps));
  const isLongForm = exportDuration > 180 || estimatedBytes >= 256 * 1024 * 1024;

  // Automatically enable Direct-to-Disk Streaming for multi-minute / multi-GB renders when browser supports it
  const [streamToDisk, setStreamToDisk] = useState<boolean>(() => supportsDiskStreaming && isLongForm);
  const userToggledDiskRef = useRef(false);

  useEffect(() => {
    if (!userToggledDiskRef.current && supportsDiskStreaming) {
      setStreamToDisk(isLongForm);
    }
  }, [isLongForm, supportsDiskStreaming]);

  const [status, setStatus] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [renderMeta, setRenderMeta] = useState<{
    backend: string;
    frame: number;
    totalFrames: number;
    codecLabel: string;
    phase: string;
    fps: number;
    elapsedSec: number;
    etaSec: number | null;
    bytesWritten: number;
    savedToDisk: boolean;
    savedFileName: string | null;
  }>({
    backend: 'WebGPU',
    frame: 0,
    totalFrames: expectedTotalFrames,
    codecLabel: 'H.264 MP4',
    phase: 'Encoding MP4',
    fps: 0,
    elapsedSec: 0,
    etaSec: null,
    bytesWritten: 0,
    savedToDisk: false,
    savedFileName: null,
  });
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [downloadExt, setDownloadExt] = useState<'mp4' | 'webm'>('mp4');
  const [fileSizeLabel, setFileSizeLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortRef = useRef(false);
  const previewHostRef = useRef<HTMLDivElement>(null);

  const safeBaseName = fileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne';

  const handleStartExport = async () => {
    setErrorMsg(null);

    // Must invoke File System Access save picker synchronously inside click gesture before any async GPU work!
    let writableStream: ExportWritableFileStream | null = null;
    let pickedFileName: string | null = null;

    if (streamToDisk && supportsDiskStreaming) {
      try {
        const picker = (window as unknown as { showSaveFilePicker: ShowSaveFilePickerFn }).showSaveFilePicker;
        const handle = await picker({
          suggestedName: `${safeBaseName}.mp4`,
          types: [
            {
              description: 'MPEG-4 Master Video',
              accept: { 'video/mp4': ['.mp4'] },
            },
          ],
        });
        pickedFileName = handle.name || `${safeBaseName}.mp4`;
        writableStream = await handle.createWritable();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return; // User cancelled save dialog cleanly
        }
        // Fallback to chunked memory stream if picker is restricted in sandboxed context
        writableStream = null;
        pickedFileName = null;
      }
    }

    setStatus('rendering');
    setProgress(0);
    setFileSizeLabel(null);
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
      let { backend } = await compositor.init(true);
      // If requested resolution exceeds this GPU's max texture size (e.g. 8K on a 4096-max laptop GPU),
      // recreate the export canvas cleanly on Canvas 2D so we never trigger GPU device loss.
      if (w > compositor.getMaxTextureDimension() || h > compositor.getMaxTextureDimension()) {
        compositor.dispose();
        const fallbackCanvas = document.createElement('canvas');
        fallbackCanvas.width = w;
        fallbackCanvas.height = h;
        fallbackCanvas.style.width = '100%';
        fallbackCanvas.style.height = '100%';
        fallbackCanvas.style.objectFit = 'contain';
        if (previewHostRef.current) {
          previewHostRef.current.innerHTML = '';
          previewHostRef.current.appendChild(fallbackCanvas);
        }
        compositor = new HybridCompositor(fallbackCanvas);
        ({ backend } = await compositor.init(false));
      }
      const activeExportCanvas = previewHostRef.current?.querySelector('canvas') || canvas;
      const backendLabel =
        backend === 'webgpu'
          ? 'WebGPU WGSL'
          : backend === 'webgl2'
          ? 'WebGL2 GPU'
          : 'Canvas 2D';

      // Unlimited export duration — supports full 45–60+ minute 4K 60fps feature masters!
      const durationToRender = exportDuration;
      const renderEnd = exportStart + durationToRender;
      const totalFramesTarget = Math.max(1, Math.round(durationToRender * fps));

      setRenderMeta({
        backend: backendLabel,
        frame: 0,
        totalFrames: totalFramesTarget,
        codecLabel: 'H.264 / AAC MP4',
        phase: writableStream ? 'Streaming MP4 to Disk' : 'Preparing',
        fps: 0,
        elapsedSec: 0,
        etaSec: null,
        bytesWritten: 0,
        savedToDisk: Boolean(writableStream),
        savedFileName: pickedFileName,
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
        canvas: activeExportCanvas,
        writableStream,
        shouldAbort: () => abortRef.current,
        onProgress: (info) => {
          setProgress(Math.min(100, Math.round((info.frame / Math.max(1, info.totalFrames)) * 100)));
          setRenderMeta((m) => ({
            ...m,
            frame: info.frame,
            totalFrames: info.totalFrames,
            phase: info.phase,
            codecLabel: info.codecLabel || m.codecLabel,
            fps: info.fps,
            elapsedSec: info.elapsedSec,
            etaSec: info.etaSec,
            bytesWritten: info.bytesWritten,
          }));
        },
      });

      compositor.dispose();
      compositor = null;
      // Restore main editor preview decoders & repaint timeline playhead cleanly without touching media state
      mediaCache.rehydrateVideosAfterExport();
      playbackClock.seek(playbackClock.time, false);

      if (abortRef.current) {
        setStatus('idle');
        return;
      }

      setDownloadExt(result.ext);
      setFileSizeLabel(formatBytes(result.sizeBytes));
      setRenderMeta((m) => ({
        ...m,
        codecLabel: result.codecLabel,
        fps: result.avgFps,
        elapsedSec: result.elapsedSec,
        etaSec: 0,
        bytesWritten: result.sizeBytes,
        savedToDisk: result.savedToDisk,
        savedFileName: pickedFileName,
      }));

      if (result.blob && !result.savedToDisk) {
        const url = URL.createObjectURL(result.blob);
        setDownloadUrl(url);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeBaseName}.${result.ext}`;
        a.click();
      }

      setStatus('done');
    } catch (err) {
      compositor?.dispose();
      mediaCache.rehydrateVideosAfterExport();
      playbackClock.seek(playbackClock.time, false);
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
    mediaCache.rehydrateVideosAfterExport();
    playbackClock.seek(playbackClock.time, false);
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        abortRef.current = true;
        mediaCache.rehydrateVideosAfterExport();
        playbackClock.seek(playbackClock.time, false);
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const resolutionOptions = buildExportResolutionOptions(sequence.width || 3840, sequence.height || 2160);
  const storageModeNote =
    streamToDisk && supportsDiskStreaming
      ? 'Direct-to-Disk Stream (~32 MB RAM)'
      : exportDuration > 120 || estimatedBytes > 128 * 1024 * 1024
      ? 'Chunked Stream (Paged Memory)'
      : 'FastStart In-Memory';

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        style={{ width: 520 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-rail-header">
          <div
            id="export-modal-title"
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            <Film size={14} color="var(--fcp-blue-bright)" />
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--ink-primary)',
              }}
            >
              Export Master File · {dims.w} × {dims.h} MP4
            </span>
          </div>
          <button className="icon-btn" onClick={handleClose} aria-label="Close export modal">
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* Live GPU Render Preview Monitor during export */}
          <div
            ref={previewHostRef}
            style={{
              height: status === 'rendering' || status === 'done' ? 140 : 0,
              overflow: 'hidden',
              background: '#0d0d0e',
              borderRadius: 6,
              border: status === 'rendering' || status === 'done' ? '1px solid var(--border-card)' : 'none',
              transition: 'height 0.2s ease',
            }}
          />

          <div className="prop-row">
            <span className="prop-label">File Name</span>
            <input
              className="studio-num-input"
              style={{ width: 252 }}
              value={fileName}
              disabled={status === 'rendering'}
              onChange={(e) => setFileName(e.target.value)}
            />
          </div>

          <div className="prop-row">
            <span className="prop-label">Resolution</span>
            <div style={{ width: 252 }}>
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
              <div style={{ width: 252, display: 'flex', alignItems: 'center', gap: 6 }}>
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
            <div style={{ width: 252 }}>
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
            <div style={{ width: 252 }}>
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

          <div className="prop-row">
            <span className="prop-label">Range</span>
            <div style={{ width: 252 }}>
              <StudioSelect
                ariaLabel="Export range"
                value={rangeMode}
                disabled={status === 'rendering'}
                options={[
                  ...(hasWorkArea ? [{ value: 'workarea', label: 'Work Area (In → Out)' }] : []),
                  { value: 'full', label: 'Entire Sequence' },
                  { value: 'custom', label: 'Custom Range (Start → End)' },
                ]}
                onChange={(val) => setRangeMode(val as 'full' | 'workarea' | 'custom')}
              />
            </div>
          </div>

          {rangeMode === 'custom' && (
            <div className="prop-row">
              <span className="prop-label">Start / End (s)</span>
              <div style={{ width: 252, display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="number"
                  aria-label="Export start seconds"
                  className="studio-num-input"
                  style={{ width: '100%' }}
                  min={0}
                  max={Math.max(0, totalDuration - 0.5)}
                  step={1}
                  disabled={status === 'rendering'}
                  value={customStartSec}
                  onChange={(e) => setCustomStartSec(Math.max(0, Number(e.target.value) || 0))}
                />
                <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>→</span>
                <input
                  type="number"
                  aria-label="Export end seconds"
                  className="studio-num-input"
                  style={{ width: '100%' }}
                  min={0.5}
                  max={totalDuration}
                  step={1}
                  disabled={status === 'rendering'}
                  value={customEndSec}
                  onChange={(e) =>
                    setCustomEndSec(Math.min(totalDuration, Math.max(0.5, Number(e.target.value) || totalDuration)))
                  }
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

          {supportsDiskStreaming && (
            <div className="prop-row">
              <span className="prop-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <HardDrive size={12} color={streamToDisk ? 'var(--fcp-blue-bright)' : 'var(--ink-muted)'} />
                Stream Direct to Disk
              </span>
              <button
                type="button"
                role="switch"
                aria-label="Stream direct to disk"
                aria-checked={streamToDisk}
                className={`toggle-switch ${streamToDisk ? 'on' : ''}`}
                disabled={status === 'rendering'}
                onClick={() => {
                  userToggledDiskRef.current = true;
                  setStreamToDisk((v) => !v);
                }}
              >
                <span className="toggle-knob" />
              </button>
            </div>
          )}

          <div
            style={{
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-card)',
              borderLeft: '3px solid var(--fcp-blue)',
              borderRadius: 6,
              padding: '9px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              fontSize: 11,
              color: 'var(--ink-secondary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--ink-primary)', fontWeight: 600 }}>
                <Cpu size={12} color="var(--fcp-blue-bright)" />
                {dims.w} × {dims.h} · {fps} fps · {expectedTotalFrames.toLocaleString()}f
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                Duration: {formatTimecode(exportDuration, sequence.fps)}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                color: 'var(--ink-muted)',
                fontSize: 10.5,
              }}
            >
              <span>{storageModeNote}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>Est. Size: ~{formatBytes(estimatedBytes)}</span>
            </div>
          </div>

          {dims.w * dims.h > 3840 * 2160 && (
            <div
              style={{
                padding: '8px 10px',
                background: 'rgba(255, 159, 10, 0.1)',
                border: '1px solid rgba(255, 159, 10, 0.35)',
                borderRadius: 6,
                color: 'var(--ink-primary)',
                fontSize: 11,
                lineHeight: 1.45,
              }}
            >
              Above-4K ({dims.w} × {dims.h}) uses hardware HEVC when available; laptops without 8K hardware encoders export significantly faster at 4K UHD or 1080p.
            </div>
          )}

          {isLongForm && !streamToDisk && (
            <div
              style={{
                padding: '8px 10px',
                background: 'var(--fcp-blue-dim)',
                border: '1px solid var(--fcp-blue)',
                borderRadius: 6,
                color: 'var(--ink-primary)',
                fontSize: 11,
                lineHeight: 1.45,
              }}
            >
              {supportsDiskStreaming
                ? 'Tip: Enable "Stream Direct to Disk" above for 45–60 min 4K masters to maintain constant ~32 MB RAM.'
                : 'Long-form chunked streaming enabled. For multi-GB 4K60 renders, use Chrome/Edge desktop with File System Access for zero-RAM disk streaming.'}
            </div>
          )}

          {status === 'rendering' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--ink-primary)' }}>
                  <Loader2 size={12.5} className="animate-spin" color="var(--fcp-blue-bright)" />
                  {renderMeta.backend} · {renderMeta.codecLabel} · {renderMeta.phase} · {renderMeta.frame.toLocaleString()}/
                  {renderMeta.totalFrames.toLocaleString()}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--fcp-blue-bright)', fontWeight: 600 }}>{progress}%</span>
              </div>
              <div style={{ height: 6, borderRadius: 3, background: 'var(--bg-secondary)', border: '1px solid var(--border-card)', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${progress}%`,
                    height: '100%',
                    borderRadius: 3,
                    background: 'linear-gradient(90deg, var(--fcp-blue), var(--fcp-blue-bright))',
                    transition: 'width 0.1s linear',
                  }}
                />
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 10.5,
                  color: 'var(--ink-muted)',
                  fontFamily: 'var(--font-mono)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span>
                  {renderMeta.fps > 0.1 ? `${renderMeta.fps.toFixed(1)} fps` : 'Warming up…'}
                  {renderMeta.bytesWritten > 0 ? ` · ${formatBytes(renderMeta.bytesWritten)}` : ''}
                </span>
                <span>
                  Elapsed {formatClock(renderMeta.elapsedSec)} · ETA {formatClock(renderMeta.etaSec)}
                </span>
              </div>
            </div>
          )}

          {status === 'done' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 6,
                background: 'rgba(48, 209, 88, 0.1)',
                border: '1px solid rgba(48, 209, 88, 0.4)',
                borderLeft: '3px solid var(--fcp-green)',
                color: 'var(--fcp-green)',
                fontSize: 11,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={13.5} />
                {renderMeta.codecLabel} · {renderMeta.totalFrames.toLocaleString()}f ({fileSizeLabel || 'Ready'})
                {renderMeta.fps > 0.1 ? ` · ${renderMeta.fps.toFixed(1)} fps` : ''}
              </span>
              {renderMeta.savedToDisk ? (
                <span style={{ color: 'var(--ink-primary)', fontSize: 10.5 }}>
                  Saved to {renderMeta.savedFileName || 'disk'}
                </span>
              ) : (
                downloadUrl && (
                  <a
                    href={downloadUrl}
                    download={`${safeBaseName}.${downloadExt}`}
                    style={{
                      color: 'var(--fcp-blue-bright)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontWeight: 600,
                      textDecoration: 'underline',
                    }}
                  >
                    <Download size={12} /> Save again
                  </a>
                )
              )}
            </div>
          )}

          {status === 'error' && errorMsg && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 6,
                background: 'rgba(255, 69, 58, 0.14)',
                border: '1px solid var(--fcp-red)',
                color: 'var(--fcp-red)',
                fontSize: 11,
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
            padding: '10px 14px',
            borderTop: '1px solid var(--rule-hairline)',
            background: 'var(--bg-rail)',
          }}
        >
          <button
            className="compact-select-btn"
            style={{ height: 28, padding: '0 14px' }}
            onClick={handleClose}
          >
            {status === 'rendering' ? 'Cancel' : 'Close'}
          </button>
          <button
            className="export-btn"
            style={{ height: 28, padding: '0 16px' }}
            disabled={status === 'rendering'}
            onClick={handleStartExport}
          >
            <Download size={12.5} />
            <span>
              {status === 'done'
                ? 'Export Again'
                : streamToDisk && supportsDiskStreaming
                ? 'Stream to Disk'
                : 'Export Master'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

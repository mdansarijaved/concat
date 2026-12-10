'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Cpu, Download, Film, Loader2, X } from 'lucide-react';
import { MediaItem, Sequence } from '../types/editor';
import { HybridCompositor } from '../engine/webgpuCompositor';
import { audioEngine } from '../utils/audioEngine';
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
  const hasWorkArea =
    sequence.inPoint !== null &&
    sequence.inPoint !== undefined &&
    sequence.outPoint !== null &&
    sequence.outPoint !== undefined &&
    sequence.outPoint > sequence.inPoint;

  const [fileName, setFileName] = useState(projectName || 'ProjectOne');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '4k'>('4k');
  const [fps, setFps] = useState<number>(sequence.fps || 60);
  const [bitrateProfile, setBitrateProfile] = useState<'master' | 'high' | 'balanced'>('master');
  const [rangeMode, setRangeMode] = useState<'full' | 'workarea'>(hasWorkArea ? 'workarea' : 'full');
  const [includeAudio, setIncludeAudio] = useState(true);

  const [status, setStatus] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [renderMeta, setRenderMeta] = useState<{ backend: string; frame: number; totalFrames: number }>({
    backend: 'WebGPU',
    frame: 0,
    totalFrames: 0,
  });
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [fileSizeMb, setFileSizeMb] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortRef = useRef(false);
  const previewHostRef = useRef<HTMLDivElement>(null);

  const exportStart = rangeMode === 'workarea' && hasWorkArea ? sequence.inPoint! : 0;
  const exportEnd = rangeMode === 'workarea' && hasWorkArea ? sequence.outPoint! : totalDuration;
  const exportDuration = Math.max(0.5, exportEnd - exportStart);

  const getExportDims = () => {
    const aspect = sequence.width / Math.max(1, sequence.height);
    const baseH = resolution === '4k' ? 2160 : resolution === '1080p' ? 1080 : 720;
    if (aspect >= 1) {
      return { w: Math.round(baseH * aspect), h: baseH };
    }
    return { w: baseH, h: Math.round(baseH / aspect) };
  };

  const getBitrate = () => {
    const base = resolution === '4k' ? 35_000_000 : resolution === '1080p' ? 14_000_000 : 6_000_000;
    if (bitrateProfile === 'master') return base;
    if (bitrateProfile === 'high') return Math.round(base * 0.65);
    return Math.round(base * 0.4);
  };

  const handleStartExport = async () => {
    setStatus('rendering');
    setProgress(0);
    setErrorMsg(null);
    setFileSizeMb(null);
    abortRef.current = false;

    let compositor: HybridCompositor | null = null;
    let audioMix: { stream: MediaStream; stop: () => void } | null = null;

    try {
      const { w, h } = getExportDims();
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

      if (typeof MediaRecorder === 'undefined') {
        throw new Error('MediaRecorder is not supported in this browser.');
      }

      const videoStream = canvas.captureStream(fps);
      const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];

      if (includeAudio) {
        audioMix = audioEngine.createExportAudioMix(sequence, exportStart, exportEnd, mediaMap);
        if (audioMix) {
          tracks.push(...audioMix.stream.getAudioTracks());
        }
      }

      const combinedStream = new MediaStream(tracks);

      const candidates = [
        { mime: 'video/mp4;codecs=avc3.42E01E,mp4a.40.2', ext: 'mp4' },
        { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
        { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
        { mime: 'video/webm;codecs=vp9', ext: 'webm' },
        { mime: 'video/webm;codecs=vp8', ext: 'webm' },
        { mime: 'video/webm', ext: 'webm' },
      ];
      const chosen = candidates.find((c) => MediaRecorder.isTypeSupported(c.mime)) || {
        mime: 'video/webm',
        ext: 'webm',
      };

      const recorder = new MediaRecorder(combinedStream, {
        mimeType: chosen.mime,
        videoBitsPerSecond: getBitrate(),
      });

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise<Blob>((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: chosen.mime }));
      });

      const durationToRender = Math.min(exportDuration, 60);
      const totalFrames = Math.max(1, Math.round(durationToRender * fps));
      setRenderMeta({
        backend:
          backend === 'webgpu'
            ? 'WebGPU WGSL'
            : backend === 'webgl2'
            ? 'WebGL2 GPU'
            : 'Canvas 2D',
        frame: 0,
        totalFrames,
      });

      // Prime video elements to frame 0 of export range before starting recorder
      compositor.render(w, h, sequence, exportStart, mediaMap, { isPlaying: false });
      await new Promise((r) => window.setTimeout(r, 180));

      recorder.start();
      const startWall = performance.now();

      await new Promise<void>((resolve) => {
        const tick = () => {
          if (abortRef.current || !compositor) {
            resolve();
            return;
          }
          const elapsedSec = (performance.now() - startWall) / 1000;
          const seqTime = exportStart + elapsedSec;
          if (elapsedSec >= durationToRender) {
            // Render a crisp midpoint thumbnail frame in the preview monitor when done
            compositor.render(w, h, sequence, exportStart + durationToRender * 0.45, mediaMap);
            setProgress(100);
            setRenderMeta((m) => ({ ...m, frame: totalFrames }));
            resolve();
            return;
          }
          compositor.render(w, h, sequence, seqTime, mediaMap, { isPlaying: true });
          const curFrame = Math.min(totalFrames, Math.round(elapsedSec * fps));
          setProgress(Math.min(99, Math.round((elapsedSec / durationToRender) * 100)));
          setRenderMeta((m) => ({ ...m, frame: curFrame }));
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      recorder.stop();
      audioMix?.stop();
      const blob = await donePromise;
      compositor.dispose();

      if (abortRef.current) {
        setStatus('idle');
        return;
      }

      const url = URL.createObjectURL(blob);
      setDownloadUrl(url);
      setFileSizeMb(`${(blob.size / (1024 * 1024)).toFixed(2)} MB`);
      setStatus('done');

      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'ProjectOne'}.${chosen.ext}`;
      a.click();
    } catch (err) {
      audioMix?.stop();
      compositor?.dispose();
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
            <span>Export 4K60 Master</span>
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
                value={resolution}
                disabled={status === 'rendering'}
                options={[
                  { value: '4k', label: '4K UHD (3840 × 2160)' },
                  { value: '1080p', label: '1080p Full HD (1920 × 1080)' },
                  { value: '720p', label: '720p HD (1280 × 720)' },
                ]}
                onChange={(val) => setResolution(val as '720p' | '1080p' | '4k')}
              />
            </div>
          </div>

          <div className="prop-row">
            <span className="prop-label">Frame Rate</span>
            <div style={{ width: 240 }}>
              <StudioSelect
                ariaLabel="Export frame rate"
                value={String(fps)}
                disabled={status === 'rendering'}
                options={[
                  { value: '60', label: '60 fps (Ultra Smooth)' },
                  { value: '30', label: '30 fps (Standard)' },
                  { value: '24', label: '24 fps (Cinema)' },
                ]}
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
                  { value: 'master', label: 'Master (35 Mbps @ 4K)' },
                  { value: 'high', label: 'High (22 Mbps @ 4K)' },
                  { value: 'balanced', label: 'Balanced (14 Mbps @ 4K)' },
                ]}
                onChange={(val) => setBitrateProfile(val as 'master' | 'high' | 'balanced')}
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
              <Cpu size={12} color="#38bdf8" />
              {dims.w} × {dims.h} · {fps} fps
            </span>
            <span>Duration: {formatTimecode(exportDuration, sequence.fps)}</span>
          </div>

          {status === 'rendering' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#e5e5e5' }}>
                  <Loader2 size={13} className="animate-spin" />
                  {renderMeta.backend} · Frame {renderMeta.frame}/{renderMeta.totalFrames}
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{progress}%</span>
              </div>
              <div style={{ height: 6, borderRadius: 999, background: '#262626', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${progress}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #0ea5e9, #38bdf8)',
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
                <CheckCircle2 size={14} /> Exported · {renderMeta.backend} · {renderMeta.totalFrames} frames ({fileSizeMb || 'Ready'})
              </span>
              {downloadUrl && (
                <a
                  href={downloadUrl}
                  download={`${fileName || 'ProjectOne'}.webm`}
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

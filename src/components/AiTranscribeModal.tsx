'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Loader2,
  Mic,
  Search,
  Sparkles,
  Subtitles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { MediaItem, Sequence, TimelineClip } from '../types/editor';
import {
  RawTranscriptChunk,
  TranscriptSegment,
  WHISPER_LANGUAGES,
  WHISPER_MODEL_OPTIONS,
  WhisperModelId,
  extractSequenceAudio16k,
  formatTranscriptAsSrt,
  formatTranscriptAsVtt,
  regroupTranscriptSegments,
  whisperTranscriber,
} from '../utils/aiTranscription';
import { formatTimecode } from '../utils/timecode';
import { StudioSelect } from './StudioSelect';

interface AiTranscribeModalProps {
  projectName: string;
  sequence: Sequence;
  selectedClip: TimelineClip | null;
  mediaMap: Map<string, MediaItem>;
  totalDuration: number;
  onClose: () => void;
  onSeek: (time: number) => void;
  onTriggerImportMedia: () => void;
  onApplyCaptions: (
    segments: { startTime: number; endTime: number; text: string }[],
    stylePreset: 'pill' | 'viral' | 'cinema',
    replaceExisting: boolean
  ) => void;
}

type SourceScope = 'full' | 'selected' | 'workarea';
type CaptionStyleId = 'pill' | 'viral' | 'cinema';

export function AiTranscribeModal({
  projectName,
  sequence,
  selectedClip,
  mediaMap,
  totalDuration,
  onClose,
  onSeek,
  onTriggerImportMedia,
  onApplyCaptions,
}: AiTranscribeModalProps) {
  const hasWorkArea =
    sequence.inPoint !== null &&
    sequence.inPoint !== undefined &&
    sequence.outPoint !== null &&
    sequence.outPoint !== undefined &&
    sequence.outPoint > sequence.inPoint;

  const canUseSelectedClip = Boolean(
    selectedClip && (selectedClip.type === 'video' || selectedClip.type === 'audio') && selectedClip.mediaId
  );

  const [scope, setScope] = useState<SourceScope>(
    canUseSelectedClip ? 'selected' : hasWorkArea ? 'workarea' : 'full'
  );
  const [modelId, setModelId] = useState<WhisperModelId>('onnx-community/whisper-tiny.en');
  const [language, setLanguage] = useState<string>('auto');
  const [captionStyle, setCaptionStyle] = useState<CaptionStyleId>('pill');
  const [maxWords, setMaxWords] = useState<number>(6);
  const [replaceExisting, setReplaceExisting] = useState<boolean>(true);

  const [status, setStatus] = useState<'idle' | 'working' | 'done' | 'empty' | 'error'>('idle');
  const [phase, setPhase] = useState<string>('');
  const [progress, setProgress] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number | null>(null);

  const [rawChunks, setRawChunks] = useState<RawTranscriptChunk[]>([]);
  const [baseOffsetSec, setBaseOffsetSec] = useState<number>(0);
  const [extractedDurSec, setExtractedDurSec] = useState<number>(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedFull, setCopiedFull] = useState<boolean>(false);

  const activeModelDef =
    WHISPER_MODEL_OPTIONS.find((m) => m.id === modelId) || WHISPER_MODEL_OPTIONS[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (status === 'working') whisperTranscriber.cancel();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, status]);

  // Live-regroup captions whenever Max Words slider adjusts (no re-transcription needed!)
  const handleChangeMaxWords = (nextMax: number) => {
    setMaxWords(nextMax);
    if (rawChunks.length > 0) {
      setSegments(regroupTranscriptSegments(rawChunks, baseOffsetSec, extractedDurSec, nextMax));
    }
  };

  const handleStartTranscription = async () => {
    setStatus('working');
    setErrorMsg(null);
    setElapsedSec(null);
    setProgress(4);
    setPhase('Extracting 16 kHz mono audio…');
    const t0 = performance.now();

    try {
      const startTime = scope === 'workarea' && hasWorkArea ? sequence.inPoint! : 0;
      const endTime = scope === 'workarea' && hasWorkArea ? sequence.outPoint! : totalDuration;
      const onlyClipId = scope === 'selected' && canUseSelectedClip ? selectedClip!.id : null;

      const extracted = await extractSequenceAudio16k(sequence, mediaMap, {
        startTime,
        endTime,
        onlyClipId,
      });

      if (!extracted.hasRealAudio || extracted.pcm16k.length < 1600) {
        setStatus('empty');
        setPhase('');
        setProgress(0);
        return;
      }

      setBaseOffsetSec(extracted.startTime);
      setExtractedDurSec(extracted.duration);
      setPhase('Initializing on-device Whisper…');
      setProgress(15);

      const res = await whisperTranscriber.transcribe(extracted.pcm16k, {
        modelId,
        language: activeModelDef.multilingual ? language : undefined,
        onProgress: (p, pct) => {
          setPhase(p);
          setProgress(pct);
        },
      });

      const grouped = regroupTranscriptSegments(
        res.chunks,
        extracted.startTime,
        extracted.duration,
        maxWords
      );
      setRawChunks(res.chunks);
      setSegments(grouped);
      setElapsedSec((performance.now() - t0) / 1000);
      setProgress(100);
      setPhase('Complete');
      setStatus('done');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transcription failed');
      setStatus('error');
    }
  };

  const handleCancel = () => {
    if (status === 'working') {
      whisperTranscriber.cancel();
      setStatus('idle');
      setPhase('');
      setProgress(0);
    } else {
      onClose();
    }
  };

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter((s) => s.text.toLowerCase().includes(q));
  }, [segments, searchQuery]);

  const downloadSubtitleFile = (format: 'srt' | 'vtt') => {
    if (segments.length === 0) return;
    const content = format === 'srt' ? formatTranscriptAsSrt(segments) : formatTranscriptAsVtt(segments);
    const mime = format === 'srt' ? 'application/x-subrip' : 'text/vtt';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const safeName = (projectName || 'ProjectOne').replace(/[^a-zA-Z0-9_-]/g, '_');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyFullText = async () => {
    const full = segments.map((s) => s.text.trim()).join(' ');
    if (!full) return;
    try {
      await navigator.clipboard.writeText(full);
      setCopiedFull(true);
      window.setTimeout(() => setCopiedFull(false), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleApply = () => {
    if (segments.length === 0) return;
    onApplyCaptions(segments, captionStyle, replaceExisting);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={handleCancel}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-transcribe-title"
        style={{ width: 650, maxWidth: '94vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-rail-header">
          <div
            id="ai-transcribe-title"
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            <Subtitles size={14} color="var(--fcp-blue-bright)" />
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--ink-primary)',
              }}
            >
              Captions &amp; Transcription
            </span>
            <span className="spec-chip">
              Local Whisper
            </span>
          </div>
          <button className="icon-btn" onClick={handleCancel} aria-label="Close transcription modal">
            <X size={14} />
          </button>
        </div>

        {/* Configuration Controls */}
        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10, borderBottom: '1px solid var(--rule-hairline)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="prop-label">Audio Source</span>
              <StudioSelect
                ariaLabel="Transcription source"
                value={scope}
                disabled={status === 'working'}
                options={[
                  ...(canUseSelectedClip
                    ? [{ value: 'selected', label: `Selected Clip (${selectedClip!.name.slice(0, 22)})` }]
                    : []),
                  ...(hasWorkArea ? [{ value: 'workarea', label: 'Work Area (In → Out)' }] : []),
                  { value: 'full', label: 'Entire Sequence Audio' },
                ]}
                onChange={(val) => setScope(val as SourceScope)}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="prop-label">Whisper Model (100% Local)</span>
              <StudioSelect
                ariaLabel="Whisper model"
                value={modelId}
                disabled={status === 'working'}
                options={WHISPER_MODEL_OPTIONS.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(val) => setModelId(val as WhisperModelId)}
              />
            </div>
          </div>

          {activeModelDef.multilingual && (
            <div className="prop-row">
              <span className="prop-label">Spoken Language</span>
              <div style={{ width: 252 }}>
                <StudioSelect
                  ariaLabel="Spoken language"
                  value={language}
                  disabled={status === 'working'}
                  options={WHISPER_LANGUAGES}
                  onChange={setLanguage}
                />
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'center' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="prop-label">Caption Style</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                {(
                  [
                    ['pill', 'Studio Pill'],
                    ['viral', 'Viral Pop'],
                    ['cinema', 'Cinema'],
                  ] as [CaptionStyleId, string][]
                ).map(([id, label]) => {
                  const active = captionStyle === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`anim-preset-chip ${active ? 'active' : ''}`}
                      style={{
                        justifyContent: 'center',
                        padding: '5px 4px',
                      }}
                      onClick={() => setCaptionStyle(id)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="prop-label">Max Words / Caption</span>
                <span className="unit-suffix" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {maxWords} words
                </span>
              </div>
              <input
                type="range"
                className="studio-range"
                min={2}
                max={12}
                value={maxWords}
                onChange={(e) => handleChangeMaxWords(Number(e.target.value))}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: 'var(--ink-secondary)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={replaceExisting}
                onChange={(e) => setReplaceExisting(e.target.checked)}
                style={{ accentColor: 'var(--fcp-blue)' }}
              />
              <span>Replace overlapping text clips in this range</span>
            </label>

            <button
              type="button"
              className="export-btn"
              style={{ height: 28, padding: '0 14px', gap: 6 }}
              disabled={status === 'working'}
              onClick={() => void handleStartTranscription()}
            >
              {status === 'working' ? (
                <>
                  <Loader2 size={12.5} className="animate-spin" />
                  <span>Transcribing…</span>
                </>
              ) : (
                <>
                  <Sparkles size={12.5} />
                  <span>{segments.length > 0 ? 'Re-Transcribe' : 'Transcribe Audio'}</span>
                </>
              )}
            </button>
          </div>

          {status === 'working' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 2 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--ink-primary)' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Loader2 size={12} className="animate-spin" color="var(--fcp-blue-bright)" />
                  {phase}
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
                    transition: 'width 0.15s ease',
                  }}
                />
              </div>
            </div>
          )}

          {status === 'empty' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '9px 12px',
                borderRadius: 6,
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-card)',
                borderLeft: '3px solid var(--fcp-yellow)',
                color: 'var(--ink-primary)',
                fontSize: 11,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Mic size={13} color="var(--fcp-yellow)" style={{ flexShrink: 0 }} />
                <span>
                  No real spoken audio track found in this range. Import a video/audio file with speech or record a voiceover first.
                </span>
              </span>
              <button
                type="button"
                className="compact-select-btn"
                style={{ height: 26, padding: '0 10px', gap: 5, flexShrink: 0 }}
                onClick={() => {
                  onClose();
                  onTriggerImportMedia();
                }}
              >
                <Upload size={11.5} />
                <span>Import Media</span>
              </button>
            </div>
          )}

          {status === 'error' && errorMsg && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                padding: '8px 11px',
                borderRadius: 6,
                background: 'rgba(255, 69, 58, 0.14)',
                border: '1px solid var(--fcp-red)',
                color: 'var(--fcp-red)',
                fontSize: 11,
              }}
            >
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Editable Transcript Workspace */}
        <div style={{ flex: 1, minHeight: 170, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {segments.length > 0 ? (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 14px',
                  background: 'var(--bg-secondary)',
                  borderBottom: '1px solid var(--rule-hairline)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--ink-secondary)' }}>
                  <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>{segments.length} Captions</span>
                  {elapsedSec !== null && (
                    <span style={{ color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                      {elapsedSec.toFixed(1)}s
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div className="search-input-wrap" style={{ width: 175 }}>
                    <Search size={11} color="var(--ink-muted)" />
                    <input
                      className="search-input"
                      placeholder="Search transcript…"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="compact-select-btn"
                    style={{ height: 24, padding: '0 8px', gap: 4 }}
                    onClick={() => void handleCopyFullText()}
                    title="Copy full plain-text transcript"
                  >
                    {copiedFull ? <Check size={11} color="var(--fcp-green)" /> : <Copy size={11} />}
                    <span>{copiedFull ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    className="compact-select-btn"
                    style={{ height: 24, padding: '0 8px', gap: 4 }}
                    onClick={() => downloadSubtitleFile('srt')}
                    title="Export standard SubRip (.srt)"
                  >
                    <Download size={11} />
                    <span>.srt</span>
                  </button>
                  <button
                    type="button"
                    className="compact-select-btn"
                    style={{ height: 24, padding: '0 8px', gap: 4 }}
                    onClick={() => downloadSubtitleFile('vtt')}
                    title="Export WebVTT (.vtt)"
                  >
                    <Download size={11} />
                    <span>.vtt</span>
                  </button>
                </div>
              </div>

              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '8px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {filteredSegments.map((seg) => (
                  <div
                    key={seg.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '5px 8px',
                      borderRadius: 6,
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border-card)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onSeek(seg.startTime)}
                      title="Jump playhead to this caption"
                      style={{
                        flexShrink: 0,
                        padding: '3px 7px',
                        borderRadius: 4,
                        background: 'var(--fcp-blue-dim)',
                        border: '1px solid var(--fcp-blue)',
                        color: 'var(--fcp-blue-bright)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 10,
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        cursor: 'pointer',
                      }}
                    >
                      {formatTimecode(seg.startTime, sequence.fps)}
                    </button>
                    <input
                      className="studio-num-input"
                      style={{ flex: 1, textAlign: 'left', padding: '4px 8px', fontSize: 11.5, fontFamily: 'var(--font-ui)' }}
                      value={seg.text}
                      aria-label="Edit caption text"
                      onChange={(e) => {
                        const val = e.target.value;
                        setSegments((prev) =>
                          prev.map((item) => (item.id === seg.id ? { ...item, text: val } : item))
                        );
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 24, height: 24, flexShrink: 0 }}
                      title="Delete caption segment"
                      onClick={() => setSegments((prev) => prev.filter((item) => item.id !== seg.id))}
                    >
                      <Trash2 size={11.5} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '28px 24px',
                gap: 6,
                textAlign: 'center',
                color: 'var(--ink-muted)',
              }}
            >
              <Subtitles size={22} color="var(--fcp-blue-bright)" />
              <div style={{ fontSize: 12.5, color: 'var(--ink-primary)', fontWeight: 600 }}>
                Ready to transcribe speech privately on-device
              </div>
              <div style={{ fontSize: 11.5, maxWidth: 440, lineHeight: 1.5 }}>
                Click <strong>Transcribe Audio</strong> to run Whisper locally in a background Web Worker.
                Edit any line, jump to timestamps, export <code>.srt</code>/<code>.vtt</code>, or apply synced captions straight to your timeline.
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            padding: '10px 14px',
            borderTop: '1px solid var(--rule-hairline)',
            background: 'var(--bg-rail)',
          }}
        >
          <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
            {activeModelDef.meta}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="compact-select-btn"
              style={{ height: 28, padding: '0 14px' }}
              onClick={handleCancel}
            >
              {status === 'working' ? 'Cancel' : 'Close'}
            </button>
            <button
              className="export-btn"
              style={{ height: 28, padding: '0 16px' }}
              disabled={segments.length === 0 || status === 'working'}
              onClick={handleApply}
            >
              <Subtitles size={12.5} />
              <span>
                {segments.length > 0
                  ? `Apply ${segments.length} Captions`
                  : 'Apply Captions'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

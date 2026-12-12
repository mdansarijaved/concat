import type { MediaItem, Sequence, TimelineClip } from '../types/editor';
import type { WhisperModelId } from '../workers/whisperWorker';
import { mediaCache } from './mediaLoader';
import { clamp, uid } from './timecode';

export type { WhisperModelId };

export interface RawTranscriptChunk {
  text: string;
  start: number; // seconds relative to extracted window start
  end: number | null;
}

export interface TranscriptSegment {
  id: string;
  startTime: number; // absolute sequence time in seconds
  endTime: number;
  text: string;
}

export interface WhisperModelOption {
  id: WhisperModelId;
  label: string;
  meta: string;
  multilingual: boolean;
}

export const WHISPER_MODEL_OPTIONS: WhisperModelOption[] = [
  {
    id: 'onnx-community/whisper-tiny.en',
    label: 'Whisper Tiny · English (Bundled Offline)',
    meta: 'Fastest · Pre-bundled locally · 0 CDN needed',
    multilingual: false,
  },
  {
    id: 'onnx-community/whisper-tiny',
    label: 'Whisper Tiny · Multilingual (99 Languages)',
    meta: 'English, Hindi, Spanish, French, Japanese & more',
    multilingual: true,
  },
  {
    id: 'onnx-community/whisper-base.en',
    label: 'Whisper Base · English (Higher Accuracy)',
    meta: 'Improved punctuation & accents (~75 MB cached)',
    multilingual: false,
  },
];

export const WHISPER_LANGUAGES = [
  { value: 'auto', label: 'Auto-Detect Language' },
  { value: 'english', label: 'English' },
  { value: 'hindi', label: 'Hindi' },
  { value: 'spanish', label: 'Spanish' },
  { value: 'french', label: 'French' },
  { value: 'german', label: 'German' },
  { value: 'japanese', label: 'Japanese' },
  { value: 'korean', label: 'Korean' },
  { value: 'portuguese', label: 'Portuguese' },
  { value: 'arabic', label: 'Arabic' },
  { value: 'chinese', label: 'Chinese' },
];

export interface ExtractedAudioWindow {
  pcm16k: Float32Array;
  startTime: number;
  duration: number;
  hasRealAudio: boolean;
  sourceDescription: string;
}

/**
 * Extracts 16 kHz mono Float32 PCM cleanly from either a single selected video/audio clip
 * or a full/work-area timeline range (chunked to stay memory-safe on 45–60 min timelines).
 * Deliberately ignores synthetic demo tone placeholders so Whisper only runs on genuine audio.
 */
export async function extractSequenceAudio16k(
  sequence: Sequence,
  mediaMap: Map<string, MediaItem>,
  options: {
    startTime: number;
    endTime: number;
    onlyClipId?: string | null;
  }
): Promise<ExtractedAudioWindow> {
  const TARGET_SR = 16000;
  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;

  if (!OfflineCtx) {
    throw new Error('OfflineAudioContext is not supported in this browser.');
  }

  const trackMap = new Map(sequence.tracks.map((t) => [t.id, t]));
  const hasSoloTrack = sequence.tracks.some((t) => Boolean(t.solo));

  let candidateClips: TimelineClip[];
  let startTime = Math.max(0, options.startTime);
  let endTime = Math.max(startTime + 0.1, options.endTime);
  let sourceDescription = 'Sequence Audio';

  if (options.onlyClipId) {
    const clip = sequence.clips.find((c) => c.id === options.onlyClipId);
    if (!clip) {
      return { pcm16k: new Float32Array(0), startTime: 0, duration: 0, hasRealAudio: false, sourceDescription: 'No clip' };
    }
    candidateClips = [clip];
    startTime = clip.startTime;
    endTime = clip.startTime + clip.duration;
    sourceDescription = clip.name;
  } else {
    candidateClips = sequence.clips.filter((clip) => {
      const trk = trackMap.get(clip.trackId);
      if (
        clip.disabled ||
        trk?.muted ||
        (hasSoloTrack && !trk?.solo) ||
        (clip.type !== 'audio' && clip.type !== 'video') ||
        clip.audio?.muted
      ) {
        return false;
      }
      const clipEnd = clip.startTime + clip.duration;
      return clipEnd > startTime && clip.startTime < endTime && Boolean(clip.mediaId);
    });
  }

  // Decode all real audio/video source buffers once upfront
  const uniqueMedia = new Map<string, MediaItem>();
  for (const clip of candidateClips) {
    if (!clip.mediaId) continue;
    const media = mediaMap.get(clip.mediaId);
    if (media && media.url && !media.offline) {
      uniqueMedia.set(media.id, media);
    }
  }

  await Promise.all(
    Array.from(uniqueMedia.values()).map((media) => mediaCache.ensureAudioDecoded(media))
  );

  // Filter strictly to clips that have real decoded AudioBuffers
  const realClips = candidateClips.filter(
    (c) => c.mediaId && Boolean(mediaCache.getAudioBuffer(c.mediaId))
  );

  const duration = Math.max(0.1, endTime - startTime);
  if (realClips.length === 0) {
    return {
      pcm16k: new Float32Array(0),
      startTime,
      duration,
      hasRealAudio: false,
      sourceDescription,
    };
  }

  // Render in 60-second 16kHz mono windows (~3.8 MB each) so even 45–60 min timelines stay low-RAM
  const totalSamples = Math.max(1, Math.ceil(duration * TARGET_SR));
  const outPcm = new Float32Array(totalSamples);
  const CHUNK_SEC = 60;

  for (let offsetSec = 0; offsetSec < duration; offsetSec += CHUNK_SEC) {
    const winStart = startTime + offsetSec;
    const winDur = Math.min(CHUNK_SEC, duration - offsetSec);
    const winEnd = winStart + winDur;
    const winSamples = Math.max(1, Math.min(totalSamples - Math.round(offsetSec * TARGET_SR), Math.ceil(winDur * TARGET_SR)));

    const offlineCtx = new OfflineCtx(1, winSamples, TARGET_SR);
    let scheduled = 0;

    for (const clip of realClips) {
      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= winStart || clip.startTime >= winEnd) continue;
      const buffer = clip.mediaId ? mediaCache.getAudioBuffer(clip.mediaId) : undefined;
      if (!buffer) continue;

      const src = offlineCtx.createBufferSource();
      src.buffer = buffer;
      const speed = clamp(clip.audio?.speed ?? 1, 0.25, 4);
      src.playbackRate.value = speed;

      const gain = offlineCtx.createGain();
      gain.gain.value = clamp((clip.audio?.volume ?? 100) / 100, 0, 2);
      src.connect(gain);
      gain.connect(offlineCtx.destination);

      const when = Math.max(0, clip.startTime - winStart);
      const offsetInClip = Math.max(0, winStart - clip.startTime);
      const sliceDur = Math.max(0.01, Math.min(clipEnd, winEnd) - Math.max(clip.startTime, winStart));
      const bufOffset = clamp(clip.trimStart + offsetInClip * speed, 0, Math.max(0.01, buffer.duration - 0.01));

      try {
        src.start(when, bufOffset);
        src.stop(when + sliceDur);
        scheduled++;
      } catch {
        // ignore bounds
      }
    }

    if (scheduled > 0) {
      const rendered = await offlineCtx.startRendering();
      const ch = rendered.getChannelData(0);
      const dstOffset = Math.round(offsetSec * TARGET_SR);
      const copyLen = Math.min(ch.length, outPcm.length - dstOffset);
      if (copyLen > 0) {
        outPcm.set(ch.subarray(0, copyLen), dstOffset);
      }
    }
  }

  return {
    pcm16k: outPcm,
    startTime,
    duration,
    hasRealAudio: true,
    sourceDescription,
  };
}

/**
 * Splits raw Whisper phrase segments into clean, punchy, rhythmically timed caption cards
 * respecting `maxWordsPerCaption` and natural sentence punctuation.
 */
export function regroupTranscriptSegments(
  rawChunks: RawTranscriptChunk[],
  baseOffsetSec: number,
  totalDurationSec: number,
  maxWordsPerCaption = 6
): TranscriptSegment[] {
  const safeMax = Math.max(1, Math.min(20, Math.round(maxWordsPerCaption)));
  const out: TranscriptSegment[] = [];

  for (let i = 0; i < rawChunks.length; i++) {
    const ch = rawChunks[i];
    const cleanText = ch.text.replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    const nextStart = rawChunks[i + 1]?.start;
    const rawStart = Math.max(0, ch.start);
    const rawEnd =
      typeof ch.end === 'number' && ch.end > rawStart + 0.08
        ? ch.end
        : typeof nextStart === 'number' && nextStart > rawStart + 0.1
        ? nextStart
        : Math.min(totalDurationSec, rawStart + Math.max(1.2, cleanText.split(' ').length * 0.36));

    const words = cleanText.split(' ').filter(Boolean);
    if (words.length <= safeMax) {
      out.push({
        id: uid('seg'),
        startTime: baseOffsetSec + rawStart,
        endTime: baseOffsetSec + Math.max(rawStart + 0.35, rawEnd),
        text: cleanText,
      });
      continue;
    }

    // Group words cleanly up to safeMax, preferring splits right after punctuation (. , ! ? ; :)
    const groups: string[] = [];
    let current: string[] = [];
    for (let w = 0; w < words.length; w++) {
      current.push(words[w]);
      const endsPunct = /[.!?;,]$/.test(words[w]);
      if (current.length >= safeMax || (endsPunct && current.length >= Math.max(2, Math.floor(safeMax * 0.6)))) {
        groups.push(current.join(' '));
        current = [];
      }
    }
    if (current.length > 0) {
      if (current.length === 1 && groups.length > 0) {
        groups[groups.length - 1] = `${groups[groups.length - 1]} ${current[0]}`;
      } else {
        groups.push(current.join(' '));
      }
    }

    // Weight sub-segment durations proportionally by character count for natural speech cadence
    const totalChars = groups.reduce((acc, g) => acc + Math.max(2, g.length), 0);
    const span = Math.max(0.4, rawEnd - rawStart);
    let cursor = rawStart;

    groups.forEach((g, idx) => {
      const share = Math.max(2, g.length) / Math.max(1, totalChars);
      const segDur = idx === groups.length - 1 ? Math.max(0.25, rawEnd - cursor) : Math.max(0.25, span * share);
      const segEnd = Math.min(rawEnd, cursor + segDur);
      out.push({
        id: uid('seg'),
        startTime: baseOffsetSec + cursor,
        endTime: baseOffsetSec + Math.max(cursor + 0.25, segEnd),
        text: g,
      });
      cursor = segEnd;
    });
  }

  return out;
}

function formatSrtTime(sec: number): string {
  const safe = Math.max(0, sec);
  const ms = Math.round(safe * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(',', '.');
}

export function formatTranscriptAsSrt(segments: TranscriptSegment[]): string {
  return segments
    .map((seg, i) => `${i + 1}\n${formatSrtTime(seg.startTime)} --> ${formatSrtTime(seg.endTime)}\n${seg.text.trim()}\n`)
    .join('\n');
}

export function formatTranscriptAsVtt(segments: TranscriptSegment[]): string {
  const body = segments
    .map((seg) => `${formatVttTime(seg.startTime)} --> ${formatVttTime(seg.endTime)}\n${seg.text.trim()}\n`)
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

class WhisperTranscriptionClient {
  private worker: Worker | null = null;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/whisperWorker.ts', import.meta.url), {
        type: 'module',
      });
    }
    return this.worker;
  }

  transcribe(
    pcm16k: Float32Array,
    options: {
      modelId: WhisperModelId;
      language?: string;
      onProgress?: (phase: string, progress: number) => void;
    }
  ): Promise<{ fullText: string; chunks: RawTranscriptChunk[] }> {
    const worker = this.ensureWorker();
    const jobId = uid('asr');

    return new Promise((resolve, reject) => {
      const onMessage = (ev: MessageEvent) => {
        const data = ev.data;
        if (!data || data.jobId !== jobId) return;
        if (data.type === 'status') {
          options.onProgress?.(data.phase || 'Transcribing…', data.progress ?? 50);
        } else if (data.type === 'done') {
          cleanup();
          resolve({
            fullText: data.fullText || '',
            chunks: Array.isArray(data.chunks) ? data.chunks : [],
          });
        } else if (data.type === 'error') {
          cleanup();
          reject(new Error(data.message || 'Whisper transcription failed'));
        }
      };

      const onError = (err: ErrorEvent) => {
        cleanup();
        // Reset worker so next attempt starts fresh
        this.worker?.terminate();
        this.worker = null;
        reject(new Error(err.message || 'Transcription worker crashed'));
      };

      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      };

      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);

      // Transfer a cloned Float32Array buffer to the worker cleanly
      const copy = new Float32Array(pcm16k.length);
      copy.set(pcm16k);
      worker.postMessage(
        {
          type: 'transcribe',
          jobId,
          modelId: options.modelId,
          language: options.language,
          audio: copy,
          sampleRate: 16000,
        },
        [copy.buffer]
      );
    });
  }

  cancel() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

export const whisperTranscriber = new WhisperTranscriptionClient();

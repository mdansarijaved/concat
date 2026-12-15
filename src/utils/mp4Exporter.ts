import { Muxer, ArrayBufferTarget, StreamTarget } from 'mp4-muxer';
import type { MediaItem, Sequence, TimelineClip } from '../types/editor';
import { HybridCompositor } from '../engine/webgpuCompositor';
import { aiSegmentationEngine } from '../engine/aiSegmentation';
import { audioEngine } from './audioEngine';
import { mediaCache } from './mediaLoader';
import { clampEvenDimension } from '../data/resolutionPresets';
import { clamp } from './timecode';

export interface ExportWritableFileStream {
  write: (data: { type: 'write'; data: Uint8Array<ArrayBuffer>; position: number }) => Promise<void>;
  close: () => Promise<void>;
  abort?: (reason?: unknown) => Promise<void>;
}

export interface ExportProgressInfo {
  frame: number;
  totalFrames: number;
  phase: string;
  fps: number;
  elapsedSec: number;
  etaSec: number | null;
  bytesWritten: number;
  codecLabel?: string;
}

export type ExportStorageMode = 'disk-stream' | 'chunked-memory' | 'faststart-memory' | 'webm-fallback';

export interface Mp4ExportOptions {
  compositor: HybridCompositor;
  sequence: Sequence;
  mediaMap: Map<string, MediaItem>;
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  startTime: number;
  endTime: number;
  includeAudio: boolean;
  canvas: HTMLCanvasElement;
  writableStream?: ExportWritableFileStream | null;
  shouldAbort: () => boolean;
  onProgress: (info: ExportProgressInfo) => void;
}

export interface Mp4ExportResult {
  blob?: Blob;
  savedToDisk: boolean;
  sizeBytes: number;
  ext: 'mp4' | 'webm';
  mimeType: string;
  codecLabel: string;
  storageMode: ExportStorageMode;
  elapsedSec: number;
  avgFps: number;
}

interface SelectedVideoEncoderConfig {
  config: VideoEncoderConfig;
  muxerCodec: 'avc' | 'hevc';
  label: string;
  isHardware: boolean;
}

interface SelectedAudioEncoderConfig {
  config: AudioEncoderConfig;
  sampleRate: number;
}

/**
 * Paged in-memory random-access writer for StreamTarget when exporting long timelines
 * without File System Access API. Avoids giant single contiguous ArrayBuffer reallocations
 * while supporting mp4-muxer's final mdat header patch at position ~28.
 */
class ChunkedBlobWriter {
  private readonly pageSize: number;
  private pages: Uint8Array<ArrayBuffer>[] = [];
  public totalSize = 0;

  constructor(pageSize = 8 * 1024 * 1024) {
    this.pageSize = pageSize;
  }

  write(data: Uint8Array, position: number) {
    let srcOffset = 0;
    let remaining = data.byteLength;
    let pos = position;

    while (remaining > 0) {
      const pageIndex = Math.floor(pos / this.pageSize);
      const pageOffset = pos % this.pageSize;
      while (this.pages.length <= pageIndex) {
        this.pages.push(new Uint8Array(this.pageSize));
      }
      const copyLen = Math.min(remaining, this.pageSize - pageOffset);
      this.pages[pageIndex].set(data.subarray(srcOffset, srcOffset + copyLen), pageOffset);
      srcOffset += copyLen;
      remaining -= copyLen;
      pos += copyLen;
    }

    if (position + data.byteLength > this.totalSize) {
      this.totalSize = position + data.byteLength;
    }
  }

  toBlob(mimeType: string): Blob {
    if (this.totalSize === 0 || this.pages.length === 0) {
      return new Blob([], { type: mimeType });
    }
    const parts: BlobPart[] = [];
    let left = this.totalSize;
    for (let i = 0; i < this.pages.length && left > 0; i++) {
      const page = this.pages[i];
      if (left >= page.byteLength) {
        parts.push(page);
        left -= page.byteLength;
      } else {
        parts.push(page.subarray(0, left));
        left = 0;
      }
    }
    const blob = new Blob(parts, { type: mimeType });
    this.pages = [];
    return blob;
  }

  clear() {
    this.pages = [];
    this.totalSize = 0;
  }
}

async function selectVideoEncoderCandidates(
  rawWidth: number,
  rawHeight: number,
  fps: number,
  bitrate: number
): Promise<SelectedVideoEncoderConfig[]> {
  if (typeof VideoEncoder === 'undefined') return [];

  const width = clampEvenDimension(rawWidth);
  const height = clampEvenDimension(rawHeight);
  const pixels = width * height;
  const isAbove4K = pixels > 4096 * 2304;

  // Ordered H.264 AVC Level candidates so encoders and QuickTime Player accept every resolution cleanly
  const avcCodecs = isAbove4K
    ? ['avc1.64003E', 'avc1.64003C', 'avc1.4D003E', 'avc1.640034']
    : pixels > 1920 * 1080
    ? ['avc1.640034', 'avc1.640033', 'avc1.4D0034', 'avc1.4D0033', 'avc1.64002A']
    : ['avc1.64002A', 'avc1.640028', 'avc1.4D002A', 'avc1.42E028', 'avc1.64001F'];

  // QuickTime, Windows & VLC natively play hvc1 HEVC — essential for 6K/8K hardware encoding
  // where H.264 hardware encoders cap at 4K and would otherwise fall back to ultra-slow CPU OpenH264!
  const hevcCodecs = ['hvc1.1.6.L153.B0', 'hvc1.1.6.L150.B0', 'hvc1.1.6.L180.B0'];

  const accelModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference', 'prefer-software'];
  const codecGroups: Array<{ kind: 'avc' | 'hevc'; list: string[] }> = isAbove4K
    ? [
        { kind: 'hevc', list: hevcCodecs },
        { kind: 'avc', list: avcCodecs },
      ]
    : [
        { kind: 'avc', list: avcCodecs },
        { kind: 'hevc', list: hevcCodecs },
      ];

  const results: SelectedVideoEncoderConfig[] = [];
  const seenKeys = new Set<string>();

  // Always try hardware across BOTH AVC & HEVC before falling back to no-preference or software CPU!
  for (const hardwareAcceleration of accelModes) {
    const accelTag =
      hardwareAcceleration === 'prefer-hardware'
        ? 'HW'
        : hardwareAcceleration === 'prefer-software'
        ? 'CPU'
        : 'Auto';

    for (const group of codecGroups) {
      for (const codec of group.list) {
        // Use latencyMode: 'realtime' to prevent B-frame lookahead deadlocks (queue stalls)
        // on Windows MediaFoundation, Intel QuickSync, NVENC, OpenH264 & macOS VideoToolbox.
        const cfg: VideoEncoderConfig =
          group.kind === 'avc'
            ? {
                codec,
                width,
                height,
                bitrate,
                framerate: fps,
                latencyMode: 'realtime',
                hardwareAcceleration,
                avc: { format: 'avc' },
              }
            : {
                codec,
                width,
                height,
                bitrate,
                framerate: fps,
                latencyMode: 'realtime',
                hardwareAcceleration,
              };
        try {
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support.supported) {
            const finalCfg = support.config || cfg;
            const key = `${group.kind}|${finalCfg.codec}|${finalCfg.hardwareAcceleration || hardwareAcceleration}`;
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              results.push({
                config: finalCfg,
                muxerCodec: group.kind,
                label: `${group.kind === 'avc' ? 'H.264' : 'HEVC'} ${accelTag}`,
                isHardware: hardwareAcceleration === 'prefer-hardware',
              });
              // One working codec per (accelMode, codecGroup) is enough as a fallback tier
              break;
            }
          }
        } catch {
          // try next
        }
      }
    }
  }

  return results;
}

async function selectAudioEncoderConfig(): Promise<SelectedAudioEncoderConfig | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  const candidates: AudioEncoderConfig[] = [
    { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 },
    { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128_000 },
    { codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2, bitrate: 128_000 },
  ];
  for (const cfg of candidates) {
    try {
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (support.supported) {
        const finalCfg = support.config || cfg;
        return { config: finalCfg, sampleRate: finalCfg.sampleRate || 48000 };
      }
    } catch {
      // try next
    }
  }
  return null;
}

function getSafeVideoTarget(video: HTMLVideoElement, desiredTime: number): number {
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 60;
  return Math.min(Math.max(0, desiredTime), Math.max(0.01, dur - 0.04));
}

function waitVideoReadyState(video: HTMLVideoElement, timeoutMs = 3000): Promise<void> {
  if (video.readyState >= 2) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer = 0;
    const finish = () => {
      window.clearTimeout(timer);
      video.removeEventListener('canplay', finish);
      video.removeEventListener('loadeddata', finish);
      video.removeEventListener('error', finish);
      resolve();
    };
    video.addEventListener('canplay', finish, { once: true });
    video.addEventListener('loadeddata', finish, { once: true });
    video.addEventListener('error', finish, { once: true });
    timer = window.setTimeout(finish, timeoutMs);
  });
}

function waitVideoSeeked(video: HTMLVideoElement, timeoutMs = 1200): Promise<boolean> {
  if (!video.seeking && video.readyState >= 2) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let timer = 0;
    let graceTimer = 0;
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      window.clearTimeout(graceTimer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('canplay', checkReady);
      video.removeEventListener('loadeddata', checkReady);
      video.removeEventListener('error', onErr);
    };
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ok);
    };
    const checkReady = () => {
      if (!video.seeking && video.readyState >= 2) {
        done(true);
      }
    };
    const onSeeked = () => {
      if (!video.seeking) {
        if (video.readyState >= 2) {
          done(true);
        } else if (!graceTimer) {
          // On some Windows/macOS builds seeked fires while readyState briefly drops to 1;
          // wait briefly for frame decode instead of stalling for the full timeout.
          graceTimer = window.setTimeout(() => done(true), 140);
        }
      }
    };
    const onErr = () => done(false);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('canplay', checkReady);
    video.addEventListener('loadeddata', checkReady);
    video.addEventListener('error', onErr, { once: true });
    timer = window.setTimeout(() => done(false), timeoutMs);
  });
}

async function primeVideoDecoderSink(video: HTMLVideoElement): Promise<void> {
  video.muted = true;
  video.playsInline = true;
  try {
    await video.play();
    await new Promise<void>((r) => window.setTimeout(r, 35));
  } catch {
    // ignore autoplay restriction if any
  } finally {
    video.pause();
  }
}

/**
 * Sliding-window LRU isolated DOM-mounted <video> decoder pool for export.
 * - Isolates export seeks from PreviewPanel playback listeners.
 * - Lazily spawns & pre-warms decoders only for clips active or entering [seqTime, seqTime + 8s].
 * - Evicts finished decoders beyond `maxPoolSize` so 45–60 min timelines with 50–150 unique 4K
 *   source files never exhaust Chrome's hardware VideoToolbox decoder limit (~12–16 active decoders).
 */
class SlidingExportVideoPool {
  private readonly maxPoolSize: number;
  private readonly lookaheadSec: number;
  private readonly sortedVideoClips: TimelineClip[];
  private readonly mediaMap: Map<string, MediaItem>;
  private readonly videos = new Map<string, HTMLVideoElement>();
  private readonly loadingPromises = new Map<string, Promise<HTMLVideoElement | null>>();
  private readonly lastUsedAt = new Map<string, number>();
  private readonly activeClipByMedia = new Map<string, string>();
  private readonly seekTimeoutCount = new Map<string, number>();
  private host: HTMLDivElement | null = null;
  private clipCursor = 0;
  private disposed = false;

  constructor(
    sequence: Sequence,
    startTime: number,
    endTime: number,
    mediaMap: Map<string, MediaItem>,
    maxPoolSize = 5,
    lookaheadSec = 8
  ) {
    this.mediaMap = mediaMap;
    this.maxPoolSize = maxPoolSize;
    this.lookaheadSec = lookaheadSec;

    const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
    this.sortedVideoClips = sequence.clips
      .filter((clip) => {
        if (clip.disabled || clip.type !== 'video' || !clip.mediaId) return false;
        if (!visibleTrackIds.has(clip.trackId)) return false;
        const clipEnd = clip.startTime + clip.duration;
        if (clipEnd < startTime || clip.startTime > endTime) return false;
        const media = mediaMap.get(clip.mediaId);
        return Boolean(media && !media.isDemoStillVideo && media.url);
      })
      .sort((a, b) => a.startTime - b.startTime);

    if (typeof document !== 'undefined' && document.body && this.sortedVideoClips.length > 0) {
      this.host = document.createElement('div');
      this.host.setAttribute('aria-hidden', 'true');
      this.host.style.cssText =
        'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;overflow:hidden;';
      document.body.appendChild(this.host);
    }
  }

  private getWindowClips(seqTime: number): { active: TimelineClip[]; upcoming: TimelineClip[] } {
    // Advance monotonic cursor past clips completely finished before seqTime
    while (
      this.clipCursor < this.sortedVideoClips.length &&
      this.sortedVideoClips[this.clipCursor].startTime + this.sortedVideoClips[this.clipCursor].duration <
        seqTime - 0.05
    ) {
      this.clipCursor++;
    }

    const active: TimelineClip[] = [];
    const upcoming: TimelineClip[] = [];
    const lookaheadEnd = seqTime + this.lookaheadSec;

    for (let i = this.clipCursor; i < this.sortedVideoClips.length; i++) {
      const clip = this.sortedVideoClips[i];
      if (clip.startTime > lookaheadEnd) break;
      const clipEnd = clip.startTime + clip.duration;
      if (seqTime >= clip.startTime && seqTime <= clipEnd) {
        active.push(clip);
      } else if (clip.startTime > seqTime && clip.startTime <= lookaheadEnd) {
        upcoming.push(clip);
      }
    }

    return { active, upcoming };
  }

  private async acquireVideo(media: MediaItem, initialTargetSec: number): Promise<HTMLVideoElement | null> {
    if (this.disposed) return null;
    const existing = this.videos.get(media.id);
    if (existing) {
      this.lastUsedAt.set(media.id, performance.now());
      return existing;
    }

    const inFlight = this.loadingPromises.get(media.id);
    if (inFlight) return inFlight;

    const promise = (async (): Promise<HTMLVideoElement | null> => {
      if (this.disposed) return null;
      const v = document.createElement('video');
      if (!media.url.startsWith('blob:')) {
        v.crossOrigin = 'anonymous';
      }
      v.preload = 'auto';
      v.playsInline = true;
      v.muted = true;
      if (this.host) {
        v.style.cssText = 'width:2px;height:2px;display:block;';
        this.host.appendChild(v);
      }
      v.src = media.url;
      this.videos.set(media.id, v);
      this.lastUsedAt.set(media.id, performance.now());
      mediaCache.setExportVideoOverrides(this.videos);

      await waitVideoReadyState(v, 5000);
      if (this.disposed) return null;
      if (v.played.length === 0) {
        await primeVideoDecoderSink(v);
      }
      if (this.disposed) return null;

      const safeTarget = getSafeVideoTarget(v, initialTargetSec);
      if (Math.abs(v.currentTime - safeTarget) > 0.006 || v.seeking) {
        if (!v.seeking) {
          try {
            v.currentTime = safeTarget;
          } catch {
            // ignore
          }
        }
        await waitVideoSeeked(v, 1500);
      }
      return v;
    })().finally(() => {
      this.loadingPromises.delete(media.id);
    });

    this.loadingPromises.set(media.id, promise);
    return promise;
  }

  private evictIfNeeded(protectedIds: Set<string>) {
    const cap = Math.max(this.maxPoolSize, protectedIds.size);
    if (this.videos.size <= cap) return;

    const candidates = Array.from(this.videos.keys())
      .filter((id) => !protectedIds.has(id) && !this.loadingPromises.has(id))
      .sort((a, b) => (this.lastUsedAt.get(a) ?? 0) - (this.lastUsedAt.get(b) ?? 0));

    let changed = false;
    while (this.videos.size > cap && candidates.length > 0) {
      const evictId = candidates.shift()!;
      const v = this.videos.get(evictId);
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
          v.remove();
        } catch {
          // ignore
        }
      }
      this.videos.delete(evictId);
      this.lastUsedAt.delete(evictId);
      this.activeClipByMedia.delete(evictId);
      this.seekTimeoutCount.delete(evictId);
      changed = true;
    }

    if (changed) {
      mediaCache.setExportVideoOverrides(this.videos);
    }
  }

  /** Pre-warms videos at the starting sequence timestamp before frame 0 renders. */
  async primeInitial(startTime: number): Promise<void> {
    const { active, upcoming } = this.getWindowClips(startTime);
    const initialList = [...active, ...upcoming.slice(0, 2)];
    const seen = new Set<string>();
    const tasks: Promise<unknown>[] = [];

    for (const clip of initialList) {
      if (!clip.mediaId || seen.has(clip.mediaId)) continue;
      if (seen.size >= this.maxPoolSize) break;
      const media = this.mediaMap.get(clip.mediaId);
      if (!media) continue;
      seen.add(media.id);
      const speed = clip.audio?.speed ?? 1;
      const offsetAtStart = Math.max(0, startTime - clip.startTime) * speed;
      const initialTarget = clamp(clip.trimStart + offsetAtStart, 0, Math.max(0.1, media.duration));
      tasks.push(this.acquireVideo(media, initialTarget));
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
    mediaCache.setExportVideoOverrides(this.videos);
  }

  /** Seeks every active clip precisely to seqTime, pre-warms upcoming clips, and evicts idle decoders. */
  async syncAndWait(seqTime: number): Promise<void> {
    const { active, upcoming } = this.getWindowClips(seqTime);
    const protectedIds = new Set<string>();
    active.forEach((c) => c.mediaId && protectedIds.add(c.mediaId));
    upcoming.forEach((c) => c.mediaId && protectedIds.add(c.mediaId));

    // Fire-and-forget pre-warm for upcoming clips entering within lookaheadSec
    for (const up of upcoming) {
      if (!up.mediaId) continue;
      if (this.videos.has(up.mediaId) || this.loadingPromises.has(up.mediaId)) continue;
      if (this.videos.size + this.loadingPromises.size >= Math.max(this.maxPoolSize, protectedIds.size)) {
        break;
      }
      const media = this.mediaMap.get(up.mediaId);
      if (media) {
        void this.acquireVideo(media, clamp(up.trimStart, 0, Math.max(0.1, media.duration)));
      }
    }

    // Wait for every currently active video clip to be ready, woken, and accurately seeked
    const activeTasks = active.map(async (clip) => {
      if (!clip.mediaId) return;
      const media = this.mediaMap.get(clip.mediaId);
      if (!media) return;

      const speed = clip.audio?.speed ?? 1;
      const localTime = (seqTime - clip.startTime) * speed;
      const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

      const v = await this.acquireVideo(media, sourceTime);
      if (!v || this.disposed) return;

      if (v.readyState < 2) {
        await waitVideoReadyState(v, 2500);
      }

      const now = performance.now();
      this.activeClipByMedia.set(media.id, clip.id);
      this.lastUsedAt.set(media.id, now);

      if (!v.paused) v.pause();

      const priorTimeouts = this.seekTimeoutCount.get(media.id) ?? 0;
      const seekBudgetMs = priorTimeouts >= 2 ? 450 : 1200;

      const safeTarget = getSafeVideoTarget(v, sourceTime);
      if (v.seeking) {
        await waitVideoSeeked(v, seekBudgetMs);
      }

      if (Math.abs(v.currentTime - safeTarget) > 0.006) {
        try {
          v.currentTime = safeTarget;
        } catch {
          return;
        }
        const ok = await waitVideoSeeked(v, seekBudgetMs);
        if (ok) {
          this.seekTimeoutCount.set(media.id, 0);
        } else {
          this.seekTimeoutCount.set(media.id, priorTimeouts + 1);
        }
      }
    });

    if (activeTasks.length > 0) {
      await Promise.all(activeTasks);
    }

    this.evictIfNeeded(protectedIds);
  }

  dispose() {
    this.disposed = true;
    mediaCache.setExportVideoOverrides(null);
    this.videos.forEach((v) => {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
        v.remove();
      } catch {
        // ignore
      }
    });
    this.videos.clear();
    this.loadingPromises.clear();
    this.lastUsedAt.clear();
    this.activeClipByMedia.clear();
    this.seekTimeoutCount.clear();
    if (this.host && this.host.parentNode) {
      this.host.parentNode.removeChild(this.host);
      this.host = null;
    }
  }
}

/**
 * Deterministic QuickTime / VLC / Premiere compatible MP4 export powered by WebCodecs + mp4-muxer.
 * Scales seamlessly from 5-second clips to 1-hour+ 4K 60fps masters via:
 * - Direct-to-disk streaming (File System Access API) with constant ~32–48 MB memory footprint
 * - Chunked paged-memory fallback for long exports without FSA
 * - 30-second interleaved chunked offline audio rendering (~11.5 MB peak PCM RAM)
 * - Sliding-window LRU isolated hardware video decoder pool (bounded active decoders)
 */
export async function exportTimelineToVideo(opts: Mp4ExportOptions): Promise<Mp4ExportResult> {
  const {
    compositor,
    sequence,
    mediaMap,
    fps,
    bitrate,
    startTime,
    endTime,
    includeAudio,
    canvas,
    writableStream,
    shouldAbort,
    onProgress,
  } = opts;

  const w = clampEvenDimension(opts.width);
  const h = clampEvenDimension(opts.height);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;

  const duration = Math.max(0.1, endTime - startTime);
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);
  const keyFrameInterval = Math.max(1, Math.round(fps * 2));
  const estimatedBytes = Math.round(((bitrate + 192_000) / 8) * duration);
  const wallStart = performance.now();

  let lastProgressEmit = 0;
  let bytesWritten = 0;
  let encodedBytes = 0;

  let activeCodecLabel: string | undefined;

  const emitProgress = (frame: number, phase: string, force = false) => {
    const now = performance.now();
    if (!force && now - lastProgressEmit < 90) return;
    lastProgressEmit = now;
    const elapsedSec = Math.max(0.001, (now - wallStart) / 1000);
    const avgFps = frame > 0 ? frame / elapsedSec : 0;
    const etaSec = frame >= 4 && avgFps > 0.05 ? Math.max(0, (totalFrames - frame) / avgFps) : null;
    onProgress({
      frame,
      totalFrames,
      phase,
      fps: avgFps,
      elapsedSec,
      etaSec,
      bytesWritten: Math.max(bytesWritten, encodedBytes),
      codecLabel: activeCodecLabel,
    });
  };

  const encoderCandidates = await selectVideoEncoderCandidates(w, h, fps, bitrate);

  if (encoderCandidates.length > 0 && typeof VideoFrame !== 'undefined') {
    let videoChoice = encoderCandidates[0];
    activeCodecLabel = videoChoice.label;
    mediaCache.pauseAllVideos();

    emitProgress(0, 'Preparing Video Decoders', true);
    const videoPool = new SlidingExportVideoPool(sequence, startTime, endTime, mediaMap, 5, 8);
    await videoPool.primeInitial(startTime);
    if (shouldAbort()) {
      videoPool.dispose();
      throw new Error('Export cancelled');
    }

    // Decode unique audio sources once upfront (no giant 1-hour OfflineAudioContext!)
    let audioSelection: SelectedAudioEncoderConfig | null = null;
    let useAudio = false;
    if (includeAudio && typeof AudioData !== 'undefined') {
      audioSelection = await selectAudioEncoderConfig();
      if (audioSelection) {
        emitProgress(0, 'Decoding Audio Sources', true);
        const hasAudible = await audioEngine.ensureTimelineAudioDecoded(
          sequence,
          startTime,
          endTime,
          mediaMap
        );
        useAudio = hasAudible;
      }
    }

    if (shouldAbort()) {
      videoPool.dispose();
      throw new Error('Export cancelled');
    }

    // Select optimal MP4 storage strategy based on duration, estimated file size, and disk stream handle
    const useDiskStream = Boolean(writableStream);
    const useChunkedMemory = !useDiskStream && (duration > 120 || estimatedBytes > 128 * 1024 * 1024);
    const storageMode: ExportStorageMode = useDiskStream
      ? 'disk-stream'
      : useChunkedMemory
      ? 'chunked-memory'
      : 'faststart-memory';

    let writeChain: Promise<void> = Promise.resolve();
    let pendingDiskWrites = 0;
    let diskWriteError: Error | null = null;
    const chunkedWriter = useChunkedMemory ? new ChunkedBlobWriter(8 * 1024 * 1024) : null;
    const arrayTarget = !useDiskStream && !useChunkedMemory ? new ArrayBufferTarget() : null;

    const muxerTarget: ArrayBufferTarget | StreamTarget = useDiskStream
      ? new StreamTarget({
          chunked: true,
          chunkSize: 16 * 1024 * 1024,
          onData: (data, position) => {
            bytesWritten = Math.max(bytesWritten, position + data.byteLength);
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            pendingDiskWrites++;
            writeChain = writeChain
              .then(() =>
                writableStream!.write({
                  type: 'write',
                  data: copy,
                  position,
                })
              )
              .catch((err) => {
                if (!diskWriteError) {
                  diskWriteError = err instanceof Error ? err : new Error(String(err));
                }
              })
              .finally(() => {
                pendingDiskWrites = Math.max(0, pendingDiskWrites - 1);
              });
          },
        })
      : useChunkedMemory
      ? new StreamTarget({
          chunked: true,
          chunkSize: 8 * 1024 * 1024,
          onData: (data, position) => {
            chunkedWriter!.write(data, position);
            bytesWritten = chunkedWriter!.totalSize;
          },
        })
      : arrayTarget!;

    let fatalError: Error | null = null;
    let lastEncodedChunkAt = performance.now();
    let encodedVideoChunks = 0;

    // Try configuring candidates in priority order (some Windows/macOS drivers report
    // isConfigSupported=true yet throw synchronously on configure()).
    let videoEncoder: VideoEncoder | null = null;
    let muxer: Muxer<ArrayBufferTarget | StreamTarget> | null = null;

    for (const candidate of encoderCandidates) {
      const candidateMuxer = new Muxer<ArrayBufferTarget | StreamTarget>({
        target: muxerTarget,
        video: {
          codec: candidate.muxerCodec,
          width: w,
          height: h,
          frameRate: fps,
        },
        audio:
          useAudio && audioSelection
            ? {
                codec: 'aac',
                numberOfChannels: 2,
                sampleRate: audioSelection.sampleRate,
              }
            : undefined,
        fastStart: storageMode === 'faststart-memory' ? 'in-memory' : false,
        firstTimestampBehavior: 'offset',
      });

      const candidateEncoder = new VideoEncoder({
        output: (chunk, meta) => {
          lastEncodedChunkAt = performance.now();
          encodedVideoChunks += 1;
          encodedBytes += chunk.byteLength;
          candidateMuxer.addVideoChunk(chunk, meta);
        },
        error: (err) => {
          fatalError = err instanceof Error ? err : new Error(String(err));
        },
      });

      try {
        candidateEncoder.configure(candidate.config);
        videoChoice = candidate;
        activeCodecLabel = candidate.label;
        videoEncoder = candidateEncoder;
        muxer = candidateMuxer;
        break;
      } catch {
        try {
          candidateEncoder.close();
        } catch {
          // ignore
        }
      }
    }

    if (!videoEncoder || !muxer) {
      videoPool.dispose();
      throw new Error(
        `Could not initialize a video encoder at ${w}×${h}. Try exporting at 4K (3840×2160) or 1080p.`
      );
    }
    emitProgress(0, useDiskStream ? 'Streaming MP4 to Disk' : 'Encoding MP4', true);

    let audioEncoder: AudioEncoder | null = null;
    if (useAudio && audioSelection) {
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          encodedBytes += chunk.byteLength;
          muxer.addAudioChunk(chunk, meta);
        },
        error: (err) => {
          fatalError = err instanceof Error ? err : new Error(String(err));
        },
      });
      audioEncoder.configure(audioSelection.config);
    }

    // Exact 1024-sample-aligned ~30-second sliding audio chunk window (~11.5 MB peak Float32 PCM!)
    const AAC_FRAME_SAMPLES = 1024;
    const AUDIO_WINDOW_SAMPLES = 1406 * AAC_FRAME_SAMPLES; // 1,439,744 samples (~29.995s @ 48kHz)
    const audioSampleRate = audioSelection?.sampleRate ?? 48000;
    const totalAudioSamples = useAudio ? Math.max(AAC_FRAME_SAMPLES, Math.round(duration * audioSampleRate)) : 0;
    let audioSampleCursor = 0;
    let audioEncodedUntilSec = startTime;

    const encodeNextAudioChunk = async (currentFrame: number) => {
      if (!audioEncoder || !useAudio || audioSampleCursor >= totalAudioSamples) return;
      const winStartSample = audioSampleCursor;
      const winSamples = Math.min(AUDIO_WINDOW_SAMPLES, totalAudioSamples - winStartSample);
      const winStartSec = startTime + winStartSample / audioSampleRate;
      const winEndSec = startTime + (winStartSample + winSamples) / audioSampleRate;

      const chunkBuf = await audioEngine.renderOfflineAudioMix(
        sequence,
        winStartSec,
        winEndSec,
        mediaMap,
        audioSampleRate,
        true,
        winSamples
      );

      const ch0 = chunkBuf ? chunkBuf.getChannelData(0) : null;
      const ch1 = chunkBuf
        ? chunkBuf.numberOfChannels > 1
          ? chunkBuf.getChannelData(1)
          : ch0
        : null;
      const actualSamples = chunkBuf ? Math.min(winSamples, chunkBuf.length) : winSamples;

      for (let offset = 0; offset < winSamples; offset += AAC_FRAME_SAMPLES) {
        if (shouldAbort() || fatalError || diskWriteError) break;
        const count = Math.min(AAC_FRAME_SAMPLES, winSamples - offset);
        const planar = new Float32Array(count * 2);

        if (ch0 && ch1 && offset < actualSamples) {
          const copyCount = Math.min(count, actualSamples - offset);
          planar.set(ch0.subarray(offset, offset + copyCount), 0);
          planar.set(ch1.subarray(offset, offset + copyCount), count);
        }

        const globalSample = winStartSample + offset;
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: audioSampleRate,
          numberOfFrames: count,
          numberOfChannels: 2,
          timestamp: Math.round((globalSample / audioSampleRate) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();

        if (audioEncoder.encodeQueueSize > 16) {
          await new Promise<void>((r) => window.setTimeout(r, 4));
        }
      }

      audioSampleCursor += winSamples;
      audioEncodedUntilSec = startTime + audioSampleCursor / audioSampleRate;
      emitProgress(currentFrame, useDiskStream ? 'Streaming MP4 to Disk' : 'Encoding MP4');
    };

    const encodePhaseLabel = useDiskStream ? 'Streaming MP4 to Disk' : 'Encoding MP4';
    let lastYieldTime = performance.now();

    try {
      // Deterministic interleaved frame-by-frame decode -> WebGPU composite -> VideoEncoder
      for (let i = 0; i < totalFrames; i++) {
        if (shouldAbort()) break;
        if (fatalError) throw fatalError;
        if (diskWriteError) throw diskWriteError;

        const seqTime = startTime + i / fps;

        // Interleave 30-second audio chunks right ahead of video frames (keeps RAM flat & MP4 interleaved!)
        while (useAudio && audioSampleCursor < totalAudioSamples && seqTime + 0.5 >= audioEncodedUntilSec) {
          await encodeNextAudioChunk(i);
          if (shouldAbort() || fatalError || diskWriteError) break;
        }
        if (shouldAbort()) break;
        if (fatalError) throw fatalError;
        if (diskWriteError) throw diskWriteError;

        await videoPool.syncAndWait(seqTime);
        if (shouldAbort()) break;

        await aiSegmentationEngine.ensureExportMasksReady(sequence, seqTime, mediaMap);
        if (shouldAbort()) break;

        compositor.render(w, h, sequence, seqTime, mediaMap, {
          isPlaying: false,
          exactSeek: true,
          skipVideoSync: true,
          isExport: true,
        });

        const timestampUs = Math.round((i / fps) * 1_000_000);
        const frame = new VideoFrame(canvas, {
          timestamp: timestampUs,
          duration: frameDurationUs,
        });
        videoEncoder.encode(frame, { keyFrame: i % keyFrameInterval === 0 });
        frame.close();

        emitProgress(i + 1, encodePhaseLabel);

        // Apply backpressure on hardware video encoder and disk stream writer so RAM never spikes,
        // with a stall watchdog so broken Windows/macOS drivers never hang indefinitely!
        if (videoEncoder.encodeQueueSize > 12) {
          const waitStart = performance.now();
          let flushedForStall = false;
          while (videoEncoder.encodeQueueSize > 12 && !shouldAbort() && !fatalError && !diskWriteError) {
            const elapsedWait = performance.now() - waitStart;
            const sinceLastChunk = performance.now() - lastEncodedChunkAt;
            if (!flushedForStall && elapsedWait > 5000 && sinceLastChunk > 5000) {
              flushedForStall = true;
              try {
                await Promise.race([
                  videoEncoder.flush(),
                  new Promise<void>((r) => window.setTimeout(r, 8000)),
                ]);
              } catch {
                // fatalError handler captures encoder failure
              }
              break;
            }
            if (elapsedWait > 18_000 && sinceLastChunk > 18_000) {
              throw new Error(
                `Video encoder (${videoChoice.label}) stalled at ${w}×${h} after ${encodedVideoChunks} chunks. Try exporting at 4K or 1080p.`
              );
            }
            await new Promise<void>((r) => window.setTimeout(r, 8));
          }
        }
        if (pendingDiskWrites > 2) {
          await writeChain;
        }

        // Wall-clock UI yield (32ms cadence) keeps Cancel & progress bar responsive without vsync cap
        const now = performance.now();
        if (now - lastYieldTime >= 32) {
          lastYieldTime = now;
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }
      }

      // Encode any final trailing audio chunk if audio extends slightly past final video timestamp
      while (useAudio && audioSampleCursor < totalAudioSamples && !shouldAbort() && !fatalError && !diskWriteError) {
        await encodeNextAudioChunk(totalFrames);
      }

      if (fatalError) throw fatalError;
      if (diskWriteError) throw diskWriteError;

      if (!shouldAbort()) {
        emitProgress(
          totalFrames,
          useDiskStream ? 'Flushing Stream to Disk' : 'Finalizing MP4',
          true
        );
        await Promise.race([
          videoEncoder.flush(),
          new Promise<never>((_, reject) =>
            window.setTimeout(
              () =>
                reject(
                  new Error(
                    `Video encoder (${videoChoice.label}) timed out while finalizing at ${w}×${h}. Try exporting at 4K or 1080p.`
                  )
                ),
              25_000
            )
          ),
        ]);
        if (audioEncoder) {
          await Promise.race([
            audioEncoder.flush(),
            new Promise<void>((r) => window.setTimeout(r, 12_000)),
          ]);
        }
        if (fatalError) throw fatalError;

        muxer.finalize();

        const elapsedSec = Math.max(0.001, (performance.now() - wallStart) / 1000);
        const avgFps = totalFrames / elapsedSec;

        if (useDiskStream && writableStream) {
          await writeChain;
          if (diskWriteError) throw diskWriteError;
          await writableStream.close();
          return {
            savedToDisk: true,
            sizeBytes: bytesWritten,
            ext: 'mp4',
            mimeType: 'video/mp4',
            codecLabel: videoChoice.label,
            storageMode,
            elapsedSec,
            avgFps,
          };
        }

        const blob = useChunkedMemory
          ? chunkedWriter!.toBlob('video/mp4')
          : new Blob([arrayTarget!.buffer], { type: 'video/mp4' });

        return {
          blob,
          savedToDisk: false,
          sizeBytes: blob.size,
          ext: 'mp4',
          mimeType: 'video/mp4',
          codecLabel: videoChoice.label,
          storageMode,
          elapsedSec,
          avgFps,
        };
      }

      // Cancelled — abort partial disk stream cleanly
      if (useDiskStream && writableStream?.abort) {
        await writableStream.abort().catch(() => {});
      }
      chunkedWriter?.clear();
      throw new Error('Export cancelled');
    } catch (err) {
      if (useDiskStream && writableStream?.abort) {
        await writableStream.abort().catch(() => {});
      }
      chunkedWriter?.clear();
      throw err;
    } finally {
      videoPool.dispose();
      aiSegmentationEngine.invalidateAllAiMattes();
      try {
        if (videoEncoder.state !== 'closed') videoEncoder.close();
      } catch {
        // ignore
      }
      try {
        if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
      } catch {
        // ignore
      }
    }
  }

  // Fallback path (only if WebCodecs VideoEncoder unavailable)
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Neither WebCodecs nor MediaRecorder is supported in this browser.');
  }

  const videoStream = canvas.captureStream(fps);
  const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
  let audioMix: { stream: MediaStream; stop: () => void } | null = null;
  if (includeAudio) {
    audioMix = audioEngine.createExportAudioMix(sequence, startTime, endTime, mediaMap);
    if (audioMix) tracks.push(...audioMix.stream.getAudioTracks());
  }

  const combinedStream = new MediaStream(tracks);
  const candidates = [
    { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' as const },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' as const },
    { mime: 'video/webm;codecs=vp8', ext: 'webm' as const },
    { mime: 'video/webm', ext: 'webm' as const },
  ];
  const chosen = candidates.find((c) => MediaRecorder.isTypeSupported(c.mime)) || {
    mime: 'video/webm',
    ext: 'webm' as const,
  };

  const recorder = new MediaRecorder(combinedStream, {
    mimeType: chosen.mime,
    videoBitsPerSecond: bitrate,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
      bytesWritten += ev.data.size;
    }
  };
  const donePromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: chosen.mime }));
  });

  const fallbackPool = new SlidingExportVideoPool(sequence, startTime, endTime, mediaMap, 5, 8);
  await fallbackPool.primeInitial(startTime);
  try {
    compositor.render(w, h, sequence, startTime, mediaMap, { isPlaying: false, exactSeek: true, isExport: true });
    await new Promise((r) => window.setTimeout(r, 180));
    recorder.start(250);
    const startWall = performance.now();

    await new Promise<void>((resolve) => {
      const tick = () => {
        if (shouldAbort()) {
          resolve();
          return;
        }
        const elapsedSec = (performance.now() - startWall) / 1000;
        const seqTime = startTime + elapsedSec;
        if (elapsedSec >= duration) {
          emitProgress(totalFrames, 'Finalizing WebM', true);
          resolve();
          return;
        }
        compositor.render(w, h, sequence, seqTime, mediaMap, { isPlaying: true, isExport: true });
        emitProgress(Math.min(totalFrames, Math.round(elapsedSec * fps)), 'Recording WebM');
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    recorder.stop();
    audioMix?.stop();
    const blob = await donePromise;
    const elapsedSec = Math.max(0.001, (performance.now() - wallStart) / 1000);
    return {
      blob,
      savedToDisk: false,
      sizeBytes: blob.size,
      ext: chosen.ext,
      mimeType: chosen.mime,
      codecLabel: chosen.mime,
      storageMode: 'webm-fallback',
      elapsedSec,
      avgFps: totalFrames / elapsedSec,
    };
  } finally {
    fallbackPool.dispose();
  }
}

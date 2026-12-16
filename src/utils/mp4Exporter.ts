import { Muxer, ArrayBufferTarget, StreamTarget } from 'mp4-muxer';
import type { MediaItem, Sequence, TimelineClip } from '../types/editor';
import { HybridCompositor } from '../engine/webgpuCompositor';
import { aiSegmentationEngine } from '../engine/aiSegmentation';
import { audioEngine } from './audioEngine';
import { mediaCache } from './mediaLoader';
import { buildClipStreamKey, WebCodecsExportPool } from './webcodecsExportDecoder';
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

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime?: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

/**
 * Seeks an isolated export <video> element and waits not only for the DOM `seeked` event,
 * but also for Chromium's `requestVideoFrameCallback` so the newly decoded frame is
 * guaranteed to be committed to the GPU VideoFrameCompositor before WebGPU samples it.
 */
function seekVideoAndWaitForPresentedFrame(
  video: HTMLVideoElement,
  safeTarget: number,
  timeoutMs = 2500
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const v = video as VideoWithRVFC;
    let settled = false;
    let hardTimer = 0;
    let postSeekTimer = 0;
    let rvfcId: number | null = null;
    let seekedFired = false;

    const cleanup = () => {
      window.clearTimeout(hardTimer);
      window.clearTimeout(postSeekTimer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      if (rvfcId !== null && typeof v.cancelVideoFrameCallback === 'function') {
        try {
          v.cancelVideoFrameCallback(rvfcId);
        } catch {
          // ignore
        }
        rvfcId = null;
      }
    };

    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ok);
    };

    const onFramePresented = () => {
      rvfcId = null;
      if (!video.seeking) {
        done(true);
      } else if (seekedFired) {
        done(true);
      }
    };

    const onSeeked = () => {
      seekedFired = true;
      if (video.seeking) return;
      if (rvfcId !== null) {
        // Give Chromium's GPU compositor thread a short window to present the newly decoded frame
        // (fires immediately on new frames; resolves cleanly if the seek landed on the same source frame).
        if (!postSeekTimer) {
          postSeekTimer = window.setTimeout(() => done(true), 45);
        }
      } else if (video.readyState >= 2) {
        done(true);
      } else if (!postSeekTimer) {
        postSeekTimer = window.setTimeout(() => done(true), 160);
      }
    };

    const onErr = () => done(false);

    if (typeof v.requestVideoFrameCallback === 'function') {
      try {
        rvfcId = v.requestVideoFrameCallback(onFramePresented);
      } catch {
        rvfcId = null;
      }
    }

    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onErr, { once: true });
    hardTimer = window.setTimeout(() => done(false), timeoutMs);

    try {
      video.currentTime = safeTarget;
    } catch {
      done(false);
    }
  });
}

/**
 * Hybrid deterministic export decoder pool:
 * - Tier 1 (Primary): Streaming ISO-BMFF demuxer + sequential WebCodecs hardware VideoDecoder
 *   (zero random-access seeking, zero GOP re-decoding, zero GPU sink race, zero-copy VideoFrames).
 * - Tier 2 (Fallback for WebM / rotated MOV / fragmented MP4 / MediaRecorder): Per-stream isolated
 *   <video> pool synchronized via requestVideoFrameCallback so simultaneous clips sharing the same
 *   media never race or drop frames.
 */
class SlidingExportVideoPool {
  private readonly fps: number;
  private readonly maxPoolSize: number;
  private readonly lookaheadSec: number;
  private readonly sortedVideoClips: TimelineClip[];
  private readonly mediaMap: Map<string, MediaItem>;
  private readonly webcodecsPool: WebCodecsExportPool | null;
  private readonly videos = new Map<string, HTMLVideoElement>();
  private readonly loadingPromises = new Map<string, Promise<HTMLVideoElement | null>>();
  private readonly lastUsedAt = new Map<string, number>();
  private readonly seekTimeoutCount = new Map<string, number>();
  private host: HTMLDivElement | null = null;
  private clipCursor = 0;
  private disposed = false;

  constructor(
    sequence: Sequence,
    startTime: number,
    endTime: number,
    mediaMap: Map<string, MediaItem>,
    fps = 60,
    maxPoolSize = 6,
    lookaheadSec = 8,
    preferWebCodecs = true
  ) {
    this.fps = Math.max(1, fps);
    this.mediaMap = mediaMap;
    this.maxPoolSize = maxPoolSize;
    this.lookaheadSec = lookaheadSec;
    this.webcodecsPool =
      preferWebCodecs && WebCodecsExportPool.isSupported()
        ? new WebCodecsExportPool(Math.max(8, maxPoolSize))
        : null;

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
  }

  private ensureHost(): HTMLDivElement | null {
    if (this.host) return this.host;
    if (typeof document !== 'undefined' && document.body) {
      this.host = document.createElement('div');
      this.host.setAttribute('aria-hidden', 'true');
      this.host.style.cssText =
        'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;overflow:hidden;';
      document.body.appendChild(this.host);
    }
    return this.host;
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

  private async acquireFallbackVideo(
    streamKey: string,
    media: MediaItem,
    initialTargetSec: number
  ): Promise<HTMLVideoElement | null> {
    if (this.disposed) return null;
    const existing = this.videos.get(streamKey);
    if (existing) {
      this.lastUsedAt.set(streamKey, performance.now());
      return existing;
    }

    const inFlight = this.loadingPromises.get(streamKey);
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
      const host = this.ensureHost();
      if (host) {
        v.style.cssText = 'width:2px;height:2px;display:block;';
        host.appendChild(v);
      }
      v.src = media.url;
      this.videos.set(streamKey, v);
      this.lastUsedAt.set(streamKey, performance.now());

      await waitVideoReadyState(v, 5000);
      if (this.disposed) return null;
      if (v.played.length === 0) {
        await primeVideoDecoderSink(v);
      }
      if (this.disposed) return null;

      const safeTarget = getSafeVideoTarget(v, initialTargetSec);
      const tol = Math.min(0.003, 0.35 / this.fps);
      if (v.seeking) {
        await waitVideoSeeked(v, 2500);
      }
      if (Math.abs(v.currentTime - safeTarget) > tol) {
        await seekVideoAndWaitForPresentedFrame(v, safeTarget, 2500);
      }
      return v;
    })().finally(() => {
      this.loadingPromises.delete(streamKey);
    });

    this.loadingPromises.set(streamKey, promise);
    return promise;
  }

  private evictIfNeeded(protectedStreamKeys: Set<string>) {
    this.webcodecsPool?.evictIdleStreams(protectedStreamKeys);

    const cap = Math.max(this.maxPoolSize, protectedStreamKeys.size);
    if (this.videos.size <= cap) return;

    const candidates = Array.from(this.videos.keys())
      .filter((key) => !protectedStreamKeys.has(key) && !this.loadingPromises.has(key))
      .sort((a, b) => (this.lastUsedAt.get(a) ?? 0) - (this.lastUsedAt.get(b) ?? 0));

    while (this.videos.size > cap && candidates.length > 0) {
      const evictKey = candidates.shift()!;
      const v = this.videos.get(evictKey);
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
      this.videos.delete(evictKey);
      this.lastUsedAt.delete(evictKey);
      this.seekTimeoutCount.delete(evictKey);
    }
  }

  /** Pre-warms demuxers/decoders at the starting sequence timestamp before frame 0 renders. */
  async primeInitial(startTime: number): Promise<void> {
    const { active, upcoming } = this.getWindowClips(startTime);
    const initialList = [...active, ...upcoming.slice(0, 4)];

    // 1. Pre-parse MP4/MOV moov headers in parallel for unique active & upcoming media
    const webcodecsSupportedMedia = new Set<string>();
    if (this.webcodecsPool) {
      const uniqueMedia = new Map<string, MediaItem>();
      for (const clip of initialList) {
        if (!clip.mediaId || uniqueMedia.has(clip.mediaId)) continue;
        const media = this.mediaMap.get(clip.mediaId);
        if (media) uniqueMedia.set(media.id, media);
      }
      await Promise.all(
        Array.from(uniqueMedia.values()).map(async (media) => {
          const ok = await this.webcodecsPool!.prepareMedia(media);
          if (ok) webcodecsSupportedMedia.add(media.id);
        })
      );
    }

    if (this.disposed) return;

    // 2. Only spawn isolated <video> fallbacks for clips whose media cannot use WebCodecs
    const seenStreams = new Set<string>();
    const tasks: Promise<unknown>[] = [];
    const fallbackByMedia = new Map<string, HTMLVideoElement>();

    for (const clip of initialList) {
      if (!clip.mediaId) continue;
      if (webcodecsSupportedMedia.has(clip.mediaId)) continue;
      const streamKey = buildClipStreamKey(clip);
      if (seenStreams.has(streamKey)) continue;
      if (seenStreams.size >= this.maxPoolSize) break;
      const media = this.mediaMap.get(clip.mediaId);
      if (!media) continue;
      seenStreams.add(streamKey);
      const speed = clip.audio?.speed ?? 1;
      const offsetAtStart = Math.max(0, startTime - clip.startTime) * speed;
      const initialTarget = clamp(clip.trimStart + offsetAtStart, 0, Math.max(0.1, media.duration));
      tasks.push(
        this.acquireFallbackVideo(streamKey, media, initialTarget).then((v) => {
          if (v && !fallbackByMedia.has(media.id)) {
            fallbackByMedia.set(media.id, v);
          }
        })
      );
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }

    // For MediaRecorder WebM fallback (when webcodecsPool is disabled), keep media-level overrides wired
    if (!this.webcodecsPool && fallbackByMedia.size > 0) {
      mediaCache.setExportVideoOverrides(fallbackByMedia);
    }
  }

  /**
   * Decodes or seeks every active clip precisely to seqTime with zero multi-clip contention,
   * attaches per-clip overrides for the compositor, and evicts idle decoders.
   */
  async syncAndWait(seqTime: number): Promise<void> {
    const { active, upcoming } = this.getWindowClips(seqTime);
    const protectedStreamKeys = new Set<string>();
    active.forEach((c) => protectedStreamKeys.add(buildClipStreamKey(c)));
    upcoming.forEach((c) => protectedStreamKeys.add(buildClipStreamKey(c)));

    // Fire-and-forget pre-parse / pre-warm for upcoming clips entering within lookaheadSec
    if (this.webcodecsPool) {
      for (const up of upcoming) {
        if (!up.mediaId) continue;
        const media = this.mediaMap.get(up.mediaId);
        if (media) {
          void this.webcodecsPool.prepareMedia(media);
        }
      }
    } else {
      for (const up of upcoming) {
        if (!up.mediaId) continue;
        const streamKey = buildClipStreamKey(up);
        if (this.videos.has(streamKey) || this.loadingPromises.has(streamKey)) continue;
        if (this.videos.size + this.loadingPromises.size >= Math.max(this.maxPoolSize, protectedStreamKeys.size)) {
          break;
        }
        const media = this.mediaMap.get(up.mediaId);
        if (media) {
          void this.acquireFallbackVideo(streamKey, media, clamp(up.trimStart, 0, Math.max(0.1, media.duration)));
        }
      }
    }

    // Group active clips by streamKey so clips sharing the exact same source + timing
    // decode/seek ONCE and share the exact same VideoFrame / <video> with zero race conditions!
    const groupedStreams = new Map<string, { rep: TimelineClip; media: MediaItem; clips: TimelineClip[] }>();
    for (const clip of active) {
      if (!clip.mediaId) continue;
      const media = this.mediaMap.get(clip.mediaId);
      if (!media) continue;
      const key = buildClipStreamKey(clip);
      const group = groupedStreams.get(key);
      if (group) {
        group.clips.push(clip);
      } else {
        groupedStreams.set(key, { rep: clip, media, clips: [clip] });
      }
    }

    const frameOverrides = new Map<string, VideoFrame>();
    const videoOverrides = new Map<string, HTMLVideoElement>();
    const seekTolerance = Math.min(0.003, 0.35 / this.fps);

    const streamTasks = Array.from(groupedStreams.entries()).map(async ([streamKey, group]) => {
      const { rep, media, clips } = group;
      const speed = rep.audio?.speed ?? 1;
      const localTime = (seqTime - rep.startTime) * speed;
      const sourceTime = clamp(localTime + rep.trimStart, 0, Math.max(0.1, media.duration));

      // Tier 1: Deterministic sequential WebCodecs hardware decoder (zero seek, zero GPU sink race)
      if (this.webcodecsPool) {
        const frame = await this.webcodecsPool.getFrameForClip(rep, media, sourceTime);
        if (frame && !this.disposed) {
          for (const c of clips) {
            frameOverrides.set(c.id, frame);
          }
          return;
        }
      }

      // Tier 2: Isolated per-stream <video> fallback synchronized with requestVideoFrameCallback
      const v = await this.acquireFallbackVideo(streamKey, media, sourceTime);
      if (!v || this.disposed) return;

      if (v.readyState < 2) {
        await waitVideoReadyState(v, 3000);
      }

      this.lastUsedAt.set(streamKey, performance.now());
      if (!v.paused) v.pause();

      const priorTimeouts = this.seekTimeoutCount.get(streamKey) ?? 0;
      const seekBudgetMs = priorTimeouts >= 3 ? 1200 : 2500;

      const safeTarget = getSafeVideoTarget(v, sourceTime);
      if (v.seeking) {
        await waitVideoSeeked(v, seekBudgetMs);
      }

      if (Math.abs(v.currentTime - safeTarget) > seekTolerance) {
        const ok = await seekVideoAndWaitForPresentedFrame(v, safeTarget, seekBudgetMs);
        if (ok) {
          this.seekTimeoutCount.set(streamKey, 0);
        } else {
          this.seekTimeoutCount.set(streamKey, priorTimeouts + 1);
        }
      }

      for (const c of clips) {
        videoOverrides.set(c.id, v);
      }
    });

    if (streamTasks.length > 0) {
      await Promise.all(streamTasks);
    }

    if (!this.disposed) {
      mediaCache.setExportClipOverrides(
        frameOverrides.size > 0 ? frameOverrides : null,
        videoOverrides.size > 0 ? videoOverrides : null
      );
    }

    this.evictIfNeeded(protectedStreamKeys);
  }

  dispose() {
    this.disposed = true;
    mediaCache.setExportClipOverrides(null, null);
    mediaCache.setExportVideoOverrides(null);
    this.webcodecsPool?.dispose();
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
    const videoPool = new SlidingExportVideoPool(sequence, startTime, endTime, mediaMap, fps, 6, 8, true);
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

  const fallbackPool = new SlidingExportVideoPool(sequence, startTime, endTime, mediaMap, fps, 5, 8, false);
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

import type { MediaItem, TimelineClip } from '../types/editor';
import {
  findSampleIndexForTime,
  parseMp4VideoTrackFromBlob,
  type Mp4VideoTrackInfo,
} from './mp4Demuxer';

interface PreparedMediaTrack {
  blob: Blob;
  track: Mp4VideoTrackInfo;
  config: VideoDecoderConfig;
}

/**
 * Deterministic sequential WebCodecs VideoDecoder stream for a single clip timeline trajectory.
 *
 * Unlike HTMLVideoElement.currentTime seeking (which flushes Chromium's decoder, re-decodes an
 * entire GOP from the prior keyframe on every single exported frame, and races with Chromium's
 * GPU VideoFrameCompositor sink), this class feeds compressed MP4/MOV packets strictly forward
 * in decode order and keeps a tiny bounded sliding window of decoded hardware VideoFrames.
 *
 * - Consecutive export frames that map to the same source sample (e.g. 120fps export of a 24/25/30fps
 *   source) return the cached VideoFrame in 0ms with zero redundant decoding.
 * - Advancing to the next source frame feeds only the next compressed packet(s) (~0.5-1.5ms HW decode)
 *   and waits deterministically for the exact presentation timestamp (handling B-frame reordering).
 */
class SequentialWebCodecsStream {
  private readonly blob: Blob;
  private readonly track: Mp4VideoTrackInfo;
  private readonly config: VideoDecoderConfig;

  private decoder: VideoDecoder | null = null;
  /** Next decode-order sample index to feed into VideoDecoder (-1 = uninitialized) */
  private decodeCursor = -1;
  /** Keyframe decode-order index where the current continuous decode run began */
  private runStartIdx = -1;
  /** Decoded VideoFrames indexed by exact microsecond presentation timestamp */
  private frameCache = new Map<number, VideoFrame>();
  /** Currently active VideoFrame returned to the compositor (protected from eviction) */
  private activeFrame: VideoFrame | null = null;
  private lastTargetSampleIdx = -1;
  private lastTargetPtsUs = -1;
  private flushedAtEnd = false;
  private fatalError: Error | null = null;
  private disposed = false;

  private waiters: Array<() => void> = [];

  constructor(blob: Blob, track: Mp4VideoTrackInfo, config: VideoDecoderConfig) {
    this.blob = blob;
    this.track = track;
    this.config = config;
  }

  private wakeWaiters() {
    if (this.waiters.length === 0) return;
    const list = this.waiters;
    this.waiters = [];
    for (const fn of list) fn();
  }

  private waitForDecoderEvent(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      this.waiters.push(done);
      const timer = window.setTimeout(done, timeoutMs);
    });
  }

  private clearCache(keepFrame: VideoFrame | null = null) {
    for (const [ts, frame] of Array.from(this.frameCache.entries())) {
      if (frame === keepFrame) continue;
      try {
        frame.close();
      } catch {
        // ignore
      }
      this.frameCache.delete(ts);
    }
    if (this.activeFrame && this.activeFrame !== keepFrame) {
      this.activeFrame = null;
    }
  }

  private resetDecoderAt(keyframeIdx: number) {
    this.clearCache(null);
    this.flushedAtEnd = false;
    this.fatalError = null;

    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') {
          this.decoder.close();
        }
      } catch {
        // ignore
      }
      this.decoder = null;
    }

    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.disposed) {
          try {
            frame.close();
          } catch {
            // ignore
          }
          return;
        }
        const ts = frame.timestamp;
        const prev = this.frameCache.get(ts);
        if (prev && prev !== frame) {
          if (prev === this.activeFrame) {
            this.activeFrame = frame;
          }
          try {
            prev.close();
          } catch {
            // ignore
          }
        }
        this.frameCache.set(ts, frame);
        this.wakeWaiters();
      },
      error: (err) => {
        this.fatalError = err instanceof Error ? err : new Error(String(err));
        this.wakeWaiters();
      },
    });

    decoder.configure(this.config);
    this.decoder = decoder;
    this.decodeCursor = keyframeIdx;
    this.runStartIdx = keyframeIdx;
  }

  private findCachedFrame(targetPtsUs: number, allowFuzzy: boolean): VideoFrame | null {
    const exact = this.frameCache.get(targetPtsUs);
    if (exact) return exact;

    let bestClose: VideoFrame | null = null;
    let bestCloseDist = 1500; // 1.5ms exact-rounding tolerance
    for (const [ts, frame] of this.frameCache.entries()) {
      const dist = Math.abs(ts - targetPtsUs);
      if (dist <= bestCloseDist) {
        bestCloseDist = dist;
        bestClose = frame;
      }
    }
    if (bestClose) return bestClose;

    if (!allowFuzzy || this.frameCache.size === 0) return null;

    // Best-effort nearest frame <= targetPtsUs (or closest overall) for slightly malformed streams
    let bestLe: VideoFrame | null = null;
    let bestLeTs = -Infinity;
    let closestAny: VideoFrame | null = null;
    let closestAnyDist = Infinity;

    for (const [ts, frame] of this.frameCache.entries()) {
      if (ts <= targetPtsUs + 2000 && ts > bestLeTs) {
        bestLeTs = ts;
        bestLe = frame;
      }
      const dist = Math.abs(ts - targetPtsUs);
      if (dist < closestAnyDist) {
        closestAnyDist = dist;
        closestAny = frame;
      }
    }
    return bestLe || closestAny;
  }

  private evictOldFrames(targetPtsUs: number, protectFrame: VideoFrame | null) {
    // Keep a small lookback margin for slight B-frame jitter, but release GPU surfaces promptly
    const cutoffUs = targetPtsUs - 180_000;
    for (const [ts, frame] of Array.from(this.frameCache.entries())) {
      if (frame === protectFrame) continue;
      if (ts < cutoffUs) {
        try {
          frame.close();
        } catch {
          // ignore
        }
        this.frameCache.delete(ts);
      }
    }

    // Hard cap on cache size so GPU texture memory remains tightly bounded on 4K/8K footage
    if (this.frameCache.size > 36) {
      const entries = Array.from(this.frameCache.entries())
        .filter(([, frame]) => frame !== protectFrame)
        .sort((a, b) => Math.abs(b[0] - targetPtsUs) - Math.abs(a[0] - targetPtsUs));
      while (this.frameCache.size > 32 && entries.length > 0) {
        const [ts, frame] = entries.shift()!;
        try {
          frame.close();
        } catch {
          // ignore
        }
        this.frameCache.delete(ts);
      }
    }
  }

  private async feedSamples(count: number): Promise<void> {
    if (!this.decoder || this.decoder.state !== 'configured' || this.disposed) return;
    const samples = this.track.samples;
    const endIdx = Math.min(samples.length, this.decodeCursor + count);
    if (endIdx <= this.decodeCursor) return;

    // Slice compressed sample payloads from the source Blob on demand (zero full-file RAM copy)
    const slicePromises: Array<Promise<{ idx: number; buf: ArrayBuffer }>> = [];
    for (let idx = this.decodeCursor; idx < endIdx; idx++) {
      const s = samples[idx];
      slicePromises.push(
        this.blob
          .slice(s.offset, s.offset + s.size)
          .arrayBuffer()
          .then((buf) => ({ idx, buf }))
      );
    }

    const loaded = await Promise.all(slicePromises);
    if (this.disposed || !this.decoder || this.decoder.state !== 'configured' || this.fatalError) {
      return;
    }

    for (const item of loaded) {
      if (this.disposed || !this.decoder || this.decoder.state !== 'configured' || this.fatalError) {
        return;
      }
      const s = samples[item.idx];
      const chunk = new EncodedVideoChunk({
        type: s.isKeyframe ? 'key' : 'delta',
        timestamp: s.ptsUs,
        duration: s.durationUs,
        data: item.buf,
      });
      this.decoder.decode(chunk);
      this.decodeCursor = item.idx + 1;
    }
  }

  /**
   * Returns the exact decoded VideoFrame for `sourceTime` (in seconds).
   * The VideoFrame remains owned by this stream; callers must NOT close it.
   */
  async getFrameAtTime(sourceTime: number): Promise<VideoFrame | null> {
    if (this.disposed || this.fatalError) return null;

    const samples = this.track.samples;
    if (samples.length === 0) return null;

    const targetIdx = findSampleIndexForTime(this.track, sourceTime);
    const targetSample = samples[targetIdx];
    const targetPtsUs = targetSample.ptsUs;

    // Fast path: exact same source sample as the previous exported frame (e.g. 120fps on 24/25/30fps source)
    if (targetIdx === this.lastTargetSampleIdx && this.activeFrame) {
      return this.activeFrame;
    }

    // Fast path: target frame is already sitting in our B-frame reorder cache
    const cached = this.findCachedFrame(targetPtsUs, false);
    if (cached) {
      this.activeFrame = cached;
      this.lastTargetSampleIdx = targetIdx;
      this.lastTargetPtsUs = targetPtsUs;
      this.evictOldFrames(targetPtsUs, cached);
      return cached;
    }

    const targetKeyIdx = this.track.prevKeyframeIdx[targetIdx];
    const needReset =
      !this.decoder ||
      this.decoder.state !== 'configured' ||
      this.decodeCursor < 0 ||
      targetIdx < this.runStartIdx ||
      (this.lastTargetPtsUs >= 0 && targetPtsUs < this.lastTargetPtsUs - 180_000) ||
      (this.flushedAtEnd && targetIdx < this.decodeCursor) ||
      (targetIdx > this.decodeCursor + 48 && targetKeyIdx > this.decodeCursor);

    if (needReset) {
      try {
        this.resetDecoderAt(targetKeyIdx);
      } catch (err) {
        this.fatalError = err instanceof Error ? err : new Error(String(err));
        return null;
      }
    }

    // Hardware decoders (VideoToolbox / MediaFoundation / VAAPI) buffer up to 16 DPB frames for
    // B-frame reordering before emitting `targetSample`. Feed forward sequentially to push it out
    // WITHOUT calling flush() mid-GOP (since flush() forces restarting at a keyframe).
    const baseLookahead = this.track.hasBFrames ? 28 : 14;
    let feedHorizon = Math.min(samples.length, Math.max(this.decodeCursor, targetIdx + 1) + baseLookahead);
    const hardFeedLimit = Math.min(samples.length, targetIdx + 64);
    const deadline = performance.now() + 4500;

    while (!this.disposed && !this.fatalError && performance.now() < deadline) {
      const hit = this.findCachedFrame(targetPtsUs, false);
      if (hit) {
        this.activeFrame = hit;
        this.lastTargetSampleIdx = targetIdx;
        this.lastTargetPtsUs = targetPtsUs;
        this.evictOldFrames(targetPtsUs, hit);
        return hit;
      }

      if (!this.decoder || this.decoder.state !== 'configured') break;

      if (this.decodeCursor < feedHorizon) {
        // Respect hardware decoder queue depth so we never flood VideoToolbox/D3D11 surfaces
        if (this.decoder.decodeQueueSize >= 10) {
          await this.waitForDecoderEvent(40);
          continue;
        }
        const neededToTarget = targetIdx + 1 - this.decodeCursor;
        const batch = neededToTarget > 0 ? Math.min(6, neededToTarget) : Math.min(2, feedHorizon - this.decodeCursor);
        try {
          await this.feedSamples(batch);
        } catch (err) {
          this.fatalError = err instanceof Error ? err : new Error(String(err));
          break;
        }
        // Give VideoDecoder output callback a turn to fire right after feeding
        await this.waitForDecoderEvent(12);
        continue;
      }

      // If we've fed all samples through the very end of the file, flush the DPB to drain trailing frames
      if (this.decodeCursor >= samples.length && !this.flushedAtEnd) {
        this.flushedAtEnd = true;
        try {
          await Promise.race([
            this.decoder.flush(),
            new Promise<void>((r) => window.setTimeout(r, 2500)),
          ]);
        } catch (err) {
          this.fatalError = err instanceof Error ? err : new Error(String(err));
          break;
        }
        const postFlushHit = this.findCachedFrame(targetPtsUs, true);
        if (postFlushHit) {
          this.activeFrame = postFlushHit;
          this.lastTargetSampleIdx = targetIdx;
          this.lastTargetPtsUs = targetPtsUs;
          this.evictOldFrames(targetPtsUs, postFlushHit);
          return postFlushHit;
        }
        break;
      }

      // If decoder has drained everything queued so far but still hasn't emitted targetPtsUs,
      // nudge the lookahead horizon slightly forward (handles deep hierarchical B-pyramids).
      if (this.decoder.decodeQueueSize === 0 && feedHorizon < hardFeedLimit) {
        feedHorizon = Math.min(hardFeedLimit, feedHorizon + 8);
        continue;
      }

      // If we already emitted frames strictly past targetPtsUs and queue is empty, target sample
      // had an irregular/dropped timestamp — fall back to closest cached frame immediately.
      if (this.decoder.decodeQueueSize === 0) {
        let maxCachedTs = -Infinity;
        for (const ts of this.frameCache.keys()) {
          if (ts > maxCachedTs) maxCachedTs = ts;
        }
        if (maxCachedTs > targetPtsUs + 100_000) {
          break;
        }
      }

      await this.waitForDecoderEvent(35);
    }

    if (this.fatalError) return null;

    const fallbackHit = this.findCachedFrame(targetPtsUs, true);
    if (fallbackHit) {
      this.activeFrame = fallbackHit;
      this.lastTargetSampleIdx = targetIdx;
      this.lastTargetPtsUs = targetPtsUs;
      this.evictOldFrames(targetPtsUs, fallbackHit);
      return fallbackHit;
    }

    return this.activeFrame;
  }

  hasFatalError(): boolean {
    return this.fatalError !== null;
  }

  dispose() {
    this.disposed = true;
    this.wakeWaiters();
    this.clearCache(null);
    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') {
          this.decoder.close();
        }
      } catch {
        // ignore
      }
      this.decoder = null;
    }
  }
}

/**
 * Computes a deterministic stream key so simultaneous clips sharing the exact same media & timing
 * (e.g. a 3-panel split-screen using the same video at the same offset) share ONE hardware
 * VideoDecoder cleanly, while clips using the same media at different offsets or speeds get
 * completely independent sequential decoders with zero contention.
 */
export function buildClipStreamKey(clip: TimelineClip): string {
  const speed = clip.audio?.speed ?? 1;
  return `${clip.mediaId || ''}|${clip.startTime.toFixed(4)}|${clip.trimStart.toFixed(4)}|${speed.toFixed(4)}`;
}

/**
 * Pool of sequential WebCodecs hardware decoders for deterministic, zero-lag MP4/MOV export.
 * Automatically probes each unique source file once (streaming only its `moov` box) and falls
 * back gracefully (returning `null`) for WebM, fragmented MP4, rotated MOVs, or unsupported codecs.
 */
export class WebCodecsExportPool {
  private readonly maxStreams: number;
  private readonly preparedMedia = new Map<string, PreparedMediaTrack | null>();
  private readonly preparingPromises = new Map<string, Promise<PreparedMediaTrack | null>>();
  private readonly streams = new Map<string, SequentialWebCodecsStream>();
  private readonly streamLastUsed = new Map<string, number>();
  private readonly failedStreams = new Set<string>();
  private disposed = false;

  constructor(maxStreams = 8) {
    this.maxStreams = maxStreams;
  }

  static isSupported(): boolean {
    return (
      typeof VideoDecoder !== 'undefined' &&
      typeof EncodedVideoChunk !== 'undefined' &&
      typeof VideoFrame !== 'undefined'
    );
  }

  async prepareMedia(media: MediaItem): Promise<boolean> {
    if (this.disposed || !WebCodecsExportPool.isSupported() || !media.url || media.isDemoStillVideo) {
      return false;
    }
    if (this.preparedMedia.has(media.id)) {
      return this.preparedMedia.get(media.id) !== null;
    }
    const inFlight = this.preparingPromises.get(media.id);
    if (inFlight) {
      return (await inFlight) !== null;
    }

    const promise = (async (): Promise<PreparedMediaTrack | null> => {
      try {
        const res = await fetch(media.url);
        if (!res.ok || this.disposed) return null;
        const blob = await res.blob();
        if (this.disposed) return null;

        const track = await parseMp4VideoTrackFromBlob(blob);
        if (!track || track.samples.length === 0) return null;

        // Rotated phone MOVs rely on <video>'s native tkhd display-matrix rotation;
        // let them use the isolated per-stream rVFC <video> fallback cleanly.
        if (track.rotationDegrees !== 0) {
          return null;
        }

        const codecCandidates = [track.codec];
        if ((track.codec.startsWith('avc1.') || track.codec.startsWith('avc3.')) && track.codec.length === 11) {
          const masked = `${track.codec.slice(0, 7)}00${track.codec.slice(9)}`;
          if (masked !== track.codec) codecCandidates.push(masked);
        }

        const accelModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference'];
        let chosenConfig: VideoDecoderConfig | null = null;
        for (const hardwareAcceleration of accelModes) {
          for (const codec of codecCandidates) {
            const cfg: VideoDecoderConfig = {
              codec,
              codedWidth: track.codedWidth,
              codedHeight: track.codedHeight,
              description: track.description,
              hardwareAcceleration,
            };
            try {
              const support = await VideoDecoder.isConfigSupported(cfg);
              if (support.supported) {
                chosenConfig = support.config || cfg;
                break;
              }
            } catch {
              // try next candidate
            }
          }
          if (chosenConfig) break;
        }

        if (!chosenConfig) return null;
        return { blob, track, config: chosenConfig };
      } catch {
        return null;
      }
    })().finally(() => {
      this.preparingPromises.delete(media.id);
    });

    this.preparingPromises.set(media.id, promise);
    const result = await promise;
    this.preparedMedia.set(media.id, result);
    return result !== null;
  }

  async getFrameForClip(
    clip: TimelineClip,
    media: MediaItem,
    sourceTime: number
  ): Promise<VideoFrame | null> {
    if (this.disposed || !WebCodecsExportPool.isSupported()) return null;

    const streamKey = buildClipStreamKey(clip);
    if (this.failedStreams.has(streamKey)) return null;

    let prepared = this.preparedMedia.get(media.id);
    if (prepared === undefined) {
      await this.prepareMedia(media);
      prepared = this.preparedMedia.get(media.id);
    }
    if (!prepared || this.disposed) return null;

    let stream = this.streams.get(streamKey);
    if (!stream) {
      stream = new SequentialWebCodecsStream(prepared.blob, prepared.track, prepared.config);
      this.streams.set(streamKey, stream);
    }
    this.streamLastUsed.set(streamKey, performance.now());

    const frame = await stream.getFrameAtTime(sourceTime);
    if (!frame || stream.hasFatalError()) {
      this.failedStreams.add(streamKey);
      stream.dispose();
      this.streams.delete(streamKey);
      this.streamLastUsed.delete(streamKey);
      return null;
    }

    return frame;
  }

  evictIdleStreams(activeStreamKeys: Set<string>) {
    const cap = Math.max(this.maxStreams, activeStreamKeys.size);
    if (this.streams.size <= cap) return;

    const candidates = Array.from(this.streams.keys())
      .filter((key) => !activeStreamKeys.has(key))
      .sort((a, b) => (this.streamLastUsed.get(a) ?? 0) - (this.streamLastUsed.get(b) ?? 0));

    while (this.streams.size > cap && candidates.length > 0) {
      const evictKey = candidates.shift()!;
      const stream = this.streams.get(evictKey);
      stream?.dispose();
      this.streams.delete(evictKey);
      this.streamLastUsed.delete(evictKey);
    }
  }

  dispose() {
    this.disposed = true;
    this.streams.forEach((s) => s.dispose());
    this.streams.clear();
    this.streamLastUsed.clear();
    this.failedStreams.clear();
    this.preparedMedia.clear();
    this.preparingPromises.clear();
  }
}

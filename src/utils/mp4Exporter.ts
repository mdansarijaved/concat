import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type { MediaItem, Sequence } from '../types/editor';
import { HybridCompositor } from '../engine/webgpuCompositor';
import { audioEngine } from './audioEngine';
import { mediaCache } from './mediaLoader';
import { clampEvenDimension } from '../data/resolutionPresets';
import { clamp } from './timecode';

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
  shouldAbort: () => boolean;
  onProgress: (frame: number, totalFrames: number, phase: string) => void;
}

export interface Mp4ExportResult {
  blob: Blob;
  ext: 'mp4' | 'webm';
  mimeType: string;
  codecLabel: string;
}

interface SelectedVideoEncoderConfig {
  config: VideoEncoderConfig;
  muxerCodec: 'avc' | 'hevc';
  label: string;
}

interface SelectedAudioEncoderConfig {
  config: AudioEncoderConfig;
  sampleRate: number;
}

async function selectVideoEncoderConfig(
  rawWidth: number,
  rawHeight: number,
  fps: number,
  bitrate: number
): Promise<SelectedVideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;

  const width = clampEvenDimension(rawWidth);
  const height = clampEvenDimension(rawHeight);
  const pixels = width * height;

  // Ordered H.264 AVC Level candidates so encoders and QuickTime Player accept every resolution cleanly
  const avcCodecs =
    pixels > 4096 * 2304
      ? ['avc1.64003E', 'avc1.64003C', 'avc1.4D003E', 'avc1.640034']
      : pixels > 1920 * 1080
      ? ['avc1.640034', 'avc1.640033', 'avc1.4D0034', 'avc1.4D0033', 'avc1.64002A']
      : ['avc1.64002A', 'avc1.640028', 'avc1.4D002A', 'avc1.42E028', 'avc1.64001F'];

  const accelModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference', 'prefer-software'];

  for (const hardwareAcceleration of accelModes) {
    for (const codec of avcCodecs) {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'quality',
        hardwareAcceleration,
        avc: { format: 'avc' },
      };
      try {
        const support = await VideoEncoder.isConfigSupported(cfg);
        if (support.supported) {
          return {
            config: support.config || cfg,
            muxerCodec: 'avc',
            label: `H.264 (${codec})`,
          };
        }
      } catch {
        // try next
      }
    }
  }

  // Fallback for 6K/8K on GPUs whose H.264 hardware caps at 4K: QuickTime & VLC natively play hvc1 HEVC!
  const hevcCodecs = ['hvc1.1.6.L153.B0', 'hvc1.1.6.L150.B0', 'hvc1.1.6.L180.B0'];
  for (const hardwareAcceleration of accelModes) {
    for (const codec of hevcCodecs) {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration,
      };
      try {
        const support = await VideoEncoder.isConfigSupported(cfg);
        if (support.supported) {
          return {
            config: support.config || cfg,
            muxerCodec: 'hevc',
            label: `HEVC (${codec})`,
          };
        }
      } catch {
        // try next
      }
    }
  }

  return null;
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
  return Math.min(Math.max(0, desiredTime), Math.max(0.01, dur - 0.03));
}

function waitVideoReadyState(video: HTMLVideoElement, timeoutMs = 4000): Promise<void> {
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

function waitVideoSeeked(video: HTMLVideoElement, timeoutMs = 4000): Promise<void> {
  if (!video.seeking && video.readyState >= 2) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', check);
      video.removeEventListener('canplay', check);
      video.removeEventListener('error', onErr);
    };
    const check = () => {
      if (!video.seeking && video.readyState >= 2) {
        cleanup();
        resolve();
      }
    };
    const onErr = () => {
      cleanup();
      resolve();
    };
    video.addEventListener('seeked', check);
    video.addEventListener('canplay', check);
    video.addEventListener('error', onErr, { once: true });
    timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
  });
}

interface IsolatedExportVideoPool {
  videos: Map<string, HTMLVideoElement>;
  host: HTMLDivElement | null;
  activeClipByMedia: Map<string, string>;
  lastWokenAt: Map<string, number>;
  dispose: () => void;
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
 * Builds isolated DOM-attached <video> elements purely for export so PreviewPanel
 * playhead renders/notify() listeners can never race or reset video.currentTime,
 * and Chrome never throttles detached background video elements.
 */
async function prepareIsolatedExportVideos(
  sequence: Sequence,
  startTime: number,
  endTime: number,
  mediaMap: Map<string, MediaItem>
): Promise<IsolatedExportVideoPool> {
  const firstTargets = new Map<string, { item: MediaItem; initialTime: number }>();
  for (const clip of sequence.clips) {
    if (clip.disabled || clip.type !== 'video' || !clip.mediaId) continue;
    const clipEnd = clip.startTime + clip.duration;
    if (clipEnd < startTime || clip.startTime > endTime) continue;
    const media = mediaMap.get(clip.mediaId);
    if (!media || media.isDemoStillVideo || !media.url) continue;

    if (!firstTargets.has(media.id)) {
      const speed = clip.audio?.speed ?? 1;
      const offsetAtStart = Math.max(0, startTime - clip.startTime) * speed;
      const initialTime = clamp(clip.trimStart + offsetAtStart, 0, Math.max(0.1, media.duration));
      firstTargets.set(media.id, { item: media, initialTime });
    }
  }

  const videos = new Map<string, HTMLVideoElement>();
  let host: HTMLDivElement | null = null;
  if (typeof document !== 'undefined' && document.body && firstTargets.size > 0) {
    host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText =
      'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;overflow:hidden;';
    document.body.appendChild(host);
  }

  await Promise.all(
    Array.from(firstTargets.values()).map(async ({ item, initialTime }) => {
      const v = document.createElement('video');
      if (!item.url.startsWith('blob:')) {
        v.crossOrigin = 'anonymous';
      }
      v.preload = 'auto';
      v.playsInline = true;
      v.muted = true;
      if (host) {
        v.style.cssText = 'width:2px;height:2px;display:block;';
        host.appendChild(v);
      }
      v.src = item.url;
      videos.set(item.id, v);

      await waitVideoReadyState(v, 8000);
      await primeVideoDecoderSink(v);

      const safeTarget = getSafeVideoTarget(v, initialTime);
      if (Math.abs(v.currentTime - safeTarget) > 0.004 || v.seeking) {
        if (!v.seeking) {
          try {
            v.currentTime = safeTarget;
          } catch {
            return;
          }
        }
        await waitVideoSeeked(v, 4000);
      }
    })
  );

  mediaCache.setExportVideoOverrides(videos);

  return {
    videos,
    host,
    activeClipByMedia: new Map<string, string>(),
    lastWokenAt: new Map<string, number>(),
    dispose: () => {
      mediaCache.setExportVideoOverrides(null);
      videos.forEach((v) => {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {
          // ignore
        }
      });
      videos.clear();
      if (host && host.parentNode) {
        host.parentNode.removeChild(host);
      }
    },
  };
}

/** Seeks every active export video clip precisely to its seqTime frame and wakes idle decoders on clip entry. */
async function syncAndWaitActiveVideos(
  sequence: Sequence,
  seqTime: number,
  mediaMap: Map<string, MediaItem>,
  pool: IsolatedExportVideoPool
): Promise<void> {
  const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
  const activeVideoTasks: Promise<void>[] = [];

  for (const clip of sequence.clips) {
    if (clip.disabled || clip.type !== 'video' || !clip.mediaId) continue;
    if (!visibleTrackIds.has(clip.trackId)) continue;
    if (seqTime < clip.startTime || seqTime > clip.startTime + clip.duration) continue;

    const media = mediaMap.get(clip.mediaId);
    if (!media || media.isDemoStillVideo) continue;

    const v = pool.videos.get(media.id) ?? mediaCache.get(media, true)?.videoEl;
    if (!v) continue;

    const speed = clip.audio?.speed ?? 1;
    const localTime = (seqTime - clip.startTime) * speed;
    const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

    activeVideoTasks.push(
      (async () => {
        if (v.readyState < 2) {
          await waitVideoReadyState(v, 5000);
        }

        // Re-wake hardware VideoToolbox decoder cleanly on new clip entry or after >12s idle (4K multi-clip exports)
        const prevClipId = pool.activeClipByMedia.get(media.id);
        const now = performance.now();
        const lastWoke = pool.lastWokenAt.get(media.id) ?? 0;
        if (prevClipId !== clip.id || now - lastWoke > 12_000) {
          pool.activeClipByMedia.set(media.id, clip.id);
          await primeVideoDecoderSink(v);
        }
        pool.lastWokenAt.set(media.id, now);

        if (!v.paused) v.pause();

        const safeTarget = getSafeVideoTarget(v, sourceTime);
        if (v.seeking) {
          await waitVideoSeeked(v, 4000);
        }

        if (Math.abs(v.currentTime - safeTarget) > 0.004) {
          try {
            v.currentTime = safeTarget;
          } catch {
            return;
          }
          await waitVideoSeeked(v, 4000);
        }
      })()
    );
  }

  if (activeVideoTasks.length > 0) {
    await Promise.all(activeVideoTasks);
  }
}

/**
 * Deterministic QuickTime / VLC / Premiere compatible MP4 export powered by WebCodecs + mp4-muxer (fastStart).
 * Pre-warms multi-clip videos, waits for exact frame seeks, and renders offline stereo AAC audio.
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

  const videoChoice = await selectVideoEncoderConfig(w, h, fps, bitrate);

  if (videoChoice && typeof VideoFrame !== 'undefined') {
    mediaCache.pauseAllVideos();

    onProgress(0, totalFrames, 'Preparing Video Clips');
    const videoPool = await prepareIsolatedExportVideos(sequence, startTime, endTime, mediaMap);
    if (shouldAbort()) {
      videoPool.dispose();
      throw new Error('Export cancelled');
    }

    let audioBuffer: AudioBuffer | null = null;
    let audioSelection: SelectedAudioEncoderConfig | null = null;
    if (includeAudio) {
      audioSelection = await selectAudioEncoderConfig();
      if (audioSelection) {
        onProgress(0, totalFrames, 'Mixing Audio');
        audioBuffer = await audioEngine.renderOfflineAudioMix(
          sequence,
          startTime,
          endTime,
          mediaMap,
          audioSelection.sampleRate
        );
      }
    }

    const useAudio = Boolean(audioBuffer && audioSelection && typeof AudioData !== 'undefined');
    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: {
        codec: videoChoice.muxerCodec,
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
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });

    let fatalError: Error | null = null;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        muxer.addVideoChunk(chunk, meta);
      },
      error: (err) => {
        fatalError = err instanceof Error ? err : new Error(String(err));
      },
    });
    videoEncoder.configure(videoChoice.config);

    let audioEncoder: AudioEncoder | null = null;
    if (useAudio && audioSelection) {
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          muxer.addAudioChunk(chunk, meta);
        },
        error: (err) => {
          fatalError = err instanceof Error ? err : new Error(String(err));
        },
      });
      audioEncoder.configure(audioSelection.config);
    }

    try {
      // Encode offline audio mix to AAC frames aligned cleanly from t = 0
      if (audioEncoder && audioBuffer && audioSelection && typeof AudioData !== 'undefined') {
        const ch0 = audioBuffer.getChannelData(0);
        const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
        const sampleCount = audioBuffer.length;
        const sr = audioSelection.sampleRate;
        const chunkFrames = 1024;

        for (let offset = 0; offset < sampleCount; offset += chunkFrames) {
          if (shouldAbort() || fatalError) break;
          const count = Math.min(chunkFrames, sampleCount - offset);
          const planar = new Float32Array(count * 2);
          planar.set(ch0.subarray(offset, offset + count), 0);
          planar.set(ch1.subarray(offset, offset + count), count);

          const audioData = new AudioData({
            format: 'f32-planar',
            sampleRate: sr,
            numberOfFrames: count,
            numberOfChannels: 2,
            timestamp: Math.round((offset / sr) * 1_000_000),
            data: planar,
          });
          audioEncoder.encode(audioData);
          audioData.close();

          if (audioEncoder.encodeQueueSize > 16) {
            await new Promise((r) => window.setTimeout(r, 4));
          }
        }
      }

      // Deterministic frame-by-frame video decode -> WebGPU composite -> VideoEncoder
      for (let i = 0; i < totalFrames; i++) {
        if (shouldAbort()) break;
        if (fatalError) throw fatalError;

        const seqTime = startTime + i / fps;
        await syncAndWaitActiveVideos(sequence, seqTime, mediaMap, videoPool);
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

        onProgress(i + 1, totalFrames, 'Encoding MP4');

        while (videoEncoder.encodeQueueSize > 6 && !shouldAbort() && !fatalError) {
          await new Promise((r) => window.setTimeout(r, 6));
        }
        if (i % 4 === 0) {
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
        }
      }

      if (fatalError) throw fatalError;

      if (!shouldAbort()) {
        onProgress(totalFrames, totalFrames, 'Finalizing FastStart MP4');
        await videoEncoder.flush();
        if (audioEncoder) await audioEncoder.flush();
        muxer.finalize();

        const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
        return {
          blob,
          ext: 'mp4',
          mimeType: 'video/mp4',
          codecLabel: videoChoice.label,
        };
      }

      throw new Error('Export cancelled');
    } finally {
      videoPool.dispose();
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
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  const donePromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: chosen.mime }));
  });

  const fallbackPool = await prepareIsolatedExportVideos(sequence, startTime, endTime, mediaMap);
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
          onProgress(totalFrames, totalFrames, 'Finalizing WebM');
          resolve();
          return;
        }
        compositor.render(w, h, sequence, seqTime, mediaMap, { isPlaying: true, isExport: true });
        onProgress(Math.min(totalFrames, Math.round(elapsedSec * fps)), totalFrames, 'Recording WebM');
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    recorder.stop();
    audioMix?.stop();
    const blob = await donePromise;
    return {
      blob,
      ext: chosen.ext,
      mimeType: chosen.mime,
      codecLabel: chosen.mime,
    };
  } finally {
    fallbackPool.dispose();
  }
}

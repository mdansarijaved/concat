import { MediaItem } from '../types/editor';
import { generateSpeechWaveform } from '../data/initialProject';
import { uid } from './timecode';

export interface LoadedMediaAsset {
  kind: 'video' | 'image' | 'audio';
  imageEl?: HTMLImageElement;
  fallbackImageEl?: HTMLImageElement;
  videoEl?: HTMLVideoElement;
  audioBuffer?: AudioBuffer;
  ready: boolean;
}

class MediaCacheManager {
  private cache = new Map<string, LoadedMediaAsset>();
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  get(item: MediaItem): LoadedMediaAsset | undefined {
    if (typeof window === 'undefined') return undefined;
    if (!item.url) return undefined;

    const existing = this.cache.get(item.id);
    if (existing) return existing;

    if (item.kind === 'image' || item.isDemoStillVideo) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const entry: LoadedMediaAsset = {
        kind: 'image',
        imageEl: img,
        ready: false,
      };
      this.cache.set(item.id, entry);
      img.onload = () => {
        entry.ready = true;
        this.notify();
      };
      img.src = item.url;
      return entry;
    }

    if (item.kind === 'video') {
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      video.playsInline = true;
      video.muted = true;

      let fallbackImg: HTMLImageElement | undefined;
      if (item.thumbnailUrl) {
        fallbackImg = new Image();
        fallbackImg.crossOrigin = 'anonymous';
        fallbackImg.onload = () => this.notify();
        fallbackImg.src = item.thumbnailUrl;
      }

      const entry: LoadedMediaAsset = {
        kind: 'video',
        videoEl: video,
        fallbackImageEl: fallbackImg,
        ready: false,
      };
      this.cache.set(item.id, entry);

      const markReady = () => {
        entry.ready = true;
        this.notify();
      };

      video.addEventListener('loadeddata', markReady);
      video.addEventListener('canplay', markReady);
      video.addEventListener('seeked', () => this.notify());
      video.src = item.url;
      video.load();
      return entry;
    }

    return undefined;
  }

  // Hardware-friendly video sync: lets hardware decoder play continuously when playing,
  // and cleanly seeks without thrashing when scrubbing or paused!
  syncVideoElement(
    video: HTMLVideoElement,
    targetTime: number,
    isPlaying: boolean,
    playbackRate = 1
  ) {
    if (video.readyState < 1) return;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 60;
    const safeTarget = Math.min(Math.max(0, targetTime), Math.max(0.01, dur - 0.03));

    if (isPlaying && playbackRate > 0) {
      if (Math.abs(video.playbackRate - playbackRate) > 0.05) {
        try {
          video.playbackRate = Math.min(4, Math.max(0.25, playbackRate));
        } catch {
          // ignore
        }
      }
      if (video.paused) {
        if (Math.abs(video.currentTime - safeTarget) > 0.08) {
          try {
            video.currentTime = safeTarget;
          } catch {
            // ignore
          }
        }
        video.play().catch(() => {});
      } else if (Math.abs(video.currentTime - safeTarget) > 0.32 && !video.seeking) {
        try {
          video.currentTime = safeTarget;
        } catch {
          // ignore
        }
      }
    } else {
      if (!video.paused) {
        video.pause();
      }
      if (Math.abs(video.currentTime - safeTarget) > 0.035 && !video.seeking) {
        try {
          video.currentTime = safeTarget;
        } catch {
          // ignore
        }
      }
    }
  }

  pauseAllVideos() {
    this.cache.forEach((entry) => {
      if (entry.videoEl && !entry.videoEl.paused) {
        entry.videoEl.pause();
      }
    });
  }

  setAudioBuffer(mediaId: string, audioBuffer: AudioBuffer) {
    const existing = this.cache.get(mediaId);
    if (existing) {
      existing.audioBuffer = audioBuffer;
      existing.ready = true;
    } else {
      this.cache.set(mediaId, {
        kind: 'audio',
        audioBuffer,
        ready: true,
      });
    }
    this.notify();
  }

  getAudioBuffer(mediaId: string): AudioBuffer | undefined {
    return this.cache.get(mediaId)?.audioBuffer;
  }

  preloadLibrary(items: MediaItem[]) {
    if (typeof window === 'undefined') return;
    items.forEach((item) => {
      if (item.url) this.get(item);
    });
  }
}

export const mediaCache = new MediaCacheManager();

async function extractVideoMetaAndThumbnails(
  url: string
): Promise<{ duration: number; width: number; height: number; thumbnailUrl: string; filmstripFrames: string[] }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;

    video.onerror = () => reject(new Error('Could not decode video file'));

    video.onloadedmetadata = async () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      const width = video.videoWidth || 1920;
      const height = video.videoHeight || 1080;

      const canvas = document.createElement('canvas');
      const thumbW = 240;
      const thumbH = Math.max(90, Math.round((thumbW * height) / width));
      canvas.width = thumbW;
      canvas.height = thumbH;
      const ctx = canvas.getContext('2d');

      const frames: string[] = [];
      const count = 6;

      const captureAt = (t: number) =>
        new Promise<string>((res) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked);
            if (ctx) {
              ctx.drawImage(video, 0, 0, thumbW, thumbH);
              res(canvas.toDataURL('image/jpeg', 0.72));
            } else {
              res('');
            }
          };
          video.addEventListener('seeked', onSeeked);
          video.currentTime = Math.min(Math.max(0.05, t), Math.max(0.05, duration - 0.1));
        });

      try {
        for (let i = 0; i < count; i++) {
          const t = (duration * (i + 0.5)) / count;
          const frame = await captureAt(t);
          if (frame) frames.push(frame);
        }
      } catch {
        // fallback if seeking fails
      }

      resolve({
        duration,
        width,
        height,
        thumbnailUrl: frames[0] || '',
        filmstripFrames: frames,
      });
    };

    video.src = url;
  });
}

async function extractAudioMeta(
  file: File,
  mediaId: string
): Promise<{ duration: number; waveform: number[] }> {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    mediaCache.setAudioBuffer(mediaId, decoded);

    const channel = decoded.getChannelData(0);
    const bars = 84;
    const blockSize = Math.max(1, Math.floor(channel.length / bars));
    const waveform: number[] = [];
    let peakMax = 0.001;

    for (let i = 0; i < bars; i++) {
      let sum = 0;
      const start = i * blockSize;
      for (let j = 0; j < blockSize; j += 4) {
        const val = Math.abs(channel[start + j] || 0);
        sum += val;
      }
      const avg = sum / Math.max(1, blockSize / 4);
      if (avg > peakMax) peakMax = avg;
      waveform.push(avg);
    }

    const normalized = waveform.map((v) => Math.max(0.08, Math.min(1, v / peakMax)));
    await ctx.close();
    return {
      duration: decoded.duration || 8,
      waveform: normalized,
    };
  } catch {
    return {
      duration: 10,
      waveform: generateSpeechWaveform(Math.floor(Math.random() * 100), 80),
    };
  }
}

async function extractImageMeta(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 1920, height: img.naturalHeight || 1080 });
    img.onerror = () => resolve({ width: 1920, height: 1080 });
    img.src = url;
  });
}

export async function importMediaFile(file: File): Promise<MediaItem> {
  const id = uid('media');
  const url = URL.createObjectURL(file);
  const mime = file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(ext)) {
    try {
      const meta = await extractVideoMetaAndThumbnails(url);
      const item: MediaItem = {
        id,
        name: file.name,
        kind: 'video',
        subCategory: 'video',
        duration: meta.duration,
        url,
        thumbnailUrl: meta.thumbnailUrl,
        filmstripFrames: meta.filmstripFrames,
        width: meta.width,
        height: meta.height,
        createdAt: Date.now(),
      };
      mediaCache.get(item);
      return item;
    } catch {
      return {
        id,
        name: file.name,
        kind: 'video',
        subCategory: 'video',
        duration: 12,
        url,
        createdAt: Date.now(),
      };
    }
  }

  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(ext)) {
    const meta = await extractAudioMeta(file, id);
    return {
      id,
      name: file.name,
      kind: 'audio',
      subCategory: 'audio',
      duration: meta.duration,
      url,
      waveform: meta.waveform,
      createdAt: Date.now(),
    };
  }

  const dims = await extractImageMeta(url);
  const item: MediaItem = {
    id,
    name: file.name,
    kind: 'image',
    subCategory: 'images',
    duration: 6,
    url,
    thumbnailUrl: url,
    width: dims.width,
    height: dims.height,
    createdAt: Date.now(),
  };
  mediaCache.get(item);
  return item;
}

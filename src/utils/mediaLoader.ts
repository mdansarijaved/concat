import { MediaItem } from '../types/editor';
import { generateSpeechWaveform } from '../data/initialProject';
import { saveMediaFileToVault } from './projectVault';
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
  private audioBuffers = new Map<string, AudioBuffer>();
  private decodingAudioIds = new Set<string>();
  private preloadedThumbs = new Set<string>();
  private decodeCtx: AudioContext | null = null;
  private listeners = new Set<() => void>();
  private exportVideoOverrides: Map<string, LoadedMediaAsset> | null = null;

  setExportVideoOverrides(overrides: Map<string, HTMLVideoElement> | null) {
    if (!overrides) {
      this.exportVideoOverrides = null;
      return;
    }
    const next = new Map<string, LoadedMediaAsset>();
    overrides.forEach((videoEl, mediaId) => {
      const existing = this.cache.get(mediaId);
      next.set(mediaId, {
        kind: 'video',
        videoEl,
        fallbackImageEl: existing?.fallbackImageEl,
        ready: videoEl.readyState >= 2,
      });
    });
    this.exportVideoOverrides = next;
  }

  getDecodeAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.decodeCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.decodeCtx = new AudioCtx();
    }
    return this.decodeCtx;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  get(item: MediaItem, forExport = false): LoadedMediaAsset | undefined {
    if (typeof window === 'undefined') return undefined;
    if (!item.url) return undefined;

    if (forExport && item.kind === 'video' && this.exportVideoOverrides) {
      const override = this.exportVideoOverrides.get(item.id);
      if (override) {
        override.ready = Boolean(override.videoEl && override.videoEl.readyState >= 2);
        return override;
      }
    }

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
      if (item.url && item.url.startsWith('blob:')) {
        // blob: URLs are same-origin; omitting crossOrigin avoids Chromium CORS glitches
      } else {
        video.crossOrigin = 'anonymous';
      }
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
  // and cleanly seeks without thrashing when scrubbing or paused (or exact 2ms seek during offline export)!
  syncVideoElement(
    video: HTMLVideoElement,
    targetTime: number,
    isPlaying: boolean,
    playbackRate = 1,
    exactSeek = false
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
      const threshold = exactSeek ? 0.002 : 0.035;
      if (Math.abs(video.currentTime - safeTarget) > threshold && !video.seeking) {
        try {
          video.currentTime = safeTarget;
        } catch {
          // ignore
        }
      }
    }
  }

  /** Pre-warms a video element so readyState >= 2 and initial frame is decoded before export starts. */
  async ensureVideoReady(
    item: MediaItem,
    initialTime = 0,
    timeoutMs = 8000
  ): Promise<HTMLVideoElement | undefined> {
    const loaded = this.get(item);
    const v = loaded?.videoEl;
    if (!v) return undefined;

    if (v.readyState < 2) {
      if (v.networkState === HTMLMediaElement.NETWORK_EMPTY || v.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) {
        try {
          v.load();
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => {
        if (v.readyState >= 2) {
          resolve();
          return;
        }
        let timer = 0;
        const finish = () => {
          window.clearTimeout(timer);
          v.removeEventListener('canplay', finish);
          v.removeEventListener('loadeddata', finish);
          v.removeEventListener('error', finish);
          resolve();
        };
        v.addEventListener('canplay', finish, { once: true });
        v.addEventListener('loadeddata', finish, { once: true });
        v.addEventListener('error', finish, { once: true });
        timer = window.setTimeout(finish, timeoutMs);
      });
    }

    // Prime Chromium hardware video sink once on unplayed <video> so importExternalTexture has an active frame
    if (v.readyState >= 2 && v.played.length === 0) {
      v.muted = true;
      v.playsInline = true;
      try {
        await v.play();
        await new Promise<void>((r) => window.setTimeout(r, 45));
      } catch {
        // ignore autoplay rejections if any
      } finally {
        v.pause();
      }
    }

    if (v.readyState >= 1) {
      if (!v.paused) v.pause();
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 60;
      const safeTarget = Math.min(Math.max(0, initialTime), Math.max(0.01, dur - 0.03));
      if (Math.abs(v.currentTime - safeTarget) > 0.004 || v.seeking) {
        await new Promise<void>((resolve) => {
          let timer = 0;
          const finish = () => {
            window.clearTimeout(timer);
            v.removeEventListener('seeked', finish);
            v.removeEventListener('error', finish);
            resolve();
          };
          v.addEventListener('seeked', finish, { once: true });
          v.addEventListener('error', finish, { once: true });
          timer = window.setTimeout(finish, 3000);
          if (!v.seeking) {
            try {
              v.currentTime = safeTarget;
            } catch {
              finish();
            }
          }
        });
      }
    }

    return v;
  }

  pauseAllVideos() {
    this.cache.forEach((entry) => {
      if (entry.videoEl && !entry.videoEl.paused) {
        entry.videoEl.pause();
      }
    });
  }

  /** Releases cached video/image/audio resources for a media item (e.g. before relinking offline media). */
  invalidateMedia(mediaId: string) {
    const existing = this.cache.get(mediaId);
    if (existing?.videoEl) {
      try {
        existing.videoEl.pause();
        existing.videoEl.removeAttribute('src');
        existing.videoEl.load();
      } catch {
        // ignore
      }
    }
    this.cache.delete(mediaId);
    this.audioBuffers.delete(mediaId);
    this.decodingAudioIds.delete(mediaId);
    this.notify();
  }

  /** Releases all blob:-backed cache entries when switching between saved projects. */
  clearBlobEntries() {
    for (const [id, entry] of Array.from(this.cache.entries())) {
      const src = entry.videoEl?.src || entry.imageEl?.src || '';
      if (src.startsWith('blob:')) {
        if (entry.videoEl) {
          try {
            entry.videoEl.pause();
            entry.videoEl.removeAttribute('src');
            entry.videoEl.load();
          } catch {
            // ignore
          }
        }
        this.cache.delete(id);
        this.audioBuffers.delete(id);
        this.decodingAudioIds.delete(id);
      }
    }
  }

  setAudioBuffer(mediaId: string, audioBuffer: AudioBuffer) {
    this.audioBuffers.set(mediaId, audioBuffer);
    const existing = this.cache.get(mediaId);
    if (existing) {
      existing.audioBuffer = audioBuffer;
    }
    this.notify();
  }

  getAudioBuffer(mediaId: string): AudioBuffer | undefined {
    return this.audioBuffers.get(mediaId) ?? this.cache.get(mediaId)?.audioBuffer;
  }

  async ensureAudioDecoded(item: MediaItem): Promise<AudioBuffer | undefined> {
    const cached = this.getAudioBuffer(item.id);
    if (cached) return cached;
    if (!item.url) return undefined;
    try {
      const res = await fetch(item.url);
      if (!res.ok) return undefined;
      const arr = await res.arrayBuffer();
      const ctx = this.getDecodeAudioContext();
      if (!ctx) return undefined;
      const decoded = await ctx.decodeAudioData(arr);
      this.setAudioBuffer(item.id, decoded);
      return decoded;
    } catch {
      return undefined;
    }
  }

  private decodeAudioUrlOnce(item: MediaItem) {
    if (!item.url || this.audioBuffers.has(item.id) || this.decodingAudioIds.has(item.id)) return;
    this.decodingAudioIds.add(item.id);
    fetch(item.url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => {
        if (!arr) return;
        const ctx = this.getDecodeAudioContext();
        if (!ctx) return;
        return ctx
          .decodeAudioData(arr)
          .then((decoded) => {
            this.setAudioBuffer(item.id, decoded);
          })
          .catch(() => {
            this.decodingAudioIds.delete(item.id);
          });
      })
      .catch(() => {
        this.decodingAudioIds.delete(item.id);
      });
  }

  preloadLibrary(items: MediaItem[], activeMediaIds?: Set<string>) {
    if (typeof window === 'undefined') return;
    items.forEach((item) => {
      if (!item.url || item.offline) return;
      if (item.kind === 'audio') {
        if (!activeMediaIds || activeMediaIds.has(item.id)) {
          this.decodeAudioUrlOnce(item);
        }
        return;
      }
      if (item.kind === 'video' && activeMediaIds && !activeMediaIds.has(item.id)) {
        // Only preload lightweight poster image once for inactive 4K videos until dragged onto timeline
        if (item.thumbnailUrl && !this.preloadedThumbs.has(item.thumbnailUrl)) {
          this.preloadedThumbs.add(item.thumbnailUrl);
          const img = new Image();
          img.src = item.thumbnailUrl;
        }
        return;
      }
      this.get(item);
      // Also restore embedded audio buffer for active imported videos after a browser reload
      if (
        item.kind === 'video' &&
        item.waveform &&
        item.waveform.length > 0 &&
        (!activeMediaIds || activeMediaIds.has(item.id))
      ) {
        this.decodeAudioUrlOnce(item);
      }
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
      const count = 10;

      const captureAt = (t: number) =>
        new Promise<string>((res) => {
          let settled = false;
          const finish = (dataUrl: string) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            video.removeEventListener('seeked', onSeeked);
            res(dataUrl);
          };
          const onSeeked = () => {
            if (ctx) {
              ctx.drawImage(video, 0, 0, thumbW, thumbH);
              finish(canvas.toDataURL('image/jpeg', 0.72));
            } else {
              finish('');
            }
          };
          const timer = window.setTimeout(() => finish(''), 1400);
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
      } finally {
        // Release hardware video decoder & scratch canvas immediately
        video.pause();
        video.removeAttribute('src');
        video.load();
        canvas.width = 0;
        canvas.height = 0;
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

async function decodeAudioBufferAndWaveform(
  arrayBuffer: ArrayBuffer,
  mediaId: string
): Promise<{ duration: number; waveform: number[] } | null> {
  try {
    const ctx = mediaCache.getDecodeAudioContext();
    if (!ctx) return null;
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    mediaCache.setAudioBuffer(mediaId, decoded);

    const channel = decoded.getChannelData(0);
    const bars = 96;
    const blockSize = Math.max(1, Math.floor(channel.length / bars));
    const waveform: number[] = [];
    let peakMax = 0.001;

    for (let i = 0; i < bars; i++) {
      let sum = 0;
      const start = i * blockSize;
      for (let j = 0; j < blockSize; j += 4) {
        sum += Math.abs(channel[start + j] || 0);
      }
      const avg = sum / Math.max(1, blockSize / 4);
      if (avg > peakMax) peakMax = avg;
      waveform.push(avg);
    }

    const normalized = waveform.map((v) => Math.max(0.06, Math.min(1, v / peakMax)));
    return {
      duration: decoded.duration || 8,
      waveform: normalized,
    };
  } catch {
    return null;
  }
}

async function extractAudioMeta(
  file: File,
  mediaId: string
): Promise<{ duration: number; waveform: number[] }> {
  const ab = await file.arrayBuffer();
  const decoded = await decodeAudioBufferAndWaveform(ab, mediaId);
  if (decoded) return decoded;
  return {
    duration: 10,
    waveform: generateSpeechWaveform(Math.floor(Math.random() * 100), 80),
  };
}

async function extractImageMeta(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 1920, height: img.naturalHeight || 1080 });
    img.onerror = () => resolve({ width: 1920, height: 1080 });
    img.src = url;
  });
}

export async function importMediaFile(file: File, existingMediaId?: string): Promise<MediaItem> {
  const id = existingMediaId || uid('media');
  if (existingMediaId) {
    mediaCache.invalidateMedia(existingMediaId);
  }
  const url = URL.createObjectURL(file);
  const mime = file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  // Persist raw file into OPFS (or IndexedDB fallback) in parallel so it survives closing the tab
  const vaultPromise = saveMediaFileToVault(id, file, file.name);

  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(ext)) {
    try {
      const [meta, embeddedAudio, vaulted] = await Promise.all([
        extractVideoMetaAndThumbnails(url),
        file.arrayBuffer().then((ab) => decodeAudioBufferAndWaveform(ab, id)).catch(() => null),
        vaultPromise,
      ]);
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
        waveform: embeddedAudio?.waveform,
        storageKind: vaulted?.storageKind,
        storageKey: vaulted?.storageKey ?? id,
        fileSize: file.size,
        mimeType: file.type || 'video/mp4',
        offline: false,
        createdAt: Date.now(),
      };
      mediaCache.get(item);
      return item;
    } catch {
      const vaulted = await vaultPromise;
      return {
        id,
        name: file.name,
        kind: 'video',
        subCategory: 'video',
        duration: 12,
        url,
        storageKind: vaulted?.storageKind,
        storageKey: vaulted?.storageKey ?? id,
        fileSize: file.size,
        mimeType: file.type || 'video/mp4',
        offline: false,
        createdAt: Date.now(),
      };
    }
  }

  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(ext)) {
    const [meta, vaulted] = await Promise.all([extractAudioMeta(file, id), vaultPromise]);
    return {
      id,
      name: file.name,
      kind: 'audio',
      subCategory: 'audio',
      duration: meta.duration,
      url,
      waveform: meta.waveform,
      storageKind: vaulted?.storageKind,
      storageKey: vaulted?.storageKey ?? id,
      fileSize: file.size,
      mimeType: file.type || 'audio/mpeg',
      offline: false,
      createdAt: Date.now(),
    };
  }

  const [dims, vaulted] = await Promise.all([extractImageMeta(url), vaultPromise]);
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
    storageKind: vaulted?.storageKind,
    storageKey: vaulted?.storageKey ?? id,
    fileSize: file.size,
    mimeType: file.type || 'image/png',
    offline: false,
    createdAt: Date.now(),
  };
  mediaCache.get(item);
  return item;
}

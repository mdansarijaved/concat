import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import type { MaskProps, MediaItem, Sequence } from '../types/editor';
import { mediaCache } from '../utils/mediaLoader';
import { clamp } from '../utils/timecode';

export type AiSegmenterStatus = 'idle' | 'loading' | 'ready' | 'error';

interface ClipAiMatteEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData | null;
  prevAlpha: Float32Array | null;
  lastFrameKey: string;
  lastRunWallMs: number;
  revision: number;
}

interface ClipPolyMatteEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  hash: string;
}

const WASM_BASE_PATH = '/ai/mediapipe/wasm';
const MODEL_ASSET_PATH = '/ai/mediapipe/selfie_segmenter_landscape.tflite';

/**
 * On-Device Browser AI Subject Segmentation (MediaPipe Selfie Segmenter) & Polygon Rotoscope Matte Engine.
 * - Runs 100% locally via self-hosted WASM/GPU TFLite (zero cloud cost, offline-ready).
 * - Uses IMAGE runningMode so forward/reverse playback, random timeline scrubbing, and export never hit timestamp errors.
 * - Caches per-clip soft confidence canvases for instant 60fps WebGPU matte sampling + temporal hair smoothing.
 */
class AiSegmentationEngine {
  private segmenter: ImageSegmenter | null = null;
  private status: AiSegmenterStatus = 'idle';
  private delegateLabel = 'WebGL GPU';
  private errorMessage: string | null = null;
  private initPromise: Promise<boolean> | null = null;
  private foregroundMaskIndex = 0;

  private inputCanvas: HTMLCanvasElement | null = null;
  private inputCtx: CanvasRenderingContext2D | null = null;

  private aiMatteCache = new Map<string, ClipAiMatteEntry>();
  private polyMatteCache = new Map<string, ClipPolyMatteEntry>();
  private pendingFrames = new Set<string>();
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  getStatus(): { status: AiSegmenterStatus; delegate: string; error: string | null } {
    return {
      status: this.status,
      delegate: this.delegateLabel,
      error: this.errorMessage,
    };
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.status === 'ready' && this.segmenter) return true;
    if (this.initPromise) return this.initPromise;
    if (typeof window === 'undefined') return false;

    this.status = 'loading';
    this.errorMessage = null;
    this.notify();

    this.initPromise = (async () => {
      try {
        const vision = await import('@mediapipe/tasks-vision');
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_BASE_PATH);

        const tryCreate = async (delegate: 'GPU' | 'CPU') => {
          return vision.ImageSegmenter.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: MODEL_ASSET_PATH,
              delegate,
            },
            runningMode: 'IMAGE',
            outputCategoryMask: false,
            outputConfidenceMasks: true,
          });
        };

        try {
          this.segmenter = await tryCreate('GPU');
          this.delegateLabel = 'On-Device GPU';
        } catch {
          this.segmenter = await tryCreate('CPU');
          this.delegateLabel = 'On-Device WASM';
        }

        // Inspect label table when present to guarantee person/foreground mask index
        try {
          const labels = this.segmenter.getLabels();
          if (Array.isArray(labels) && labels.length >= 2) {
            const personIdx = labels.findIndex((l) => /person|selfie|foreground|human/i.test(l));
            this.foregroundMaskIndex = personIdx >= 0 ? personIdx : 1;
          } else {
            this.foregroundMaskIndex = 0;
          }
        } catch {
          this.foregroundMaskIndex = 0;
        }

        this.status = 'ready';
        this.notify();
        return true;
      } catch (err) {
        this.status = 'error';
        this.errorMessage = err instanceof Error ? err.message : 'Failed to initialize AI segmenter';
        this.initPromise = null;
        this.notify();
        return false;
      }
    })();

    return this.initPromise;
  }

  private getOrCreateAiEntry(clipId: string): ClipAiMatteEntry | null {
    const existing = this.aiMatteCache.get(clipId);
    if (existing) return existing;
    if (typeof document === 'undefined') return null;

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 144;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    if (!ctx) return null;

    // Default solid foreground until first inference completes so frame never flashes invisible
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 256, 144);

    const entry: ClipAiMatteEntry = {
      canvas,
      ctx,
      imageData: null,
      prevAlpha: null,
      lastFrameKey: '',
      lastRunWallMs: 0,
      revision: 0,
    };
    this.aiMatteCache.set(clipId, entry);
    return entry;
  }

  private runInferenceIntoEntry(
    entry: ClipAiMatteEntry,
    source: HTMLVideoElement | HTMLImageElement | VideoFrame,
    frameKey: string,
    temporalSmooth: boolean
  ): boolean {
    if (!this.segmenter || typeof document === 'undefined') return false;

    let srcW = 0;
    let srcH = 0;
    if (source instanceof HTMLVideoElement) {
      srcW = source.videoWidth;
      srcH = source.videoHeight;
    } else if (source instanceof HTMLImageElement) {
      srcW = source.naturalWidth;
      srcH = source.naturalHeight;
    } else {
      srcW = source.displayWidth || source.codedWidth;
      srcH = source.displayHeight || source.codedHeight;
    }
    if (srcW < 2 || srcH < 2) return false;

    // Downscale cleanly into 256px-wide input matching selfie_segmenter_landscape native geometry
    const inW = 256;
    const inH = Math.max(64, Math.min(256, Math.round((srcH / srcW) * inW)));

    if (!this.inputCanvas) {
      this.inputCanvas = document.createElement('canvas');
      this.inputCtx = this.inputCanvas.getContext('2d', { alpha: false });
    }
    if (!this.inputCanvas || !this.inputCtx) return false;
    if (this.inputCanvas.width !== inW) this.inputCanvas.width = inW;
    if (this.inputCanvas.height !== inH) this.inputCanvas.height = inH;

    try {
      this.inputCtx.drawImage(source, 0, 0, inW, inH);
    } catch {
      return false;
    }

    let result: ReturnType<ImageSegmenter['segment']> | null = null;
    try {
      result = this.segmenter.segment(this.inputCanvas);
      const masks = result.confidenceMasks;
      if (!masks || masks.length === 0) return false;

      const idx =
        masks.length === 1
          ? 0
          : Math.min(masks.length - 1, Math.max(0, this.foregroundMaskIndex));
      const mask = masks[idx];
      const mw = mask.width;
      const mh = mask.height;
      const raw = mask.getAsFloat32Array();
      if (!raw || raw.length < mw * mh) return false;

      if (entry.canvas.width !== mw || entry.canvas.height !== mh || !entry.imageData) {
        entry.canvas.width = mw;
        entry.canvas.height = mh;
        entry.imageData = entry.ctx.createImageData(mw, mh);
        entry.prevAlpha = null;
      }

      const data = entry.imageData.data;
      const pixelCount = mw * mh;

      // Subtle temporal smoothing during continuous playback eliminates edge jitter on hair/shoulders
      const useSmooth =
        temporalSmooth && entry.prevAlpha && entry.prevAlpha.length === pixelCount;
      const prev = useSmooth ? entry.prevAlpha! : new Float32Array(pixelCount);

      for (let i = 0; i < pixelCount; i++) {
        const cur = clamp(raw[i], 0, 1);
        const val = useSmooth ? prev[i] * 0.28 + cur * 0.72 : cur;
        prev[i] = val;
        const byte = Math.round(val * 255);
        const o = i * 4;
        data[o] = byte;
        data[o + 1] = byte;
        data[o + 2] = byte;
        data[o + 3] = 255;
      }
      entry.prevAlpha = prev;
      entry.ctx.putImageData(entry.imageData, 0, 0);
      entry.lastFrameKey = frameKey;
      entry.lastRunWallMs = performance.now();
      entry.revision++;
      return true;
    } catch {
      return false;
    } finally {
      try {
        result?.close();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Returns the clip's latest AI matte canvas for WebGPU/Canvas2D sampling.
   * - If cached for this frameKey, returns immediately at 0ms cost.
   * - During live playback/scrub, schedules non-blocking segmentation and returns the freshest available matte.
   * - During export (`isExport`), assumes `ensureExportMasksReady` ran synchronously before render.
   */
  getAiMaskCanvas(
    clipId: string,
    source: HTMLVideoElement | HTMLImageElement | VideoFrame,
    sourceTime: number,
    options?: { isPlaying?: boolean; isExport?: boolean }
  ): { canvas: HTMLCanvasElement; hash: string; ready: boolean } | null {
    const entry = this.getOrCreateAiEntry(clipId);
    if (!entry) return null;

    // Quantize to ~30Hz in live mode, exact 60Hz frame bucket during export
    const quant = options?.isExport
      ? Math.round(sourceTime * 120)
      : Math.round(sourceTime * 30);
    const frameKey = `${clipId}_${quant}`;

    if (entry.lastFrameKey === frameKey && entry.revision > 0) {
      return {
        canvas: entry.canvas,
        hash: `${frameKey}_r${entry.revision}`,
        ready: true,
      };
    }

    if (this.status === 'idle') {
      void this.ensureInitialized();
      return { canvas: entry.canvas, hash: `init_${entry.revision}`, ready: false };
    }

    if (this.status !== 'ready') {
      return { canvas: entry.canvas, hash: `loading_${entry.revision}`, ready: false };
    }

    if (options?.isExport) {
      this.runInferenceIntoEntry(entry, source, frameKey, false);
      return {
        canvas: entry.canvas,
        hash: `${frameKey}_r${entry.revision}`,
        ready: entry.revision > 0,
      };
    }

    // Live interactive mode: run immediately if paused/scrubbing (and not throttled) or schedule micro-task
    const now = performance.now();
    const minIntervalMs = options?.isPlaying ? 32 : 0;
    if (!this.pendingFrames.has(clipId) && now - entry.lastRunWallMs >= minIntervalMs) {
      this.pendingFrames.add(clipId);
      const isPlaying = Boolean(options?.isPlaying);
      window.setTimeout(() => {
        this.pendingFrames.delete(clipId);
        const ok = this.runInferenceIntoEntry(entry, source, frameKey, isPlaying);
        if (ok) {
          this.notify();
        }
      }, 0);
    }

    return {
      canvas: entry.canvas,
      hash: `${entry.lastFrameKey || 'warm'}_r${entry.revision}`,
      ready: entry.revision > 0,
    };
  }

  /**
   * Deterministic pre-render hook for WebCodecs MP4 export:
   * initializes the local MediaPipe model (if needed) and synchronously computes the exact
   * foreground matte for every active video clip with `aiCutout.enabled` at `seqTime`.
   */
  async ensureExportMasksReady(
    sequence: Sequence,
    seqTime: number,
    mediaMap: Map<string, MediaItem>
  ): Promise<void> {
    const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
    const aiClips = sequence.clips.filter(
      (c) =>
        !c.disabled &&
        c.type === 'video' &&
        c.mediaId &&
        c.aiCutout?.enabled &&
        visibleTrackIds.has(c.trackId) &&
        seqTime >= c.startTime &&
        seqTime <= c.startTime + c.duration
    );
    if (aiClips.length === 0) return;

    const ok = await this.ensureInitialized();
    if (!ok) return;

    for (const clip of aiClips) {
      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;
      const loaded = mediaCache.get(media, true, clip.id);
      if (!loaded) continue;

      const speed = clip.audio?.speed ?? 1;
      const localTime = (seqTime - clip.startTime) * speed;
      const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

      const source =
        loaded.videoFrame
          ? loaded.videoFrame
          : loaded.videoEl && loaded.videoEl.readyState >= 2
          ? loaded.videoEl
          : loaded.imageEl && loaded.ready
          ? loaded.imageEl
          : loaded.fallbackImageEl && loaded.fallbackImageEl.complete
          ? loaded.fallbackImageEl
          : null;
      if (!source) continue;

      const entry = this.getOrCreateAiEntry(clip.id);
      if (!entry) continue;
      const quant = Math.round(sourceTime * 120);
      const frameKey = `${clip.id}_${quant}`;
      if (entry.lastFrameKey !== frameKey) {
        this.runInferenceIntoEntry(entry, source, frameKey, false);
      }
    }
  }

  /**
   * Rasterizes a custom Freehand / Polygon Pen Mask into a feathered soft matte canvas
   * (cached by vertex + feather hash so static polygon masks cost 0ms per frame!).
   */
  getPolygonMaskCanvas(
    clipId: string,
    mask: MaskProps,
    canvasAspect: number
  ): { canvas: HTMLCanvasElement; hash: string } | null {
    if (mask.mode !== 'polygon' || !mask.points || mask.points.length < 3) return null;
    if (typeof document === 'undefined') return null;

    const w = 512;
    const h = Math.max(128, Math.min(512, Math.round(w / Math.max(0.4, canvasAspect))));
    const featherPx = Math.round(clamp((mask.feather ?? 10) / 100, 0, 1) * 32);
    const ptsHash = mask.points.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(';');
    const hash = `${w}x${h}|f${featherPx}|${ptsHash}`;

    let entry = this.polyMatteCache.get(clipId);
    if (entry && entry.hash === hash) {
      return { canvas: entry.canvas, hash };
    }

    if (!entry) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      entry = { canvas, ctx, hash: '' };
      this.polyMatteCache.set(clipId, entry);
    }

    if (entry.canvas.width !== w) entry.canvas.width = w;
    if (entry.canvas.height !== h) entry.canvas.height = h;

    const ctx = entry.ctx;
    ctx.save();
    ctx.filter = 'none';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    if (featherPx > 0) {
      ctx.filter = `blur(${featherPx}px)`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    mask.points.forEach((pt, idx) => {
      const px = pt.x * w;
      const py = pt.y * h;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    entry.hash = hash;
    return { canvas: entry.canvas, hash };
  }

  clearClipCache(clipId: string) {
    this.aiMatteCache.delete(clipId);
    this.polyMatteCache.delete(clipId);
  }

  /** Invalidates cached AI frame keys after export so live preview immediately re-segments at the studio playhead. */
  invalidateAllAiMattes() {
    this.aiMatteCache.forEach((entry) => {
      entry.lastFrameKey = '';
      entry.prevAlpha = null;
      entry.lastRunWallMs = 0;
    });
    this.notify();
  }
}

export const aiSegmentationEngine = new AiSegmentationEngine();

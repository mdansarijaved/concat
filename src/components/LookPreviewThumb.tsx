'use client';

import React, { useEffect, useRef, useState } from 'react';
import { EffectPresetId } from '../types/editor';
import { createEffectFromPreset } from '../data/initialProject';
import { aggregateEffectsAtTime, applyGradeToPixelBuffer } from '../engine/gradeUtils';
import { playbackClock } from '../engine/playbackClock';

const THUMB_W = 144;
const THUMB_H = 90;

// Caches persist across tab switches for instant zero-recompute browsing across 100+ presets
const gradedThumbCache = new Map<string, string>();
const basePixelsCache = new Map<string, Promise<Uint8ClampedArray>>();

let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;
let sharedImgData: ImageData | null = null;

function getSharedRenderer() {
  if (!sharedCanvas) {
    sharedCanvas = document.createElement('canvas');
    sharedCanvas.width = THUMB_W;
    sharedCanvas.height = THUMB_H;
    sharedCtx = sharedCanvas.getContext('2d', { willReadFrequently: true });
    if (sharedCtx) {
      sharedImgData = sharedCtx.createImageData(THUMB_W, THUMB_H);
    }
  }
  return { canvas: sharedCanvas, ctx: sharedCtx, imgData: sharedImgData };
}

function loadBasePixels(url: string): Promise<Uint8ClampedArray> {
  const existing = basePixelsCache.get(url);
  if (existing) return existing;

  const p = new Promise<Uint8ClampedArray>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = THUMB_W;
      c.height = THUMB_H;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('No 2d context'));
        return;
      }
      const srcW = img.naturalWidth || THUMB_W;
      const srcH = img.naturalHeight || THUMB_H;
      const scale = Math.max(THUMB_W / srcW, THUMB_H / srcH);
      const dw = srcW * scale;
      const dh = srcH * scale;
      ctx.drawImage(img, (THUMB_W - dw) / 2, (THUMB_H - dh) / 2, dw, dh);
      resolve(ctx.getImageData(0, 0, THUMB_W, THUMB_H).data);
    };
    img.onerror = reject;
    img.src = url;
  });

  basePixelsCache.set(url, p);
  return p;
}

// Frame-sliced micro-queue so 50+ thumbnails never drop a single animation frame
type RenderJob = () => void;
const renderQueue: RenderJob[] = [];
let queueScheduled = false;

function flushRenderQueue() {
  queueScheduled = false;
  const start = performance.now();
  // Yield aggressively during active 60fps video playback so 4K playback never drops a frame
  const maxJobs = playbackClock.isPlaying ? 1 : 4;
  const budgetMs = playbackClock.isPlaying ? 2.5 : 7;
  let count = 0;
  while (renderQueue.length > 0 && count < maxJobs && performance.now() - start < budgetMs) {
    const job = renderQueue.shift();
    if (job) job();
    count++;
  }
  if (renderQueue.length > 0) {
    queueScheduled = true;
    requestAnimationFrame(flushRenderQueue);
  }
}

function enqueueRender(job: RenderJob) {
  renderQueue.push(job);
  if (!queueScheduled) {
    queueScheduled = true;
    requestAnimationFrame(flushRenderQueue);
  }
}

function renderGradedThumbnailDataUrl(
  basePixels: Uint8ClampedArray,
  presetId: EffectPresetId
): string | null {
  const { canvas, ctx, imgData } = getSharedRenderer();
  if (!canvas || !ctx || !imgData) return null;

  imgData.data.set(basePixels);
  const fx = createEffectFromPreset(presetId);
  const grade = aggregateEffectsAtTime(
    [
      {
        id: 'preview',
        trackId: 't',
        type: 'effect',
        name: fx.label,
        startTime: 0,
        duration: 10,
        trimStart: 0,
        sourceDuration: 10,
        effect: fx,
      },
    ],
    1
  );

  applyGradeToPixelBuffer(imgData.data, grade, THUMB_W, THUMB_H);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.82);
}

interface LookPreviewThumbProps {
  presetId: EffectPresetId;
  sourceUrl: string;
  alt: string;
}

export function LookPreviewThumb({ presetId, sourceUrl, alt }: LookPreviewThumbProps) {
  const key = `${sourceUrl}|${presetId}`;
  const imgRef = useRef<HTMLImageElement>(null);
  const [dataUrl, setDataUrl] = useState<string>(() => gradedThumbCache.get(key) || sourceUrl);
  const [inView, setInView] = useState<boolean>(() => gradedThumbCache.has(key));

  // Viewport-lazy trigger so offscreen thumbnails wait until scrolled near view
  useEffect(() => {
    if (gradedThumbCache.has(key)) {
      setDataUrl(gradedThumbCache.get(key)!);
      setInView(true);
      return;
    }

    const el = imgRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: '160px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [key]);

  useEffect(() => {
    if (!inView) return;
    const cached = gradedThumbCache.get(key);
    if (cached) {
      setDataUrl(cached);
      return;
    }

    let cancelled = false;
    loadBasePixels(sourceUrl)
      .then((basePixels) => {
        if (cancelled) return;
        enqueueRender(() => {
          if (cancelled) return;
          const already = gradedThumbCache.get(key);
          if (already) {
            setDataUrl(already);
            return;
          }
          const rendered = renderGradedThumbnailDataUrl(basePixels, presetId);
          if (rendered) {
            gradedThumbCache.set(key, rendered);
            setDataUrl(rendered);
          }
        });
      })
      .catch(() => {
        if (!cancelled) setDataUrl(sourceUrl);
      });

    return () => {
      cancelled = true;
    };
  }, [inView, key, presetId, sourceUrl]);

  return (
    <img
      ref={imgRef}
      src={dataUrl}
      alt={alt}
      className="media-thumb-img"
      draggable={false}
    />
  );
}

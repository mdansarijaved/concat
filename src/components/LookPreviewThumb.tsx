'use client';

import React, { useEffect, useState } from 'react';
import { EffectPresetId } from '../types/editor';
import { createEffectFromPreset } from '../data/initialProject';
import { aggregateEffectsAtTime, applyGradeToPixelBuffer } from '../engine/gradeUtils';

// Global cache keyed by `${sourceUrl}|${presetId}` so graded thumbnails render ONCE and reuse instantaneously
const gradedThumbCache = new Map<string, string>();
const baseImageCache = new Map<string, Promise<HTMLImageElement>>();

function loadBaseImage(url: string): Promise<HTMLImageElement> {
  const existing = baseImageCache.get(url);
  if (existing) return existing;
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
  baseImageCache.set(url, p);
  return p;
}

function renderGradedThumbnailDataUrl(
  img: HTMLImageElement,
  presetId: EffectPresetId
): string {
  const w = 160;
  const h = 100;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return img.src;

  // Cover-fit crop
  const srcW = img.naturalWidth || w;
  const srcH = img.naturalHeight || h;
  const scale = Math.max(w / srcW, h / srcH);
  const dw = srcW * scale;
  const dh = srcH * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);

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

  const imgData = ctx.getImageData(0, 0, w, h);
  applyGradeToPixelBuffer(imgData.data, grade);

  // Subtle VHS scanlines / chromatic tint directly into preview thumbnail
  if (grade.vhs > 0.05) {
    const d = imgData.data;
    for (let y = 0; y < h; y++) {
      const scan = y % 3 === 0 ? 0.8 : 1;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const shiftIdx = (y * w + Math.min(w - 1, x + 2)) * 4;
        d[idx] = Math.min(255, Math.round(d[shiftIdx] * scan));
        d[idx + 1] = Math.round(d[idx + 1] * scan);
        d[idx + 2] = Math.round(d[idx + 2] * scan);
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Soft Glow highlight pass
  if (grade.glow > 0.05) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.25 * grade.glow;
    ctx.filter = 'blur(4px) brightness(120%)';
    ctx.drawImage(canvas, 0, 0);
    ctx.restore();
  }

  // Vignette pass
  if (grade.vignette > 0.05) {
    const grad = ctx.createRadialGradient(w / 2, h / 2, w * 0.22, w / 2, h / 2, w * 0.72);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.82, grade.vignette * 0.85).toFixed(2)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  return canvas.toDataURL('image/jpeg', 0.84);
}

interface LookPreviewThumbProps {
  presetId: EffectPresetId;
  sourceUrl: string;
  alt: string;
}

export function LookPreviewThumb({ presetId, sourceUrl, alt }: LookPreviewThumbProps) {
  const key = `${sourceUrl}|${presetId}`;
  const [dataUrl, setDataUrl] = useState<string>(() => gradedThumbCache.get(key) || sourceUrl);

  useEffect(() => {
    const cached = gradedThumbCache.get(key);
    if (cached) {
      setDataUrl(cached);
      return;
    }

    let cancelled = false;
    loadBaseImage(sourceUrl)
      .then((img) => {
        if (cancelled) return;
        const rendered = renderGradedThumbnailDataUrl(img, presetId);
        gradedThumbCache.set(key, rendered);
        setDataUrl(rendered);
      })
      .catch(() => {
        if (!cancelled) setDataUrl(sourceUrl);
      });

    return () => {
      cancelled = true;
    };
  }, [key, presetId, sourceUrl]);

  return (
    <img
      src={dataUrl}
      alt={alt}
      className="media-thumb-img"
      draggable={false}
    />
  );
}

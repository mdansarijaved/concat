import type { ClipAspectRatio, TransformProps } from '../types/editor';
import { clamp } from '../utils/timecode';

export interface ClipAspectRatioOption {
  id: ClipAspectRatio;
  label: string;
  shortLabel: string;
  ratio: number | null;
}

export const CLIP_ASPECT_RATIO_OPTIONS: ClipAspectRatioOption[] = [
  { id: 'original', label: 'Original', shortLabel: 'Orig', ratio: null },
  { id: '16:9', label: '16:9', shortLabel: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', shortLabel: '9:16', ratio: 9 / 16 },
  { id: '1:1', label: '1:1', shortLabel: '1:1', ratio: 1 },
  { id: '4:5', label: '4:5', shortLabel: '4:5', ratio: 4 / 5 },
  { id: '4:3', label: '4:3', shortLabel: '4:3', ratio: 4 / 3 },
  { id: '21:9', label: '21:9', shortLabel: '21:9', ratio: 21 / 9 },
];

export function getClipAspectRatioNumeric(aspectRatio?: ClipAspectRatio): number | null {
  if (!aspectRatio || aspectRatio === 'original') return null;
  const found = CLIP_ASPECT_RATIO_OPTIONS.find((opt) => opt.id === aspectRatio);
  return found?.ratio ?? null;
}

export interface ClipFramingResult {
  /** Normalized quad scale relative to full canvas width/height before user transform.scale */
  fitScaleX: number;
  fitScaleY: number;
  /** Effective normalized UV crop bounds (0..0.495) combining per-clip aspect framing + manual GPU crop */
  cropL: number;
  cropT: number;
  cropR: number;
  cropB: number;
  /** Visible framed box width/height as a fraction of canvas (for Transform Gizmo & Canvas 2D) */
  gizmoWidthRatio: number;
  gizmoHeightRatio: number;
}

/**
 * Single source of truth for per-clip aspect ratio framing + fitMode + manual crop.
 * Guarantees 1:1 square-pixel parity across WebGPU WGSL, WebGL2 GLSL, Canvas 2D, and the
 * PreviewPanel Transform Gizmo without altering the timeline sequence canvas.
 */
export function computeClipFraming(
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  tr: Pick<TransformProps, 'aspectRatio' | 'fitMode' | 'crop'>
): ClipFramingResult {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const safeCanvasW = Math.max(1, canvasW);
  const safeCanvasH = Math.max(1, canvasH);

  const srcAspect = safeSrcW / safeSrcH;
  const canvasAspect = safeCanvasW / safeCanvasH;

  const manualCrop = tr.crop || { top: 0, right: 0, bottom: 0, left: 0, radius: 0 };
  const uL = clamp((manualCrop.left ?? 0) / 100, 0, 0.45);
  const uT = clamp((manualCrop.top ?? 0) / 100, 0, 0.45);
  const uR = clamp((manualCrop.right ?? 0) / 100, 0, 0.45);
  const uB = clamp((manualCrop.bottom ?? 0) / 100, 0, 0.45);

  const targetAspect = getClipAspectRatioNumeric(tr.aspectRatio);

  // Per-clip custom aspect ratio mode (e.g. 9:16 clip inside a 16:9 timeline, or 16:9 clip inside 9:16)
  if (targetAspect !== null) {
    let keepW = 1;
    let keepH = 1;
    let autoL = 0;
    let autoR = 0;
    let autoT = 0;
    let autoB = 0;

    if (srcAspect > targetAspect + 0.0005) {
      keepW = targetAspect / srcAspect;
      autoL = (1 - keepW) / 2;
      autoR = autoL;
    } else if (srcAspect < targetAspect - 0.0005) {
      keepH = srcAspect / targetAspect;
      autoT = (1 - keepH) / 2;
      autoB = autoT;
    }

    // Fit the framed targetAspect rectangle inside the sequence canvas so e.g. 9:16 shows
    // as a crisp vertical frame inside a 16:9 sequence (and 16:9 fills a 16:9 sequence).
    const frameScaleX = targetAspect > canvasAspect ? 1 : targetAspect / canvasAspect;
    const frameScaleY = targetAspect > canvasAspect ? canvasAspect / targetAspect : 1;

    const fitScaleX = frameScaleX / Math.max(0.01, keepW);
    const fitScaleY = frameScaleY / Math.max(0.01, keepH);

    const cropL = clamp(autoL + keepW * uL, 0, 0.495);
    const cropR = clamp(autoR + keepW * uR, 0, 0.495);
    const cropT = clamp(autoT + keepH * uT, 0, 0.495);
    const cropB = clamp(autoB + keepH * uB, 0, 0.495);

    const visW = Math.max(0.02, fitScaleX * Math.max(0.01, 1 - cropL - cropR));
    const visH = Math.max(0.02, fitScaleY * Math.max(0.01, 1 - cropT - cropB));

    return {
      fitScaleX,
      fitScaleY,
      cropL,
      cropT,
      cropR,
      cropB,
      gizmoWidthRatio: visW,
      gizmoHeightRatio: visH,
    };
  }

  // Default 'original' behavior: respect clip Fit Mode (Cover / Contain)
  const isContain = tr.fitMode === 'contain';
  const fitScaleX = isContain
    ? srcAspect > canvasAspect
      ? 1
      : srcAspect / canvasAspect
    : srcAspect > canvasAspect
    ? srcAspect / canvasAspect
    : 1;
  const fitScaleY = isContain
    ? srcAspect > canvasAspect
      ? canvasAspect / srcAspect
      : 1
    : srcAspect > canvasAspect
    ? 1
    : canvasAspect / srcAspect;

  const gizmoWidthRatio = isContain
    ? Math.max(0.05, fitScaleX * Math.max(0.05, 1 - uL - uR))
    : Math.max(0.05, Math.min(1, fitScaleX) * Math.max(0.05, 1 - uL - uR));
  const gizmoHeightRatio = isContain
    ? Math.max(0.05, fitScaleY * Math.max(0.05, 1 - uT - uB))
    : Math.max(0.05, Math.min(1, fitScaleY) * Math.max(0.05, 1 - uT - uB));

  return {
    fitScaleX,
    fitScaleY,
    cropL: uL,
    cropT: uT,
    cropR: uR,
    cropB: uB,
    gizmoWidthRatio,
    gizmoHeightRatio,
  };
}

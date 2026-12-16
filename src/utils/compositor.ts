import {
  EffectProps,
  MediaItem,
  Sequence,
  TextStyle,
  TimelineClip,
  TransformProps,
} from '../types/editor';
import { DEFAULT_TEXT_STYLE } from '../data/initialProject';
import { computeClipFraming } from '../engine/clipFraming';
import { mediaCache } from './mediaLoader';
import { clamp } from './timecode';

export function resolveCanvasFontFamily(fontName: string): string {
  if (fontName === 'Playfair Display') return `"${fontName}", Georgia, serif`;
  if (fontName === 'JetBrains Mono') return `"${fontName}", ui-monospace, monospace`;
  return `"${fontName}", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
}

export interface TextBoxMetrics {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotation: number;
  scale: number;
  padX: number;
  padY: number;
  lines: string[];
  fontSizePx: number;
  lineHeightPx: number;
}

export function measureTextClipBox(
  ctx: CanvasRenderingContext2D,
  clip: TimelineClip,
  canvasWidth: number,
  canvasHeight: number
): TextBoxMetrics {
  const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...clip.textStyle };
  const transform: TransformProps = clip.transform || {
    x: 0,
    y: 0.37,
    scale: 69,
    rotation: 0,
    opacity: 100,
  };

  // Base font size relative to canvas height so it scales identically at any preview or export resolution
  const baseFontSizePx = (style.fontSize / 100) * canvasHeight;
  const scaleFactor = clamp(transform.scale, 10, 400) / 100;
  const resolvedFont = resolveCanvasFontFamily(style.fontFamily);
  const fontStyle = style.italic ? 'italic' : 'normal';

  ctx.save();
  ctx.font = `${fontStyle} ${style.fontWeight} ${baseFontSizePx}px ${resolvedFont}`;

  const rawText = (clip.text ?? clip.name ?? '').trim() || 'Text';
  const lines = rawText.split('\n');
  let maxTextWidth = 0;

  for (const line of lines) {
    const m = ctx.measureText(line);
    const extraSpacing = style.letterSpacing ? Math.max(0, line.length - 1) * (style.letterSpacing * (canvasHeight / 720)) : 0;
    maxTextWidth = Math.max(maxTextWidth, m.width + extraSpacing);
  }
  ctx.restore();

  const lineHeightPx = baseFontSizePx * (style.lineHeight || 1.25);
  const totalTextHeight = lines.length * lineHeightPx;
  const padX = baseFontSizePx * 0.42;
  const padY = baseFontSizePx * 0.24;

  const boxWidth = (maxTextWidth + padX * 2) * scaleFactor;
  const boxHeight = (totalTextHeight + padY * 2) * scaleFactor;

  const centerX = canvasWidth * (0.5 + transform.x);
  const centerY = canvasHeight * (0.5 + transform.y);

  return {
    centerX,
    centerY,
    width: Math.max(32, boxWidth),
    height: Math.max(20, boxHeight),
    rotation: transform.rotation || 0,
    scale: transform.scale ?? 100,
    padX,
    padY,
    lines,
    fontSizePx: baseFontSizePx,
    lineHeightPx,
  };
}

function aggregateActiveEffects(effects: EffectProps[]): {
  cssFilter: string;
  vignette: number;
  grain: number;
  vhs: number;
  glow: number;
  temperature: number;
} {
  let brightness = 0;
  let contrast = 0;
  let saturation = 0;
  let exposure = 0;
  let temperature = 0;
  let blur = 0;
  let vignette = 0;
  let grain = 0;
  let vhs = 0;
  let glow = 0;

  for (const fx of effects) {
    const k = clamp(fx.intensity, 0, 100) / 100;
    brightness += fx.brightness * k;
    contrast += fx.contrast * k;
    saturation += fx.saturation * k;
    exposure += fx.exposure * k;
    temperature += fx.temperature * k;
    blur += fx.blur * k;
    vignette = Math.max(vignette, fx.vignette * k);
    grain = Math.max(grain, fx.grain * k);
    if (fx.preset === 'vhs') vhs = Math.max(vhs, k);
    if (fx.preset === 'glow') glow = Math.max(glow, k);
  }

  const bVal = clamp(100 + brightness + exposure * 0.65, 20, 220);
  const cVal = clamp(100 + contrast, 20, 240);
  const sVal = clamp(100 + saturation, 0, 280);
  const parts = [`brightness(${bVal.toFixed(1)}%)`, `contrast(${cVal.toFixed(1)}%)`, `saturate(${sVal.toFixed(1)}%)`];
  if (blur > 0.05) {
    parts.push(`blur(${blur.toFixed(2)}px)`);
  }

  return {
    cssFilter: parts.join(' '),
    vignette,
    grain,
    vhs,
    glow,
    temperature,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sequence: Sequence,
  currentTime: number,
  mediaMap: Map<string, MediaItem>,
  options?: { isPlaying?: boolean; safeGuides?: boolean; splitCompare?: boolean; splitPosition?: number; exactSeek?: boolean; skipVideoSync?: boolean; isExport?: boolean }
) {
  if (options?.splitCompare) {
    const splitX = Math.round(width * clamp(options.splitPosition ?? 0.5, 0.02, 0.98));
    // Left half: ungraded original video + text
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitX, height);
    ctx.clip();
    renderCompositeFrame(
      ctx,
      width,
      height,
      { ...sequence, clips: sequence.clips.filter((c) => c.type !== 'effect') },
      currentTime,
      mediaMap,
      { isPlaying: options.isPlaying, safeGuides: options.safeGuides, splitCompare: false }
    );
    ctx.restore();

    // Right half: graded scene + text
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitX, 0, width - splitX, height);
    ctx.clip();
    renderCompositeFrame(ctx, width, height, sequence, currentTime, mediaMap, {
      isPlaying: options.isPlaying,
      safeGuides: options.safeGuides,
      splitCompare: false,
    });
    ctx.restore();

    // Divider line
    ctx.save();
    ctx.fillStyle = '#f2f2f2';
    ctx.fillRect(splitX - 1, 0, 2, height);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // Studio matte background
  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(0, 0, width, height);

  const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
  const trackOrder = new Map<string, number>();
  sequence.tracks.forEach((t, idx) => trackOrder.set(t.id, idx));

  const activeClips = sequence.clips.filter(
    (c) =>
      !c.disabled &&
      visibleTrackIds.has(c.trackId) &&
      currentTime >= c.startTime &&
      currentTime <= c.startTime + c.duration
  );

  // 1. Gather active effect clips
  const activeEffectClips = activeClips
    .filter((c) => c.type === 'effect' && c.effect)
    .map((c) => c.effect!);
  const fx = aggregateActiveEffects(activeEffectClips);

  // 2. Render video / image layers (bottom tracks drawn first so higher tracks paint on top)
  const activeVisualClips = activeClips
    .filter((c) => c.type === 'video' && c.mediaId)
    .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

  for (const clip of activeVisualClips) {
    const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
    if (!media) continue;
    const loaded = mediaCache.get(media, Boolean(options?.isExport), clip.id);
    if (!loaded) continue;

    const speed = clip.audio?.speed ?? 1;
    const localTime = (currentTime - clip.startTime) * speed;
    const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

    // Sync real HTMLVideoElement or zero-copy WebCodecs VideoFrame cleanly with instant poster fallback
    let sourceEl: HTMLImageElement | HTMLVideoElement | VideoFrame | undefined;
    let srcW = 1920;
    let srcH = 1080;

    if (loaded.kind === 'video' && loaded.videoFrame) {
      sourceEl = loaded.videoFrame;
      srcW = loaded.videoFrame.displayWidth || loaded.videoFrame.codedWidth || 1920;
      srcH = loaded.videoFrame.displayHeight || loaded.videoFrame.codedHeight || 1080;
    } else if (loaded.kind === 'video' && loaded.videoEl) {
      const v = loaded.videoEl;
      if (!options?.skipVideoSync) {
        mediaCache.syncVideoElement(v, sourceTime, Boolean(options?.isPlaying), speed, Boolean(options?.exactSeek));
      }
      if (v.readyState >= 2) {
        sourceEl = v;
        srcW = v.videoWidth || 1920;
        srcH = v.videoHeight || 1080;
      } else if (loaded.fallbackImageEl && loaded.fallbackImageEl.complete) {
        sourceEl = loaded.fallbackImageEl;
        srcW = loaded.fallbackImageEl.naturalWidth || 1920;
        srcH = loaded.fallbackImageEl.naturalHeight || 1080;
      }
    } else if (loaded.imageEl && loaded.ready) {
      sourceEl = loaded.imageEl;
      srcW = loaded.imageEl.naturalWidth || 1920;
      srcH = loaded.imageEl.naturalHeight || 1080;
    }

    if (!sourceEl) continue;

    const transform: TransformProps = clip.transform || {
      x: 0,
      y: 0,
      scale: 100,
      rotation: 0,
      opacity: 100,
    };

    // Transition calculations
    let transAlpha = 1;
    let transOffsetX = 0;
    let transScaleMul = 1;
    let transBlur = 0;
    let wipeFraction = 1;
    let dipDarkness = 0;

    if (clip.transitionIn && clip.transitionIn.type !== 'none' && localTime < clip.transitionIn.duration) {
      const p = clamp(localTime / Math.max(0.05, clip.transitionIn.duration), 0, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      switch (clip.transitionIn.type) {
        case 'cross-dissolve':
          transAlpha *= ease;
          break;
        case 'dip-black':
          dipDarkness = Math.max(dipDarkness, 1 - ease);
          break;
        case 'slide-left':
          transOffsetX += (1 - ease) * width * 0.65;
          break;
        case 'zoom-in':
          transScaleMul *= 0.85 + 0.15 * ease;
          transAlpha *= ease;
          break;
        case 'wipe-right':
          wipeFraction = ease;
          break;
        case 'blur-fade':
          transBlur += (1 - ease) * 14;
          transAlpha *= ease;
          break;
      }
    }

    const timeLeft = clip.duration - (currentTime - clip.startTime);
    if (clip.transitionOut && clip.transitionOut.type !== 'none' && timeLeft < clip.transitionOut.duration) {
      const p = clamp(timeLeft / Math.max(0.05, clip.transitionOut.duration), 0, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      switch (clip.transitionOut.type) {
        case 'cross-dissolve':
          transAlpha *= ease;
          break;
        case 'dip-black':
          dipDarkness = Math.max(dipDarkness, 1 - ease);
          break;
        case 'slide-left':
          transOffsetX -= (1 - ease) * width * 0.65;
          break;
        case 'zoom-in':
          transScaleMul *= 1 + (1 - ease) * 0.14;
          transAlpha *= ease;
          break;
        case 'wipe-right':
          wipeFraction = Math.min(wipeFraction, ease);
          break;
        case 'blur-fade':
          transBlur += (1 - ease) * 14;
          transAlpha *= ease;
          break;
      }
    }

    // Subtle procedural natural motion for built-in demo still videos
    let motionScale = 1;
    let motionShiftX = 0;
    let motionShiftY = 0;
    if (media.isDemoStillVideo) {
      const t = sourceTime;
      switch (media.demoMotion) {
        case 'talking': {
          // Extremely natural subtle handheld/breathing micro-motion, centered at t=10.1
          motionScale = 1.02 + Math.sin(t * 0.55) * 0.012;
          motionShiftX = Math.sin(t * 0.42) * width * 0.004;
          motionShiftY = Math.cos(t * 0.68) * height * 0.003;
          break;
        }
        case 'pan-right': {
          motionScale = 1.09;
          motionShiftX = ((t / Math.max(1, media.duration)) - 0.5) * width * -0.07;
          break;
        }
        case 'zoom-in': {
          motionScale = 1.0 + Math.min(0.14, t * 0.009);
          break;
        }
        case 'drift': {
          motionScale = 1.07;
          motionShiftX = Math.sin(t * 0.35) * width * 0.025;
          motionShiftY = Math.cos(t * 0.25) * height * 0.014;
          break;
        }
        case 'shimmer': {
          motionScale = 1.03 + Math.sin(t * 0.4) * 0.018;
          motionShiftY = Math.sin(t * 0.5) * height * 0.008;
          break;
        }
      }
    }

    // Per-clip aspect ratio framing + Cover/Contain + manual GPU crop parity
    const framing = computeClipFraming(srcW, srcH, width, height, transform);
    const keepW = Math.max(0.01, 1 - framing.cropL - framing.cropR);
    const keepH = Math.max(0.01, 1 - framing.cropT - framing.cropB);
    const sx = srcW * framing.cropL;
    const sy = srcH * framing.cropT;
    const sw = srcW * keepW;
    const sh = srcH * keepH;
    const quadW = width * framing.fitScaleX;
    const quadH = height * framing.fitScaleY;
    const drawW = quadW * keepW;
    const drawH = quadH * keepH;
    const cropShiftX = quadW * ((framing.cropL - framing.cropR) / 2);
    const cropShiftY = quadH * ((framing.cropT - framing.cropB) / 2);

    ctx.save();
    if (wipeFraction < 0.999) {
      ctx.beginPath();
      ctx.rect(0, 0, width * wipeFraction, height);
      ctx.clip();
    }

    ctx.globalAlpha = clamp((transform.opacity ?? 100) / 100, 0, 1) * transAlpha;
    const combinedFilter = transBlur > 0.1 ? `${fx.cssFilter} blur(${transBlur.toFixed(1)}px)` : fx.cssFilter;
    ctx.filter = combinedFilter;

    const cx = width * (0.5 + transform.x) + transOffsetX + motionShiftX;
    const cy = height * (0.5 + transform.y) + motionShiftY;
    const totalScale = (transform.scale / 100) * transScaleMul * motionScale;

    ctx.translate(cx, cy);
    if (transform.rotation) {
      ctx.rotate((transform.rotation * Math.PI) / 180);
    }
    ctx.scale(
      (transform.flipH ? -1 : 1) * totalScale,
      (transform.flipV ? -1 : 1) * totalScale
    );

    const cornerPct = clamp((transform.crop?.radius ?? 0) / 100, 0, 0.5);
    if (cornerPct > 0.002) {
      drawRoundedRect(
        ctx,
        cropShiftX - drawW / 2,
        cropShiftY - drawH / 2,
        drawW,
        drawH,
        cornerPct * Math.min(drawW, drawH)
      );
      ctx.clip();
    }

    ctx.drawImage(sourceEl, sx, sy, sw, sh, cropShiftX - drawW / 2, cropShiftY - drawH / 2, drawW, drawH);

    // Optional glow soft-light pass
    if (fx.glow > 0.05) {
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = 0.24 * fx.glow;
      ctx.filter = `blur(${(10 * (height / 720)).toFixed(1)}px) brightness(120%)`;
      ctx.drawImage(sourceEl, sx, sy, sw, sh, cropShiftX - drawW / 2, cropShiftY - drawH / 2, drawW, drawH);
    }

    ctx.restore();

    if (dipDarkness > 0.01) {
      ctx.save();
      ctx.fillStyle = `rgba(0,0,0,${clamp(dipDarkness, 0, 1).toFixed(3)})`;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }

  // 3. Post-process color temperature, VHS scanlines, grain, vignette
  if (Math.abs(fx.temperature) > 1) {
    ctx.save();
    ctx.globalCompositeOperation = fx.temperature > 0 ? 'soft-light' : 'color';
    const alpha = Math.min(0.28, Math.abs(fx.temperature) / 160);
    ctx.fillStyle =
      fx.temperature > 0
        ? `rgba(255, 165, 70, ${alpha.toFixed(3)})`
        : `rgba(56, 178, 248, ${alpha.toFixed(3)})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  if (fx.vhs > 0.05) {
    ctx.save();
    ctx.fillStyle = `rgba(0, 0, 0, ${(0.18 * fx.vhs).toFixed(3)})`;
    const step = Math.max(3, Math.round(height / 140));
    for (let y = 0; y < height; y += step * 2) {
      ctx.fillRect(0, y, width, step * 0.65);
    }
    // Subtle rolling tracking bar
    const barY = ((currentTime * 110) % (height + 40)) - 20;
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.07 * fx.vhs).toFixed(3)})`;
    ctx.fillRect(0, barY, width, Math.max(4, height * 0.018));
    ctx.restore();
  }

  if (fx.grain > 4) {
    ctx.save();
    const count = Math.round((fx.grain / 100) * 650);
    const seed = Math.floor(currentTime * 30);
    let r = (seed * 1664525 + 1013904223) >>> 0;
    ctx.fillStyle = `rgba(255,255,255,${(0.09 * (fx.grain / 100)).toFixed(3)})`;
    for (let i = 0; i < count; i++) {
      r = (r * 1664525 + 1013904223) >>> 0;
      const gx = (r % 10000) / 10000 * width;
      r = (r * 1664525 + 1013904223) >>> 0;
      const gy = (r % 10000) / 10000 * height;
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }
    ctx.restore();
  }

  if (fx.vignette > 2) {
    ctx.save();
    const grad = ctx.createRadialGradient(
      width / 2,
      height / 2,
      width * 0.22,
      width / 2,
      height / 2,
      width * 0.72
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(0,0,0,${clamp((fx.vignette / 100) * 0.78, 0, 0.85).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 4. Render Text / Caption layers
  const activeTextClips = activeClips
    .filter((c) => c.type === 'text')
    .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

  for (const clip of activeTextClips) {
    const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...clip.textStyle };
    const metrics = measureTextClipBox(ctx, clip, width, height);
    const scaleFactor = clamp(metrics.scale, 10, 400) / 100;
    const unscaledW = metrics.width / scaleFactor;
    const unscaledH = metrics.height / scaleFactor;

    ctx.save();
    ctx.translate(metrics.centerX, metrics.centerY);
    if (metrics.rotation) {
      ctx.rotate((metrics.rotation * Math.PI) / 180);
    }
    ctx.scale(scaleFactor, scaleFactor);

    const textAlpha = clamp((style.opacity ?? 100) / 100, 0, 1);

    // Background pill/box behind caption
    if (style.background) {
      ctx.save();
      const bgAlpha = textAlpha * clamp((style.backgroundOpacity ?? 88) / 100, 0, 1);
      ctx.globalAlpha = bgAlpha;
      ctx.fillStyle = style.backgroundColor || '#000000';
      drawRoundedRect(
        ctx,
        -unscaledW / 2,
        -unscaledH / 2,
        unscaledW,
        unscaledH,
        Math.max(4, metrics.fontSizePx * 0.14)
      );
      ctx.fill();
      ctx.restore();
    }

    // Typography drawing
    ctx.globalAlpha = textAlpha;
    const resolvedFont = resolveCanvasFontFamily(style.fontFamily);
    const fontStyle = style.italic ? 'italic' : 'normal';
    ctx.font = `${fontStyle} ${style.fontWeight} ${metrics.fontSizePx}px ${resolvedFont}`;
    ctx.fillStyle = style.color || '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = style.align || 'center';

    if (style.dropShadow) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(4, metrics.fontSizePx * 0.22);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(1, metrics.fontSizePx * 0.06);
    }

    const totalTextH = metrics.lines.length * metrics.lineHeightPx;
    const startY = -totalTextH / 2 + metrics.lineHeightPx / 2;
    const alignX =
      style.align === 'left'
        ? -unscaledW / 2 + metrics.padX
        : style.align === 'right'
        ? unscaledW / 2 - metrics.padX
        : 0;

    metrics.lines.forEach((line, idx) => {
      const y = startY + idx * metrics.lineHeightPx;
      ctx.fillText(line, alignX, y);
    });

    ctx.restore();
  }

  // Optional Safe Area Guides
  if (options?.safeGuides) {
    ctx.save();
    ctx.strokeStyle = 'rgba(226, 32, 28, 0.56)';
    ctx.lineWidth = Math.max(1, width / 960);
    ctx.setLineDash([6, 6]);
    ctx.strokeRect(width * 0.05, height * 0.05, width * 0.9, height * 0.9);
    ctx.strokeStyle = 'rgba(228, 255, 242, 0.24)';
    ctx.strokeRect(width * 0.1, height * 0.1, width * 0.8, height * 0.8);
    // Center crosshair
    ctx.beginPath();
    ctx.moveTo(width / 2 - 14, height / 2);
    ctx.lineTo(width / 2 + 14, height / 2);
    ctx.moveTo(width / 2, height / 2 - 14);
    ctx.lineTo(width / 2, height / 2 + 14);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

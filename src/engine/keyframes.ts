import {
  AnimatableProp,
  EasingType,
  Keyframe,
  TimelineClip,
  TransformProps,
} from '../types/editor';
import { clamp, uid } from '../utils/timecode';

export function applyEasing(t: number, easing: EasingType): number {
  const x = clamp(t, 0, 1);
  switch (easing) {
    case 'linear':
      return x;
    case 'ease-in':
      return x * x * x;
    case 'ease-out':
      return 1 - Math.pow(1 - x, 3);
    case 'ease-in-out':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'spring': {
      const c4 = (2 * Math.PI) / 3;
      if (x === 0 || x === 1) return x;
      return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * c4) + 1;
    }
    default:
      return x;
  }
}

export function evaluateTrackKeyframes(
  keyframes: Keyframe[] | undefined,
  localTime: number,
  fallbackValue: number
): number {
  if (!keyframes || keyframes.length === 0) return fallbackValue;
  if (keyframes.length === 1) return keyframes[0].value;

  // Assume sorted by time, but handle gracefully
  if (localTime <= keyframes[0].time) return keyframes[0].value;
  const last = keyframes[keyframes.length - 1];
  if (localTime >= last.time) return last.value;

  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = Math.max(0.0001, b.time - a.time);
      const t = (localTime - a.time) / span;
      const eased = applyEasing(t, b.easing || 'ease-in-out');
      return a.value + (b.value - a.value) * eased;
    }
  }

  return fallbackValue;
}

export function evaluateClipTransform(
  clip: TimelineClip,
  globalTime: number
): TransformProps {
  const base: TransformProps = clip.transform || {
    x: 0,
    y: clip.type === 'text' ? 0.37 : 0,
    scale: clip.type === 'text' ? 69 : 100,
    rotation: 0,
    opacity: 100,
  };
  const kf = clip.keyframes;
  if (!kf) return base;

  const localTime = Math.max(0, globalTime - clip.startTime);
  return {
    ...base,
    x: evaluateTrackKeyframes(kf.x, localTime, base.x),
    y: evaluateTrackKeyframes(kf.y, localTime, base.y),
    scale: evaluateTrackKeyframes(kf.scale, localTime, base.scale),
    rotation: evaluateTrackKeyframes(kf.rotation, localTime, base.rotation),
    opacity: evaluateTrackKeyframes(kf.opacity, localTime, base.opacity),
  };
}

export function evaluateClipEffectIntensity(
  clip: TimelineClip,
  globalTime: number
): number {
  const base = clip.effect?.intensity ?? 100;
  const kf = clip.keyframes?.effectIntensity;
  if (!kf || kf.length === 0) return base;
  const localTime = Math.max(0, globalTime - clip.startTime);
  return clamp(evaluateTrackKeyframes(kf, localTime, base), 0, 100);
}

export function evaluateClipVolume(
  clip: TimelineClip,
  globalTime: number
): number {
  const base = clip.audio?.volume ?? 100;
  const kf = clip.keyframes?.volume;
  if (!kf || kf.length === 0) return base;
  const localTime = Math.max(0, globalTime - clip.startTime);
  return clamp(evaluateTrackKeyframes(kf, localTime, base), 0, 200);
}

const KF_EPSILON = 0.04;

export function hasKeyframeNear(
  clip: TimelineClip,
  prop: AnimatableProp,
  localTime: number
): boolean {
  const list = clip.keyframes?.[prop];
  if (!list) return false;
  return list.some((k) => Math.abs(k.time - localTime) <= KF_EPSILON);
}

export function upsertOrRemoveKeyframe(
  clip: TimelineClip,
  prop: AnimatableProp,
  localTime: number,
  value: number,
  mode: 'toggle' | 'upsert' = 'toggle',
  easing: EasingType = 'ease-in-out'
): TimelineClip {
  const safeTime = Number(clamp(localTime, 0, Math.max(0.1, clip.duration)).toFixed(3));
  const existing = [...(clip.keyframes?.[prop] || [])];
  const idx = existing.findIndex((k) => Math.abs(k.time - safeTime) <= KF_EPSILON);

  if (idx >= 0) {
    if (mode === 'toggle') {
      existing.splice(idx, 1);
    } else {
      existing[idx] = { ...existing[idx], time: safeTime, value, easing: existing[idx].easing || easing };
    }
  } else {
    existing.push({ id: uid('kf'), time: safeTime, value, easing });
    existing.sort((a, b) => a.time - b.time);
  }

  const nextKeyframes = { ...(clip.keyframes || {}) };
  if (existing.length === 0) {
    delete nextKeyframes[prop];
  } else {
    nextKeyframes[prop] = existing;
  }

  return {
    ...clip,
    keyframes: Object.keys(nextKeyframes).length > 0 ? nextKeyframes : undefined,
  };
}

export function getAllClipKeyframeTimes(clip: TimelineClip): number[] {
  if (!clip.keyframes) return [];
  const raw: number[] = [];
  for (const list of Object.values(clip.keyframes)) {
    if (!list) continue;
    for (const kf of list) {
      if (!raw.some((t) => Math.abs(t - kf.time) <= 0.03)) {
        raw.push(kf.time);
      }
    }
  }
  return raw.sort((a, b) => a - b);
}

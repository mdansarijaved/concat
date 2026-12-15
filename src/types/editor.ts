import type { ToneCurves } from '../engine/toneCurve';
import type { HslMixerState } from '../engine/hslSecondary';

export type MediaKind = 'video' | 'audio' | 'image';
export type MediaSubCategory = 'all' | 'video' | 'audio' | 'images' | 'speech' | 'processed';
export type LeftTabId = 'media' | 'text' | 'transitions' | 'effects' | 'filters' | 'templates';

export type TrackType = 'text' | 'effect' | 'video' | 'audio';

export type TransitionType =
  | 'none'
  | 'cross-dissolve'
  | 'dip-black'
  | 'slide-left'
  | 'zoom-in'
  | 'wipe-right'
  | 'blur-fade';

export type SpecialFxMode =
  | 'none'
  | 'thermal'
  | 'nightvision'
  | 'mirror'
  | 'kaleidoscope'
  | 'neon-edge'
  | 'infrared'
  | 'radial-zoom'
  | 'tilt-shift'
  | 'crt'
  | 'xray'
  | 'solarize'
  | 'anamorphic';

export type EffectPresetId = string;

export type EasingType = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'spring';

export type AnimatableProp =
  | 'x'
  | 'y'
  | 'scale'
  | 'rotation'
  | 'opacity'
  | 'effectIntensity'
  | 'volume';

export interface Keyframe {
  id: string;
  time: number; // seconds relative to clip.startTime
  value: number;
  easing: EasingType;
}

export type ClipKeyframes = Partial<Record<AnimatableProp, Keyframe[]>>;

export type RenderBackend = 'webgpu' | 'webgl2' | 'canvas2d';

export interface EngineStats {
  backend: RenderBackend;
  adapterName: string;
  fps: number;
  frameTimeMs: number;
  gpuWidth: number;
  gpuHeight: number;
  droppedFrames: number;
}

export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  subCategory: Exclude<MediaSubCategory, 'all'>;
  duration: number;
  url: string;
  thumbnailUrl?: string;
  filmstripFrames?: string[];
  width?: number;
  height?: number;
  waveform?: number[];
  isDemoStillVideo?: boolean;
  demoMotion?: 'talking' | 'pan-right' | 'zoom-in' | 'drift' | 'shimmer';
  storageKind?: 'builtin' | 'opfs' | 'idb';
  storageKey?: string;
  fileSize?: number;
  mimeType?: string;
  offline?: boolean;
  createdAt: number;
}

export interface TextStyle {
  fontFamily: string;
  fontWeight: number;
  fontSize: number; // percentage of canvas height, e.g. 6.6
  italic: boolean;
  color: string; // #ffffff
  opacity: number; // 0 - 100
  dropShadow: boolean;
  background: boolean;
  backgroundColor: string; // #000000
  backgroundOpacity: number; // 0 - 100
  align: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
}

export type BlendMode = 'normal' | 'screen' | 'multiply' | 'overlay' | 'add';

export interface CropProps {
  top: number; // 0..45 (%)
  right: number;
  bottom: number;
  left: number;
  radius: number; // 0..50 (%)
}

export interface ChromaKeyProps {
  enabled: boolean;
  color: string; // e.g. '#00d26a'
  similarity: number; // 0..100
  smoothness: number; // 0..100
  spill: number; // 0..100
}

export type MaskMode = 'none' | 'ellipse' | 'rectangle' | 'linear' | 'polygon';

export interface MaskPoint {
  x: number; // 0..1 normalized screen X
  y: number; // 0..1 normalized screen Y
}

export interface MaskProps {
  mode: MaskMode;
  cx: number; // 0..1 normalized screen X
  cy: number; // 0..1 normalized screen Y
  rx: number; // 0.05..0.95 normalized half-width
  ry: number; // 0.05..0.95 normalized half-height
  rotation: number; // -180..180 degrees
  feather: number; // 0..100 (%)
  invert: boolean;
  points?: MaskPoint[]; // used when mode === 'polygon'
}

export type AiCutoutMode = 'transparent' | 'blur' | 'color';

export interface AiCutoutProps {
  enabled: boolean;
  mode: AiCutoutMode;
  threshold: number; // 10..90 (default 50)
  feather: number; // 0..100 (default 22)
  blurStrength: number; // 0..100 (default 55)
  bgColor: string; // hex e.g. '#0a0a0a'
  invert: boolean;
}

export type ClipAspectRatio = 'original' | '16:9' | '9:16' | '1:1' | '4:5' | '4:3' | '21:9';

export interface TransformProps {
  x: number; // normalized offset from center (-0.5..0.5)
  y: number; // normalized offset from center (-0.5..0.5)
  scale: number; // percentage (10..300), e.g. 69
  rotation: number; // degrees (-180..180)
  opacity: number; // 0..100
  flipH?: boolean;
  flipV?: boolean;
  fitMode?: 'cover' | 'contain';
  aspectRatio?: ClipAspectRatio;
  blendMode?: BlendMode;
  crop?: CropProps;
}

export interface Lut3DProps {
  id: string; // builtin id (e.g. 'kodak-2383-d65') or custom hash id
  name: string;
  strength: number; // 0..100
  customCube?: string; // optional raw .cube content for persistence on custom LUTs
}

export interface EffectProps {
  preset: EffectPresetId;
  label: string;
  intensity: number; // 0..100
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  vibrance?: number; // -100..100
  exposure: number; // -100..100
  temperature: number; // -100..100
  tint?: number; // -100..100
  highlights?: number; // -100..100
  shadows?: number; // -100..100
  sharpen?: number; // 0..100
  chromatic?: number; // 0..100
  blur: number; // 0..20
  vignette: number; // 0..100
  grain: number; // 0..100
  vhs?: number; // 0..100
  glow?: number; // 0..100
  pixelate?: number; // 0..100
  posterize?: number; // 0..100
  glitch?: number; // 0..100
  fisheye?: number; // -100..100
  halftone?: number; // 0..100
  letterbox?: number; // 0..100
  specialMode?: SpecialFxMode;
  specialStrength?: number; // 0..100
  lift?: [number, number, number]; // -0.5..0.5 RGB
  gamma?: [number, number, number]; // -0.5..0.5 RGB
  gain?: [number, number, number]; // -0.5..0.5 RGB
  curves?: ToneCurves;
  lut3d?: Lut3DProps;
  hsl?: Partial<HslMixerState>;
  hslSoloBand?: number; // -1 or undefined = off, 0..7 = Highlight Qualifier Matte
}

export interface AudioEqProps {
  low: number; // -12..12 dB
  mid: number; // -12..12 dB
  high: number; // -12..12 dB
  compressor: boolean;
}

export interface AudioProps {
  volume: number; // 0..200
  fadeIn: number; // seconds
  fadeOut: number; // seconds
  muted: boolean;
  speed: number; // 0.25..4
  pan?: number; // -1 (Left) .. +1 (Right)
  noiseReduction?: boolean;
  eq?: AudioEqProps;
}

export interface ClipTransition {
  type: TransitionType;
  duration: number;
}

export interface TimelineClip {
  id: string;
  trackId: string;
  type: TrackType;
  name: string;
  mediaId?: string;
  startTime: number;
  duration: number;
  trimStart: number;
  sourceDuration: number;
  disabled?: boolean;
  text?: string;
  textStyle?: TextStyle;
  transform?: TransformProps;
  chromaKey?: ChromaKeyProps;
  mask?: MaskProps;
  aiCutout?: AiCutoutProps;
  effect?: EffectProps;
  audio?: AudioProps;
  transitionIn?: ClipTransition;
  transitionOut?: ClipTransition;
  keyframes?: ClipKeyframes;
}

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  locked: boolean;
  hidden: boolean;
  muted: boolean;
  solo?: boolean;
  gainDb?: number; // -36..+12 dB (0 = unity)
  pan?: number; // -1 (L) .. +1 (R)
}

export interface SequenceMarker {
  id: string;
  time: number;
  label: string;
  color: string;
}

export interface Sequence {
  id: string;
  name: string;
  fps: number;
  width: number;
  height: number;
  tracks: Track[];
  clips: TimelineClip[];
  inPoint?: number | null;
  outPoint?: number | null;
  markers?: SequenceMarker[];
}

export interface EditorState {
  projectName: string;
  sequences: Sequence[];
  activeSequenceId: string;
  mediaLibrary: MediaItem[];
  selectedClipIds: string[];
}

export interface DragPayload {
  source: 'media' | 'text-preset' | 'effect-preset' | 'filter-preset' | 'transition-preset';
  id: string;
}

import { EffectPresetId, EffectProps } from '../types/editor';

export type EffectSubGroup = 'optical' | 'retro' | 'glitch' | 'glow' | 'art' | 'matte';
export type FilterSubGroup = '35mm' | 'cinema' | 'portrait' | 'nature' | 'bw' | 'creative';
export type PresetSubGroup = EffectSubGroup | FilterSubGroup;

export interface EffectPresetDef extends Omit<EffectProps, 'intensity'> {
  defaultIntensity: number;
  badge: string;
  category: 'effect' | 'filter';
  subGroup: PresetSubGroup;
}

export const EFFECT_SUBGROUPS: { id: 'all' | EffectSubGroup; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'optical', label: 'Optical & Lens' },
  { id: 'retro', label: 'Retro & VHS' },
  { id: 'glitch', label: 'Glitch & Sci-Fi' },
  { id: 'glow', label: 'Glow & Dream' },
  { id: 'art', label: 'Stylized & Art' },
  { id: 'matte', label: 'Cinema Matte' },
];

export const FILTER_SUBGROUPS: { id: 'all' | FilterSubGroup; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: '35mm', label: '35mm Film' },
  { id: 'cinema', label: 'Cinema LUTs' },
  { id: 'portrait', label: 'Portrait' },
  { id: 'nature', label: 'Nature' },
  { id: 'bw', label: 'B&W & Moody' },
  { id: 'creative', label: 'Neon & Creative' },
];

type PartialPreset = Partial<Omit<EffectPresetDef, 'preset' | 'label' | 'category' | 'subGroup'>>;

function makePreset(
  preset: string,
  label: string,
  category: 'effect' | 'filter',
  subGroup: PresetSubGroup,
  p: PartialPreset
): EffectPresetDef {
  return {
    preset,
    label,
    category,
    subGroup,
    defaultIntensity: p.defaultIntensity ?? 80,
    badge: p.badge ?? (subGroup === '35mm' ? '35mm' : category === 'effect' ? 'FX' : 'LUT'),
    brightness: p.brightness ?? 0,
    contrast: p.contrast ?? 0,
    saturation: p.saturation ?? 0,
    vibrance: p.vibrance ?? 0,
    exposure: p.exposure ?? 0,
    temperature: p.temperature ?? 0,
    tint: p.tint ?? 0,
    highlights: p.highlights ?? 0,
    shadows: p.shadows ?? 0,
    sharpen: p.sharpen ?? 0,
    chromatic: p.chromatic ?? 0,
    blur: p.blur ?? 0,
    vignette: p.vignette ?? 0,
    grain: p.grain ?? 0,
    vhs: p.vhs ?? 0,
    glow: p.glow ?? 0,
    pixelate: p.pixelate ?? 0,
    posterize: p.posterize ?? 0,
    glitch: p.glitch ?? 0,
    fisheye: p.fisheye ?? 0,
    halftone: p.halftone ?? 0,
    letterbox: p.letterbox ?? 0,
    specialMode: p.specialMode ?? 'none',
    specialStrength: p.specialStrength ?? (p.specialMode && p.specialMode !== 'none' ? 100 : 0),
    lift: p.lift ?? [0, 0, 0],
    gamma: p.gamma ?? [0, 0, 0],
    gain: p.gain ?? [0, 0, 0],
    curves: p.curves,
  };
}

const PRESET_LIST: EffectPresetDef[] = [
  // =========================================================================
  // 50 STUDIO EFFECTS
  // =========================================================================

  // --- Optical & Lens (10) ---
  makePreset('vivid', 'Vivid', 'effect', 'optical', {
    defaultIntensity: 68, brightness: 3, contrast: 15, saturation: 22, vibrance: 36,
    exposure: 5, temperature: 5, tint: 2, highlights: 6, shadows: 8, sharpen: 18, vignette: 10,
    lift: [0, 0, 0.01], gamma: [0.01, 0, 0], gain: [0.02, 0.01, 0],
  }),
  makePreset('cinematic', 'Cinematic', 'effect', 'optical', {
    defaultIntensity: 82, brightness: -3, contrast: 22, saturation: -8, vibrance: 16,
    temperature: -8, tint: -4, highlights: -14, shadows: 10, sharpen: 12, chromatic: 4,
    vignette: 34, grain: 16, lift: [-0.03, 0.01, 0.05], gamma: [0.01, 0, -0.01], gain: [0.06, 0.02, -0.03],
  }),
  makePreset('soft-focus', 'Soft Focus', 'effect', 'optical', {
    defaultIntensity: 78, brightness: 4, contrast: -6, highlights: 12, shadows: 10,
    blur: 1.8, glow: 38, vignette: 16,
  }),
  makePreset('tilt-shift', 'Tilt-Shift Mini', 'effect', 'optical', {
    defaultIntensity: 90, contrast: 18, saturation: 26, vibrance: 24, sharpen: 22,
    vignette: 18, specialMode: 'tilt-shift', specialStrength: 100,
  }),
  makePreset('fisheye-action', 'Fisheye Action', 'effect', 'optical', {
    defaultIntensity: 92, contrast: 12, saturation: 12, sharpen: 16, chromatic: 16,
    fisheye: 74, vignette: 36,
  }),
  makePreset('wide-barrel', 'Wide 14mm Lens', 'effect', 'optical', {
    defaultIntensity: 85, contrast: 8, sharpen: 14, chromatic: 10, fisheye: 42, vignette: 24,
  }),
  makePreset('pincushion-warp', 'Tele Pincushion', 'effect', 'optical', {
    defaultIntensity: 88, contrast: 10, chromatic: 8, fisheye: -55, vignette: 16,
  }),
  makePreset('anamorphic-flare', 'Anamorphic Flare', 'effect', 'optical', {
    defaultIntensity: 88, contrast: 18, saturation: -6, temperature: -6, highlights: 10,
    chromatic: 14, vignette: 28, letterbox: 75, specialMode: 'anamorphic', specialStrength: 95,
    lift: [-0.03, 0.01, 0.05], gain: [0.02, 0.04, 0.07],
  }),
  makePreset('radial-zoom', 'Radial Zoom Blur', 'effect', 'optical', {
    defaultIntensity: 86, contrast: 14, saturation: 10, chromatic: 18, vignette: 24,
    specialMode: 'radial-zoom', specialStrength: 95,
  }),
  makePreset('micro-sharpen', 'Micro Detail 4K', 'effect', 'optical', {
    defaultIntensity: 80, contrast: 14, vibrance: 12, highlights: 6, shadows: 6, sharpen: 75,
  }),

  // --- Retro & VHS (9) ---
  makePreset('vhs', 'VHS Retro', 'effect', 'retro', {
    defaultIntensity: 78, brightness: 2, contrast: 14, saturation: -14, exposure: 4,
    temperature: 12, tint: 8, highlights: -8, shadows: 14, chromatic: 32, blur: 0.4,
    vignette: 32, grain: 44, vhs: 95, lift: [0.02, 0, 0.04], gain: [0.03, -0.01, 0.02],
  }),
  makePreset('camcorder-98', 'Hi8 Camcorder 98', 'effect', 'retro', {
    defaultIntensity: 84, brightness: 4, contrast: 18, saturation: -8, temperature: 16,
    tint: -6, shadows: 16, chromatic: 22, blur: 0.5, vignette: 28, grain: 52, vhs: 68,
    lift: [0.01, 0.03, 0.04], gain: [0.04, 0.02, -0.02],
  }),
  makePreset('super-8mm', 'Super 8mm Reel', 'effect', 'retro', {
    defaultIntensity: 86, brightness: -2, contrast: 20, saturation: -18, temperature: 24,
    tint: 6, highlights: -14, shadows: 22, blur: 0.6, vignette: 58, grain: 72,
    lift: [0.04, 0.02, -0.01], gain: [0.06, 0.03, -0.04],
  }),
  makePreset('bolex-16mm', '16mm Bolex', 'effect', 'retro', {
    defaultIntensity: 84, contrast: 16, saturation: -10, vibrance: 14, temperature: 10,
    highlights: -16, shadows: 14, sharpen: 8, chromatic: 8, vignette: 40, grain: 58,
    lift: [0.01, 0.02, 0.03], gain: [0.04, 0.02, -0.02],
  }),
  makePreset('crt-monitor', 'CRT Television', 'effect', 'retro', {
    defaultIntensity: 90, contrast: 22, saturation: 8, chromatic: 28, vignette: 42,
    grain: 26, vhs: 45, specialMode: 'crt', specialStrength: 100,
  }),
  makePreset('betamax-tape', 'Betamax Tape', 'effect', 'retro', {
    defaultIntensity: 82, brightness: 3, contrast: 12, saturation: -24, temperature: -12,
    tint: 14, shadows: 20, chromatic: 38, blur: 0.7, vignette: 36, grain: 60, vhs: 85,
    lift: [0.03, 0.01, 0.06],
  }),
  makePreset('cctv-security', 'CCTV Security', 'effect', 'retro', {
    defaultIntensity: 92, brightness: -4, contrast: 32, saturation: -84, temperature: -16,
    tint: -14, sharpen: 32, vignette: 52, grain: 66, vhs: 70, fisheye: 32,
    lift: [-0.02, 0.03, 0.02],
  }),
  makePreset('expired-polaroid', 'Expired Polaroid', 'effect', 'retro', {
    defaultIntensity: 84, brightness: 6, contrast: -10, saturation: -20, temperature: 14,
    tint: 18, highlights: -18, shadows: 28, blur: 0.5, glow: 24, vignette: 44, grain: 38,
    lift: [0.06, 0.04, 0.07], gain: [0.05, 0.02, -0.03],
  }),
  makePreset('daguerreotype', 'Daguerreotype 1850', 'effect', 'retro', {
    defaultIntensity: 90, brightness: -2, contrast: 28, saturation: -96, temperature: 32,
    tint: 10, highlights: -10, shadows: 18, vignette: 72, grain: 78,
    lift: [0.04, 0.02, 0], gain: [0.06, 0.04, -0.02],
  }),

  // --- Glitch & Sci-Fi (9) ---
  makePreset('cyber-glitch', 'Cyber Glitch', 'effect', 'glitch', {
    defaultIntensity: 88, contrast: 20, saturation: 18, temperature: -12, tint: 18,
    chromatic: 46, glitch: 72, vhs: 32, grain: 22,
  }),
  makePreset('signal-tear', 'Broadcast Tear', 'effect', 'glitch', {
    defaultIntensity: 92, contrast: 26, saturation: -14, chromatic: 62, glitch: 95, vhs: 60, grain: 36,
  }),
  makePreset('rgb-chromatic', 'RGB Prism Shift', 'effect', 'glitch', {
    defaultIntensity: 88, contrast: 14, saturation: 16, sharpen: 18, chromatic: 85, vignette: 16,
  }),
  makePreset('holo-prism', 'Holo Prism', 'effect', 'glitch', {
    defaultIntensity: 84, brightness: 4, contrast: 16, saturation: 28, tint: 24,
    chromatic: 68, glow: 52, vignette: 20, lift: [0.02, -0.02, 0.08], gain: [0.06, 0.02, 0.09],
  }),
  makePreset('night-vision', 'Night Vision NVG', 'effect', 'glitch', {
    defaultIntensity: 94, contrast: 26, sharpen: 24, vignette: 64, grain: 58,
    specialMode: 'nightvision', specialStrength: 100,
  }),
  makePreset('flir-thermal', 'FLIR Thermal', 'effect', 'glitch', {
    defaultIntensity: 96, contrast: 18, sharpen: 16, vignette: 24,
    specialMode: 'thermal', specialStrength: 100,
  }),
  makePreset('infrared-aero', 'Infrared Aero', 'effect', 'glitch', {
    defaultIntensity: 92, contrast: 22, saturation: 18, highlights: 10, vignette: 22, grain: 18,
    specialMode: 'infrared', specialStrength: 100,
  }),
  makePreset('xray-negative', 'X-Ray Negative', 'effect', 'glitch', {
    defaultIntensity: 95, contrast: 24, sharpen: 20, vignette: 32,
    specialMode: 'xray', specialStrength: 100,
  }),
  makePreset('solarize-acid', 'Solarize Acid', 'effect', 'glitch', {
    defaultIntensity: 88, contrast: 16, saturation: 32, chromatic: 22,
    specialMode: 'solarize', specialStrength: 92,
  }),

  // --- Glow & Dream (8) ---
  makePreset('glow', 'Soft Glow', 'effect', 'glow', {
    defaultIntensity: 70, brightness: 8, contrast: -5, saturation: 10, vibrance: 18,
    exposure: 10, temperature: 8, tint: 4, highlights: 16, shadows: 10, blur: 0.6,
    vignette: 14, glow: 92, lift: [0.02, 0.01, 0.02], gain: [0.04, 0.03, 0.02],
  }),
  makePreset('pro-mist-quarter', 'Pro-Mist 1/4', 'effect', 'glow', {
    defaultIntensity: 78, brightness: 4, contrast: -4, saturation: 4, vibrance: 10,
    highlights: 14, shadows: 14, blur: 0.35, glow: 68, vignette: 16, grain: 10,
    lift: [0.01, 0.01, 0.02],
  }),
  makePreset('orton-dream', 'Orton Dream', 'effect', 'glow', {
    defaultIntensity: 82, brightness: 6, contrast: 12, saturation: 16, vibrance: 22,
    highlights: 22, shadows: 8, blur: 1.4, glow: 98, vignette: 24,
  }),
  makePreset('halation-bloom', '35mm Halation', 'effect', 'glow', {
    defaultIntensity: 84, contrast: 14, saturation: 6, temperature: 12, tint: 6,
    highlights: 16, shadows: 8, chromatic: 12, glow: 82, vignette: 24, grain: 22,
    gain: [0.08, 0.01, -0.02],
  }),
  makePreset('angel-haze', 'Angel Haze', 'effect', 'glow', {
    defaultIntensity: 76, brightness: 14, contrast: -14, saturation: -12, exposure: 14,
    temperature: 10, highlights: 26, shadows: 24, blur: 0.9, glow: 95,
    lift: [0.05, 0.04, 0.05],
  }),
  makePreset('moonlit-aura', 'Moonlit Aura', 'effect', 'glow', {
    defaultIntensity: 82, brightness: -8, contrast: 14, saturation: -18, exposure: -10,
    temperature: -34, tint: 6, highlights: 16, glow: 78, vignette: 42,
    lift: [-0.04, 0.01, 0.08], gain: [-0.02, 0.03, 0.09],
  }),
  makePreset('neon-halation', 'Neon Halation', 'effect', 'glow', {
    defaultIntensity: 86, contrast: 22, saturation: 28, temperature: -16, tint: 24,
    highlights: 20, chromatic: 24, glow: 95, vignette: 32,
    lift: [-0.02, 0, 0.07], gain: [0.08, -0.01, 0.09],
  }),
  makePreset('sun-flare-warm', 'Golden Flare', 'effect', 'glow', {
    defaultIntensity: 82, brightness: 8, contrast: 6, saturation: 16, exposure: 12,
    temperature: 46, tint: 6, highlights: 24, shadows: 14, glow: 88, vignette: 18,
    gain: [0.1, 0.05, -0.04],
  }),

  // --- Stylized & Art (8) ---
  makePreset('comic-halftone', 'Comic Halftone', 'effect', 'art', {
    defaultIntensity: 90, contrast: 32, saturation: 26, sharpen: 30, posterize: 52, halftone: 92,
  }),
  makePreset('pop-art-poster', 'Pop Art Poster', 'effect', 'art', {
    defaultIntensity: 92, contrast: 36, saturation: 48, vibrance: 32, sharpen: 24, posterize: 82,
  }),
  makePreset('mosaic-8bit', '8-Bit Mosaic', 'effect', 'art', {
    defaultIntensity: 88, contrast: 18, saturation: 20, pixelate: 72, posterize: 62,
  }),
  makePreset('pixel-censor', 'Pixelate Block', 'effect', 'art', {
    defaultIntensity: 94, pixelate: 90,
  }),
  makePreset('neon-edge-trace', 'Neon Edge Outline', 'effect', 'art', {
    defaultIntensity: 94, contrast: 18, glow: 55, specialMode: 'neon-edge', specialStrength: 100,
  }),
  makePreset('mirror-split', 'Mirror Split', 'effect', 'art', {
    defaultIntensity: 100, contrast: 8, saturation: 6, specialMode: 'mirror', specialStrength: 100,
  }),
  makePreset('kaleidoscope-4x', 'Kaleidoscope 4x', 'effect', 'art', {
    defaultIntensity: 100, contrast: 14, saturation: 18, chromatic: 12,
    specialMode: 'kaleidoscope', specialStrength: 100,
  }),
  makePreset('woodcut-ink', 'Woodcut Ink', 'effect', 'art', {
    defaultIntensity: 92, contrast: 54, saturation: -100, sharpen: 40, posterize: 78, halftone: 74,
  }),

  // --- Cinema Matte & Texture (6) ---
  makePreset('vignette', 'Studio Vignette', 'effect', 'matte', {
    defaultIntensity: 80, brightness: -4, contrast: 14, saturation: -4,
    highlights: -6, shadows: -10, sharpen: 10, vignette: 68, grain: 10, lift: [-0.02, -0.02, -0.01],
  }),
  makePreset('scope-239', 'Scope 2.39:1', 'effect', 'matte', {
    defaultIntensity: 100, contrast: 14, saturation: -6, vibrance: 10,
    highlights: -10, shadows: 8, sharpen: 10, vignette: 24, grain: 14, letterbox: 100,
    lift: [-0.02, 0.01, 0.03], gain: [0.03, 0.02, -0.01],
  }),
  makePreset('noir-vignette', 'Spotlight Noir', 'effect', 'matte', {
    defaultIntensity: 88, brightness: -8, contrast: 32, saturation: -45,
    highlights: 8, shadows: -22, vignette: 88, grain: 26,
  }),
  makePreset('clarity-punch', 'Clarity Punch', 'effect', 'matte', {
    defaultIntensity: 82, contrast: 28, saturation: 8, vibrance: 24,
    highlights: -8, shadows: 14, sharpen: 58, vignette: 14,
  }),
  makePreset('grain-35mm-heavy', '35mm Heavy Grain', 'effect', 'matte', {
    defaultIntensity: 88, contrast: 12, saturation: -8, highlights: -10, shadows: 10,
    vignette: 22, grain: 94,
  }),
  makePreset('dream-blur-soft', 'Gaussian Frosted', 'effect', 'matte', {
    defaultIntensity: 82, brightness: 6, contrast: -8, blur: 5.5, glow: 34, vignette: 18,
  }),

  // =========================================================================
  // 50 STUDIO FILTERS & 35mm FILM LUTs
  // =========================================================================

  // --- 35mm Film Stocks (12) ---
  makePreset('kodak-2383', 'Kodak 2383 Film', 'filter', '35mm', {
    defaultIntensity: 85, brightness: -2, contrast: 20, saturation: 6, vibrance: 18,
    exposure: 2, temperature: 8, tint: -4, highlights: -10, shadows: 12, sharpen: 10,
    chromatic: 3, vignette: 26, grain: 22, lift: [-0.03, 0.01, 0.04], gamma: [0.02, 0, -0.02], gain: [0.05, 0.02, -0.04],
    curves: {
      master: [{ x: 0, y: 0.03 }, { x: 0.28, y: 0.22 }, { x: 0.72, y: 0.78 }, { x: 1, y: 0.96 }],
      red: [{ x: 0, y: 0 }, { x: 0.55, y: 0.58 }, { x: 1, y: 1 }],
      green: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      blue: [{ x: 0, y: 0.04 }, { x: 0.5, y: 0.48 }, { x: 1, y: 0.94 }],
    },
  }),
  makePreset('kodak-portra-400', 'Kodak Portra 400', 'filter', '35mm', {
    defaultIntensity: 82, brightness: 4, contrast: 6, saturation: -6, vibrance: 18,
    exposure: 6, temperature: 14, tint: 4, highlights: -14, shadows: 18, vignette: 14, grain: 18,
    lift: [0.02, 0.01, 0.01], gamma: [0.02, 0.01, -0.01], gain: [0.04, 0.02, -0.02],
  }),
  makePreset('kodak-portra-800', 'Kodak Portra 800', 'filter', '35mm', {
    defaultIntensity: 84, brightness: 2, contrast: 12, saturation: 8, vibrance: 22,
    exposure: 4, temperature: 20, tint: 2, highlights: -10, shadows: 14, vignette: 20, grain: 30,
    lift: [0.01, 0.02, 0.03], gamma: [0.03, 0.01, -0.02], gain: [0.06, 0.03, -0.04],
  }),
  makePreset('kodak-gold-200', 'Kodak Gold 200', 'filter', '35mm', {
    defaultIntensity: 84, brightness: 4, contrast: 14, saturation: 14, vibrance: 20,
    exposure: 5, temperature: 32, tint: -2, highlights: -8, shadows: 10, vignette: 18, grain: 24,
    lift: [0.02, 0.01, -0.02], gamma: [0.03, 0.02, -0.03], gain: [0.07, 0.04, -0.05],
  }),
  makePreset('kodak-ektar-100', 'Kodak Ektar 100', 'filter', '35mm', {
    defaultIntensity: 84, contrast: 24, saturation: 28, vibrance: 30, temperature: 12,
    tint: 6, highlights: 4, shadows: -6, sharpen: 16, vignette: 20, grain: 12,
    lift: [-0.02, 0, 0.02], gain: [0.06, 0.01, -0.02],
  }),
  makePreset('vision3-500t', 'Vision3 500T', 'filter', '35mm', {
    defaultIntensity: 86, brightness: -2, contrast: 18, saturation: -4, vibrance: 14,
    temperature: -20, tint: -4, highlights: -12, shadows: 14, chromatic: 6, vignette: 28, grain: 32,
    lift: [-0.03, 0.02, 0.07], gamma: [-0.01, 0.01, 0.02], gain: [0.05, 0.02, -0.02],
  }),
  makePreset('fuji-eterna', 'Fuji Eterna', 'filter', '35mm', {
    defaultIntensity: 80, brightness: 2, contrast: 6, saturation: -12, vibrance: 14,
    exposure: 4, temperature: -6, tint: -6, highlights: -18, shadows: 18, sharpen: 8,
    vignette: 18, grain: 16, lift: [-0.01, 0.02, 0.03], gamma: [0, 0.01, 0], gain: [0.02, 0.02, 0],
    curves: {
      master: [{ x: 0, y: 0.05 }, { x: 0.5, y: 0.52 }, { x: 1, y: 0.93 }],
      red: [{ x: 0, y: 0 }, { x: 1, y: 0.98 }],
      green: [{ x: 0, y: 0.02 }, { x: 1, y: 1 }],
      blue: [{ x: 0, y: 0.02 }, { x: 1, y: 0.97 }],
    },
  }),
  makePreset('fuji-velvia-50', 'Fuji Velvia 50', 'filter', '35mm', {
    defaultIntensity: 82, contrast: 26, saturation: 36, vibrance: 34, temperature: -4,
    tint: 10, highlights: 8, shadows: -10, sharpen: 18, vignette: 22, grain: 10,
    lift: [-0.02, 0.01, 0.03], gain: [0.05, 0.02, 0.03],
  }),
  makePreset('fuji-pro-400h', 'Fuji Pro 400H', 'filter', '35mm', {
    defaultIntensity: 80, brightness: 6, contrast: -4, saturation: -10, vibrance: 16,
    exposure: 8, temperature: -10, tint: -10, highlights: -12, shadows: 22, vignette: 12, grain: 18,
    lift: [0, 0.03, 0.04], gain: [0.02, 0.04, 0.02],
  }),
  makePreset('fuji-superia-400', 'Fuji Superia 400', 'filter', '35mm', {
    defaultIntensity: 82, contrast: 14, saturation: 6, vibrance: 14, temperature: -6,
    tint: -12, highlights: -8, shadows: 14, vignette: 20, grain: 28,
    lift: [-0.01, 0.04, 0.02], gain: [0.04, 0.02, -0.02],
  }),
  makePreset('cinestill-800t', 'CineStill 800T', 'filter', '35mm', {
    defaultIntensity: 86, brightness: -2, contrast: 20, saturation: 10, temperature: -24,
    tint: 8, highlights: 12, shadows: 12, chromatic: 10, glow: 52, vignette: 30, grain: 30,
    lift: [-0.04, 0.02, 0.09], gamma: [0.01, -0.01, 0.03], gain: [0.09, 0.01, -0.02],
  }),
  makePreset('agfa-vista-200', 'Agfa Vista 200', 'filter', '35mm', {
    defaultIntensity: 82, brightness: 2, contrast: 16, saturation: 14, vibrance: 18,
    temperature: 14, tint: 10, highlights: -6, shadows: 12, vignette: 22, grain: 26,
    lift: [0.02, 0.01, 0.02], gain: [0.06, 0.01, -0.01],
  }),

  // --- Cinema LUTs (10) ---
  makePreset('teal-orange', 'Teal & Orange', 'filter', 'cinema', {
    defaultIntensity: 85, brightness: -2, contrast: 24, saturation: 12, vibrance: 26,
    exposure: 2, temperature: 14, tint: -4, highlights: 8, shadows: -6, sharpen: 16,
    vignette: 28, grain: 10, lift: [-0.08, 0.03, 0.09], gamma: [0.02, 0, -0.03], gain: [0.1, 0.03, -0.08],
  }),
  makePreset('bleach-bypass', 'Bleach Bypass', 'filter', 'cinema', {
    defaultIntensity: 88, brightness: -4, contrast: 42, saturation: -58, vibrance: -12,
    exposure: 4, temperature: -10, tint: 2, highlights: 16, shadows: -20, sharpen: 30,
    chromatic: 4, vignette: 38, grain: 28, lift: [-0.03, -0.02, 0], gain: [0.05, 0.05, 0.06],
  }),
  makePreset('blockbuster-cold', 'Blockbuster Steel', 'filter', 'cinema', {
    defaultIntensity: 84, brightness: -4, contrast: 26, saturation: -20, temperature: -30,
    tint: -6, highlights: 6, shadows: -12, sharpen: 20, vignette: 32, grain: 12,
    lift: [-0.06, 0.02, 0.08], gain: [-0.01, 0.03, 0.07],
  }),
  makePreset('dune-desert-gold', 'Dune Desert Gold', 'filter', 'cinema', {
    defaultIntensity: 86, brightness: -2, contrast: 22, saturation: -14, temperature: 44,
    tint: -4, highlights: -12, shadows: 8, vignette: 34, grain: 20,
    lift: [0.02, 0, -0.05], gamma: [0.04, 0.02, -0.05], gain: [0.09, 0.05, -0.08],
  }),
  makePreset('blade-2049', 'Blade 2049 Amber', 'filter', 'cinema', {
    defaultIntensity: 86, brightness: -6, contrast: 28, saturation: 8, temperature: 36,
    tint: 6, highlights: 10, shadows: -14, glow: 34, vignette: 40, grain: 22,
    lift: [-0.04, 0.02, 0.05], gamma: [0.06, 0.01, -0.05], gain: [0.11, 0.04, -0.06],
  }),
  makePreset('nordic-thriller', 'Nordic Thriller', 'filter', 'cinema', {
    defaultIntensity: 84, brightness: -6, contrast: 20, saturation: -34, temperature: -26,
    tint: -10, highlights: -14, shadows: 8, sharpen: 14, vignette: 36, grain: 18,
    lift: [-0.03, 0.02, 0.05], gain: [-0.02, 0.02, 0.04],
  }),
  makePreset('wes-pastel', 'Grand Pastel', 'filter', 'cinema', {
    defaultIntensity: 82, brightness: 8, contrast: 4, saturation: 14, vibrance: 24,
    exposure: 8, temperature: 22, tint: 16, highlights: -12, shadows: 22, vignette: 12,
    lift: [0.04, 0.02, 0.02], gain: [0.07, 0.04, 0.02],
  }),
  makePreset('euphoria-night', 'Euphoria Night', 'filter', 'cinema', {
    defaultIntensity: 86, brightness: -6, contrast: 24, saturation: 20, temperature: -22,
    tint: 34, highlights: 14, shadows: -8, glow: 46, chromatic: 14, vignette: 36, grain: 24,
    lift: [-0.02, -0.03, 0.09], gamma: [0.05, -0.04, 0.08], gain: [0.09, 0, 0.09],
  }),
  makePreset('docu-natural', 'Docu Rec.709', 'filter', 'cinema', {
    defaultIntensity: 78, brightness: 1, contrast: 12, saturation: 4, vibrance: 10,
    highlights: -8, shadows: 12, sharpen: 14, vignette: 10,
  }),
  makePreset('day-for-night', 'Day for Night', 'filter', 'cinema', {
    defaultIntensity: 90, brightness: -18, contrast: 24, saturation: -38, exposure: -28,
    temperature: -48, tint: 4, highlights: -18, shadows: -16, vignette: 48, grain: 16,
    lift: [-0.05, 0, 0.09], gain: [-0.04, 0.01, 0.1],
  }),

  // --- Portrait & Skin (7) ---
  makePreset('clean-studio', 'Clean Studio', 'filter', 'portrait', {
    defaultIntensity: 76, brightness: 4, contrast: 10, saturation: 4, vibrance: 14,
    exposure: 6, temperature: 4, tint: 2, highlights: -6, shadows: 12, sharpen: 12,
  }),
  makePreset('warm-editorial', 'Warm Editorial', 'filter', 'portrait', {
    defaultIntensity: 80, brightness: 2, contrast: 14, saturation: -6, vibrance: 16,
    temperature: 18, tint: 6, highlights: -10, shadows: 14, vignette: 16, grain: 10,
    lift: [0.02, 0.01, 0], gain: [0.05, 0.03, -0.02],
  }),
  makePreset('peachy-soft', 'Peachy Soft', 'filter', 'portrait', {
    defaultIntensity: 78, brightness: 6, contrast: -4, saturation: 6, vibrance: 16,
    exposure: 6, temperature: 20, tint: 14, highlights: -8, shadows: 18, glow: 24,
    lift: [0.04, 0.02, 0.02], gain: [0.06, 0.03, 0],
  }),
  makePreset('golden-skin-glow', 'Honey Skin Glow', 'filter', 'portrait', {
    defaultIntensity: 80, brightness: 4, contrast: 10, saturation: 12, vibrance: 20,
    temperature: 28, tint: 4, highlights: 10, shadows: 12, glow: 34, vignette: 14,
    gain: [0.07, 0.04, -0.03],
  }),
  makePreset('porcelain-matte', 'Porcelain Matte', 'filter', 'portrait', {
    defaultIntensity: 78, brightness: 8, contrast: -8, saturation: -18, exposure: 8,
    temperature: -8, tint: 6, highlights: -14, shadows: 24,
    lift: [0.04, 0.04, 0.05], gain: [0.02, 0.02, 0.03],
  }),
  makePreset('sunlit-bronze', 'Sunlit Bronze', 'filter', 'portrait', {
    defaultIntensity: 82, brightness: -2, contrast: 18, saturation: 14, vibrance: 18,
    temperature: 32, tint: 6, highlights: -4, shadows: 4, vignette: 20,
    lift: [0.02, 0, -0.02], gamma: [0.04, 0.01, -0.03], gain: [0.08, 0.03, -0.04],
  }),
  makePreset('airy-bright', 'Airy Bright', 'filter', 'portrait', {
    defaultIntensity: 76, brightness: 12, contrast: -6, saturation: -8, vibrance: 14,
    exposure: 14, temperature: 6, highlights: -10, shadows: 26,
    lift: [0.04, 0.04, 0.04],
  }),

  // --- Nature & Travel (7) ---
  makePreset('golden-hour', 'Golden Hour', 'filter', 'nature', {
    defaultIntensity: 80, brightness: 6, contrast: 12, saturation: 20, vibrance: 24,
    exposure: 8, temperature: 42, tint: 4, highlights: 10, shadows: 8, sharpen: 10,
    vignette: 20, grain: 6, lift: [0.02, 0.01, -0.02], gamma: [0.03, 0.01, -0.03], gain: [0.08, 0.04, -0.05],
  }),
  makePreset('warm', 'Warm Sunset', 'filter', 'nature', {
    defaultIntensity: 82, brightness: 4, contrast: 10, saturation: 16, vibrance: 18,
    exposure: 6, temperature: 36, tint: 6, highlights: 8, shadows: 6, sharpen: 8,
    vignette: 16, grain: 8, lift: [0.02, 0, -0.01], gamma: [0.03, 0.01, -0.02], gain: [0.06, 0.02, -0.03],
  }),
  makePreset('cool', 'Cool Teal', 'filter', 'nature', {
    defaultIntensity: 80, brightness: -2, contrast: 14, saturation: 6, vibrance: 14,
    temperature: -34, tint: -8, highlights: -6, shadows: 12, sharpen: 10, vignette: 18, grain: 8,
    lift: [-0.04, 0.02, 0.06], gamma: [-0.02, 0.01, 0.03], gain: [-0.02, 0.02, 0.05],
  }),
  makePreset('mediterranean', 'Mediterranean', 'filter', 'nature', {
    defaultIntensity: 82, brightness: 4, contrast: 16, saturation: 18, vibrance: 28,
    exposure: 6, temperature: -12, tint: -8, highlights: 6, shadows: 10, sharpen: 14,
    lift: [-0.03, 0.02, 0.06], gain: [0.04, 0.04, 0.04],
  }),
  makePreset('alpine-crisp', 'Alpine Crisp', 'filter', 'nature', {
    defaultIntensity: 80, brightness: 2, contrast: 20, saturation: 10, vibrance: 22,
    temperature: -18, tint: 2, highlights: 10, shadows: 8, sharpen: 26, vignette: 14,
    lift: [-0.02, 0.01, 0.04], gain: [0.01, 0.03, 0.05],
  }),
  makePreset('autumn-maple', 'Autumn Maple', 'filter', 'nature', {
    defaultIntensity: 84, brightness: -2, contrast: 18, saturation: 16, vibrance: 22,
    temperature: 38, tint: 12, highlights: -6, shadows: 6, vignette: 24,
    lift: [0.03, 0, -0.03], gamma: [0.05, 0.01, -0.04], gain: [0.09, 0.02, -0.06],
  }),
  makePreset('tropical-emerald', 'Tropical Emerald', 'filter', 'nature', {
    defaultIntensity: 82, brightness: -2, contrast: 18, saturation: 14, vibrance: 28,
    temperature: -14, tint: -22, highlights: -6, shadows: 10, sharpen: 14, vignette: 20,
    lift: [-0.04, 0.04, 0.03], gain: [0.02, 0.06, 0.01],
  }),

  // --- B&W & Moody (8) ---
  makePreset('noir', 'B&W Noir', 'filter', 'bw', {
    defaultIntensity: 90, brightness: -4, contrast: 38, saturation: -100, vibrance: -100,
    highlights: 12, shadows: -18, sharpen: 22, vignette: 48, grain: 26, lift: [-0.04, -0.04, -0.04], gain: [0.04, 0.04, 0.04],
  }),
  makePreset('ilford-hp5', 'Ilford HP5 400', 'filter', 'bw', {
    defaultIntensity: 92, brightness: 2, contrast: 18, saturation: -100, vibrance: -100,
    highlights: -10, shadows: 18, sharpen: 14, vignette: 24, grain: 42, lift: [0.04, 0.04, 0.04],
  }),
  makePreset('kodak-trix-400', 'Kodak Tri-X 400', 'filter', 'bw', {
    defaultIntensity: 94, brightness: -2, contrast: 44, saturation: -100, vibrance: -100,
    highlights: 16, shadows: -14, sharpen: 28, vignette: 34, grain: 48,
  }),
  makePreset('leica-mono', 'Leica Monochrom', 'filter', 'bw', {
    defaultIntensity: 90, contrast: 28, saturation: -100, vibrance: -100,
    highlights: 8, shadows: 6, sharpen: 34, vignette: 18, grain: 10,
  }),
  makePreset('silver-gelatin', 'Silver Gelatin', 'filter', 'bw', {
    defaultIntensity: 90, brightness: 4, contrast: 32, saturation: -96, temperature: -10,
    highlights: 14, shadows: 10, vignette: 32, grain: 24, lift: [0.01, 0.02, 0.04], gain: [0.04, 0.05, 0.06],
  }),
  makePreset('sepia-archive', 'Sepia Archive', 'filter', 'bw', {
    defaultIntensity: 88, brightness: 2, contrast: 16, saturation: -76, temperature: 52,
    tint: 10, highlights: -8, shadows: 14, vignette: 44, grain: 36,
    lift: [0.05, 0.02, -0.02], gain: [0.08, 0.05, -0.04],
  }),
  makePreset('dark-academia', 'Dark Academia', 'filter', 'bw', {
    defaultIntensity: 84, brightness: -10, contrast: 22, saturation: -32, exposure: -8,
    temperature: 20, tint: 4, highlights: -18, shadows: -8, vignette: 48, grain: 22,
    lift: [0.02, 0.01, -0.02], gain: [0.04, 0.02, -0.04],
  }),
  makePreset('muted-slate', 'Muted Slate', 'filter', 'bw', {
    defaultIntensity: 82, brightness: -4, contrast: 10, saturation: -48, temperature: -16,
    tint: -4, highlights: -14, shadows: 16, vignette: 26, grain: 14,
    lift: [0.01, 0.02, 0.04],
  }),

  // --- Neon & Creative (6) ---
  makePreset('cyberpunk', 'Cyberpunk Neon', 'filter', 'creative', {
    defaultIntensity: 82, brightness: -3, contrast: 28, saturation: 26, vibrance: 32,
    exposure: 2, temperature: -20, tint: 30, highlights: 14, shadows: -8, sharpen: 22,
    chromatic: 26, vignette: 34, grain: 14, lift: [-0.04, 0.02, 0.1], gamma: [0.05, -0.04, 0.07], gain: [0.09, -0.02, 0.08],
  }),
  makePreset('vaporwave-84', 'Vaporwave 84', 'filter', 'creative', {
    defaultIntensity: 86, brightness: 4, contrast: 18, saturation: 32, temperature: -24,
    tint: 42, highlights: 14, shadows: 14, chromatic: 20, glow: 44, vignette: 26, grain: 16,
    lift: [0.04, 0.01, 0.11], gamma: [0.06, -0.04, 0.08], gain: [0.1, 0.01, 0.1],
  }),
  makePreset('pastel', 'Pastel Dream', 'filter', 'creative', {
    defaultIntensity: 76, brightness: 10, contrast: -12, saturation: -14, vibrance: 18,
    exposure: 12, temperature: 10, tint: 16, highlights: -8, shadows: 24, blur: 0.3,
    vignette: 10, lift: [0.05, 0.03, 0.06], gamma: [0.02, 0.01, 0.03], gain: [0.04, 0.02, 0.05],
  }),
  makePreset('high-contrast', 'Punch Contrast', 'filter', 'creative', {
    defaultIntensity: 80, brightness: 2, contrast: 40, saturation: 20, vibrance: 24,
    exposure: 4, highlights: 14, shadows: -14, sharpen: 28, vignette: 18,
    lift: [-0.03, -0.03, -0.02], gain: [0.05, 0.05, 0.05],
  }),
  makePreset('vintage', 'Vintage 70s', 'filter', 'creative', {
    defaultIntensity: 84, brightness: 4, contrast: -6, saturation: -26, vibrance: -10,
    exposure: 4, temperature: 28, tint: 12, highlights: -16, shadows: 20, chromatic: 8,
    vignette: 42, grain: 38, lift: [0.05, 0.03, 0], gamma: [0.02, 0.01, -0.03], gain: [0.06, 0.04, -0.05],
  }),
  makePreset('tokyo-night', 'Tokyo Night', 'filter', 'creative', {
    defaultIntensity: 86, brightness: -6, contrast: 26, saturation: 18, vibrance: 26,
    temperature: -32, tint: 14, highlights: 16, shadows: -10, sharpen: 18, chromatic: 12,
    glow: 36, vignette: 36, grain: 14, lift: [-0.05, 0.02, 0.1], gain: [0.07, 0.02, 0.09],
  }),
];

export const EFFECT_PRESETS: Record<EffectPresetId, EffectPresetDef> = Object.fromEntries(
  PRESET_LIST.map((p) => [p.preset, p])
);

export const EFFECTS_CATALOG = PRESET_LIST.filter((p) => p.category === 'effect');
export const FILTERS_CATALOG = PRESET_LIST.filter((p) => p.category === 'filter');

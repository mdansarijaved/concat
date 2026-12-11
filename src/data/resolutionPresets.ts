export type ResolutionCategory =
  | 'Cinema'
  | 'Broadcast & Web'
  | 'Ultrawide'
  | 'Social & Mobile'
  | 'Legacy';

export interface ResolutionPreset {
  id: string;
  width: number;
  height: number;
  name: string;
  aspect: string;
  category: ResolutionCategory;
}

export type BitrateProfile = 'master' | 'high' | 'balanced';

export const MAX_STUDIO_DIMENSION = 8192;
export const MIN_STUDIO_DIMENSION = 128;

export const STUDIO_RESOLUTION_PRESETS: ResolutionPreset[] = [
  // Broadcast & Web (most commonly used first)
  { id: '8k-uhd', width: 7680, height: 4320, name: '8K UHD', aspect: '16:9', category: 'Broadcast & Web' },
  { id: '5k-retina', width: 5120, height: 2880, name: '5K Retina', aspect: '16:9', category: 'Broadcast & Web' },
  { id: '4k-uhd', width: 3840, height: 2160, name: '4K UHD', aspect: '16:9', category: 'Broadcast & Web' },
  { id: '2k-qhd', width: 2560, height: 1440, name: '1440p QHD / 2.5K', aspect: '16:9', category: 'Broadcast & Web' },
  { id: '1080p', width: 1920, height: 1080, name: '1080p Full HD', aspect: '16:9', category: 'Broadcast & Web' },
  { id: '720p', width: 1280, height: 720, name: '720p HD', aspect: '16:9', category: 'Broadcast & Web' },
  { id: '480p', width: 854, height: 480, name: '480p SD Web', aspect: '16:9', category: 'Broadcast & Web' },

  // Cinema (DCI / Blackmagic / RED)
  { id: '8k-dci', width: 8192, height: 4320, name: '8K DCI Cinema', aspect: '1.90:1', category: 'Cinema' },
  { id: '6k-cinema', width: 6144, height: 3160, name: '6K Cinema', aspect: '1.94:1', category: 'Cinema' },
  { id: '5k-cinema', width: 5120, height: 2700, name: '5K Cinema', aspect: '1.90:1', category: 'Cinema' },
  { id: '4k-dci', width: 4096, height: 2160, name: '4K DCI Cinema', aspect: '1.90:1', category: 'Cinema' },
  { id: '2k-dci', width: 2048, height: 1080, name: '2K DCI Cinema', aspect: '1.90:1', category: 'Cinema' },

  // Ultrawide & CinemaScope
  { id: '4k-dci-scope', width: 4096, height: 1716, name: '4K DCI Scope', aspect: '2.39:1', category: 'Ultrawide' },
  { id: '4k-scope', width: 3840, height: 1606, name: '4K Anamorphic', aspect: '2.39:1', category: 'Ultrawide' },
  { id: 'uwqhd', width: 3440, height: 1440, name: 'UltraWide QHD', aspect: '21:9', category: 'Ultrawide' },
  { id: 'uwfhd', width: 2560, height: 1080, name: 'UltraWide FHD', aspect: '21:9', category: 'Ultrawide' },

  // Social & Mobile
  { id: '4k-vertical', width: 2160, height: 3840, name: '4K Vertical', aspect: '9:16', category: 'Social & Mobile' },
  { id: '1080p-vertical', width: 1080, height: 1920, name: 'Vertical Reel', aspect: '9:16', category: 'Social & Mobile' },
  { id: '720p-vertical', width: 720, height: 1280, name: '720p Vertical', aspect: '9:16', category: 'Social & Mobile' },
  { id: 'portrait-4-5', width: 1080, height: 1350, name: 'Portrait Feed', aspect: '4:5', category: 'Social & Mobile' },
  { id: 'portrait-3-4', width: 1080, height: 1440, name: 'Portrait Classic', aspect: '3:4', category: 'Social & Mobile' },
  { id: '4k-square', width: 2160, height: 2160, name: '4K Square', aspect: '1:1', category: 'Social & Mobile' },
  { id: '1080p-square', width: 1080, height: 1080, name: 'Square Feed', aspect: '1:1', category: 'Social & Mobile' },

  // Legacy Broadcast
  { id: 'pal-sd', width: 720, height: 576, name: 'PAL Broadcast', aspect: '5:4', category: 'Legacy' },
  { id: 'ntsc-sd', width: 720, height: 480, name: 'NTSC Broadcast', aspect: '3:2', category: 'Legacy' },
];

export const STUDIO_FPS_OPTIONS = [
  { value: '120', fps: 120, label: '120 fps (High Speed)' },
  { value: '60', fps: 60, label: '60 fps (Ultra Smooth)' },
  { value: '50', fps: 50, label: '50 fps (PAL Smooth)' },
  { value: '48', fps: 48, label: '48 fps (HFR Cinema)' },
  { value: '30', fps: 30, label: '30 fps (Standard / Web)' },
  { value: '25', fps: 25, label: '25 fps (PAL Broadcast)' },
  { value: '24', fps: 24, label: '24 fps (Cinema Film)' },
] as const;

export function clampEvenDimension(value: number): number {
  const safe = Number.isFinite(value) ? value : 1920;
  const clamped = Math.min(MAX_STUDIO_DIMENSION, Math.max(MIN_STUDIO_DIMENSION, Math.round(safe)));
  return Math.max(MIN_STUDIO_DIMENSION, clamped - (clamped % 2));
}

export function findResolutionPreset(width: number, height: number): ResolutionPreset | undefined {
  return STUDIO_RESOLUTION_PRESETS.find((p) => p.width === width && p.height === height);
}

export function formatResolutionOptionLabel(preset: ResolutionPreset): string {
  return `${preset.name} (${preset.width} × ${preset.height} · ${preset.aspect})`;
}

export function buildSequenceResolutionOptions(seqWidth: number, seqHeight: number) {
  const options = STUDIO_RESOLUTION_PRESETS.map((p) => ({
    value: `${p.width}x${p.height}`,
    label: formatResolutionOptionLabel(p),
  }));
  const matched = findResolutionPreset(seqWidth, seqHeight);
  options.push({
    value: 'custom',
    label: matched
      ? 'Custom Resolution...'
      : `Custom (${seqWidth} × ${seqHeight})`,
  });
  return options;
}

export function buildExportResolutionOptions(seqWidth: number, seqHeight: number) {
  return [
    {
      value: 'match',
      label: `Match Sequence (${seqWidth} × ${seqHeight})`,
    },
    ...STUDIO_RESOLUTION_PRESETS.map((p) => ({
      value: p.id,
      label: formatResolutionOptionLabel(p),
    })),
    {
      value: 'custom',
      label: 'Custom Dimensions...',
    },
  ];
}

export function computeExportBitrate(
  width: number,
  height: number,
  fps: number,
  profile: BitrateProfile
): number {
  const pixels = Math.max(128 * 128, width * height);
  const referencePixels = 3840 * 2160;
  // Power-law pixel scaling keeps 720p ~6 Mbps, 1080p ~13 Mbps, 4K ~35 Mbps, 8K ~98 Mbps
  const pixelFactor = Math.pow(pixels / referencePixels, 0.78);
  const fpsFactor = fps >= 50 ? 1.0 : 0.88;
  const masterBps = Math.min(120_000_000, Math.max(2_500_000, Math.round(35_000_000 * pixelFactor * fpsFactor)));

  if (profile === 'master') return masterBps;
  if (profile === 'high') return Math.round(masterBps * 0.65);
  return Math.round(masterBps * 0.4);
}

export function formatMbps(bps: number): string {
  const mbps = bps / 1_000_000;
  return mbps >= 10 ? `${Math.round(mbps)} Mbps` : `${mbps.toFixed(1)} Mbps`;
}

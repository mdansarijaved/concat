import { MediaItem, Sequence } from '../types/editor';
import { mediaCache } from './mediaLoader';
import { clamp } from './timecode';

interface ActiveAudioNode {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

class TimelineAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeNodes = new Map<string, ActiveAudioNode>();
  private synthOsc: OscillatorNode | null = null;
  private synthGain: GainNode | null = null;
  private synthFilter: BiquadFilterNode | null = null;
  private isMuted = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : 0.85;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMasterMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.85, this.ctx.currentTime, 0.03);
    }
  }

  startPlayback(sequence: Sequence, startTime: number, mediaMap: Map<string, MediaItem>) {
    this.stopAll();
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const mutedTracks = new Set(sequence.tracks.filter((t) => t.muted).map((t) => t.id));

    for (const clip of sequence.clips) {
      if (clip.disabled || mutedTracks.has(clip.trackId)) continue;
      if (clip.type !== 'audio') continue;
      if (clip.audio?.muted) continue;

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= startTime) continue;

      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;

      const buffer = mediaCache.getAudioBuffer(media.id);
      if (buffer) {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const speed = clip.audio?.speed ?? 1;
        src.playbackRate.value = clamp(speed, 0.25, 4);

        const gain = ctx.createGain();
        const vol = clamp((clip.audio?.volume ?? 100) / 100, 0, 2);
        gain.gain.value = vol;

        src.connect(gain);
        gain.connect(this.masterGain);

        const when = ctx.currentTime + Math.max(0, clip.startTime - startTime);
        const offsetInClip = Math.max(0, startTime - clip.startTime);
        const bufferOffset = clamp(clip.trimStart + offsetInClip * speed, 0, Math.max(0.01, buffer.duration - 0.01));
        const remaining = Math.max(0.01, (clip.duration - offsetInClip));

        try {
          src.start(when, bufferOffset, remaining);
          this.activeNodes.set(clip.id, { source: src, gain });
        } catch {
          // ignore scheduling bounds error
        }
      }
    }

    // Subtle soft studio ambience indicator for demo speech tracks without external wav files
    const hasDemoAudio = sequence.clips.some(
      (c) =>
        c.type === 'audio' &&
        !c.disabled &&
        !mutedTracks.has(c.trackId) &&
        !c.audio?.muted &&
        c.mediaId &&
        !mediaCache.getAudioBuffer(c.mediaId)
    );

    if (hasDemoAudio) {
      try {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 174;
        filter.type = 'lowpass';
        filter.frequency.value = 340;
        gain.gain.value = 0.0001;
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.masterGain);
        osc.start();
        this.synthOsc = osc;
        this.synthFilter = filter;
        this.synthGain = gain;
      } catch {
        // ignore audio init error
      }
    }
  }

  updateDemoEnvelope(sequence: Sequence, currentTime: number, mediaMap: Map<string, MediaItem>) {
    if (!this.ctx || !this.synthGain || !this.synthOsc) return;
    const mutedTracks = new Set(sequence.tracks.filter((t) => t.muted).map((t) => t.id));
    const activeDemo = sequence.clips.find(
      (c) =>
        c.type === 'audio' &&
        !c.disabled &&
        !mutedTracks.has(c.trackId) &&
        !c.audio?.muted &&
        currentTime >= c.startTime &&
        currentTime <= c.startTime + c.duration &&
        c.mediaId &&
        !mediaCache.getAudioBuffer(c.mediaId)
    );

    if (!activeDemo || !activeDemo.mediaId) {
      this.synthGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
      return;
    }

    const media = mediaMap.get(activeDemo.mediaId);
    const wave = media?.waveform;
    let amp = 0.3;
    if (wave && wave.length > 0) {
      const progress = clamp((currentTime - activeDemo.startTime) / Math.max(0.1, activeDemo.duration), 0, 0.999);
      const idx = Math.floor(progress * wave.length);
      amp = wave[idx] ?? 0.3;
    }
    const vol = clamp((activeDemo.audio?.volume ?? 100) / 100, 0, 2);
    // Gentle warm low-volume voice cadence pad
    const targetGain = Math.min(0.032, amp * 0.022 * vol);
    const pitch = 155 + amp * 68 + Math.sin(currentTime * 3.1) * 14;
    this.synthOsc.frequency.setTargetAtTime(pitch, this.ctx.currentTime, 0.05);
    this.synthGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.04);
  }

  stopAll() {
    this.activeNodes.forEach(({ source }) => {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // already stopped
      }
    });
    this.activeNodes.clear();

    if (this.synthOsc) {
      try {
        this.synthOsc.stop();
        this.synthOsc.disconnect();
      } catch {
        // ignore
      }
      this.synthOsc = null;
    }
    if (this.synthFilter) {
      this.synthFilter.disconnect();
      this.synthFilter = null;
    }
    if (this.synthGain) {
      this.synthGain.disconnect();
      this.synthGain = null;
    }
  }
}

export const audioEngine = new TimelineAudioEngine();

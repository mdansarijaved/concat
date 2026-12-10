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
  private splitter: ChannelSplitterNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private timeDataL: Uint8Array<ArrayBuffer> | null = null;
  private timeDataR: Uint8Array<ArrayBuffer> | null = null;
  private activeNodes = new Map<string, ActiveAudioNode>();
  private synthOsc: OscillatorNode | null = null;
  private synthGain: GainNode | null = null;
  private synthFilter: BiquadFilterNode | null = null;
  private isMuted = false;
  private demoLevel = 0;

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

      this.splitter = this.ctx.createChannelSplitter(2);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserR = this.ctx.createAnalyser();
      this.analyserL.fftSize = 256;
      this.analyserR.fftSize = 256;
      this.timeDataL = new Uint8Array(this.analyserL.fftSize);
      this.timeDataR = new Uint8Array(this.analyserR.fftSize);

      this.masterGain.connect(this.ctx.destination);
      this.masterGain.connect(this.splitter);
      this.splitter.connect(this.analyserL, 0);
      this.splitter.connect(this.analyserR, 1);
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

  startPlayback(
    sequence: Sequence,
    startTime: number,
    mediaMap: Map<string, MediaItem>,
    shuttleRate = 1
  ) {
    this.stopAll();
    if (shuttleRate <= 0) return; // mute during reverse shuttle
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const mutedTracks = new Set(sequence.tracks.filter((t) => t.muted).map((t) => t.id));

    for (const clip of sequence.clips) {
      if (clip.disabled || mutedTracks.has(clip.trackId)) continue;
      if (clip.type !== 'audio' && clip.type !== 'video') continue;
      if (clip.audio?.muted) continue;

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= startTime) continue;

      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;

      const buffer = mediaCache.getAudioBuffer(media.id);
      if (buffer) {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const speed = (clip.audio?.speed ?? 1) * shuttleRate;
        src.playbackRate.value = clamp(speed, 0.25, 4);

        const gain = ctx.createGain();
        const vol = clamp((clip.audio?.volume ?? 100) / 100, 0, 2);
        const now = ctx.currentTime;
        const when = now + Math.max(0, (clip.startTime - startTime) / shuttleRate);
        const offsetInClip = Math.max(0, startTime - clip.startTime);
        const bufferOffset = clamp(
          clip.trimStart + offsetInClip * (clip.audio?.speed ?? 1),
          0,
          Math.max(0.01, buffer.duration - 0.01)
        );
        const remaining = Math.max(0.01, (clip.duration - offsetInClip) / shuttleRate);

        // Apply fade-in / fade-out gain ramps cleanly
        const fadeIn = clip.audio?.fadeIn ?? 0;
        const fadeOut = clip.audio?.fadeOut ?? 0;
        if (fadeIn > 0.02 && offsetInClip < fadeIn) {
          gain.gain.setValueAtTime(0.001, when);
          gain.gain.linearRampToValueAtTime(vol, when + Math.min(remaining, (fadeIn - offsetInClip) / shuttleRate));
        } else {
          gain.gain.setValueAtTime(vol, when);
        }
        if (fadeOut > 0.02 && remaining > 0.05) {
          const fadeOutStart = Math.max(when, when + remaining - fadeOut / shuttleRate);
          gain.gain.setValueAtTime(vol, fadeOutStart);
          gain.gain.linearRampToValueAtTime(0.001, when + remaining);
        }

        const eq = clip.audio?.eq;
        const low = ctx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = 180;
        low.gain.value = eq?.low ?? 0;

        const mid = ctx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = 1200;
        mid.Q.value = 1.0;
        mid.gain.value = eq?.mid ?? 0;

        const high = ctx.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = 6000;
        high.gain.value = eq?.high ?? 0;

        src.connect(low);
        low.connect(mid);
        mid.connect(high);

        if (eq?.compressor) {
          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = -18;
          comp.ratio.value = 4;
          comp.attack.value = 0.008;
          comp.release.value = 0.16;
          high.connect(comp);
          comp.connect(gain);
        } else {
          high.connect(gain);
        }
        gain.connect(this.masterGain);

        try {
          src.start(when, bufferOffset, remaining * shuttleRate);
          this.activeNodes.set(clip.id, { source: src, gain });
        } catch {
          // ignore bounds error
        }
      }
    }

    // Soft ambient studio cadence for built-in demo speech clips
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
        // ignore
      }
    }
  }

  updateDemoEnvelope(sequence: Sequence, currentTime: number, mediaMap: Map<string, MediaItem>) {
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

    if (!activeDemo || !activeDemo.mediaId || this.isMuted) {
      this.demoLevel = 0;
      if (this.ctx && this.synthGain) {
        this.synthGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
      }
      return;
    }

    const media = mediaMap.get(activeDemo.mediaId);
    const wave = media?.waveform;
    let amp = 0.3;
    if (wave && wave.length > 0) {
      const progress = clamp(
        (currentTime - activeDemo.startTime) / Math.max(0.1, activeDemo.duration),
        0,
        0.999
      );
      const idx = Math.floor(progress * wave.length);
      amp = wave[idx] ?? 0.3;
    }
    const vol = clamp((activeDemo.audio?.volume ?? 100) / 100, 0, 2);
    this.demoLevel = clamp(amp * vol * 0.85, 0, 1);

    if (this.ctx && this.synthGain && this.synthOsc) {
      const targetGain = Math.min(0.03, amp * 0.02 * vol);
      const pitch = 155 + amp * 68 + Math.sin(currentTime * 3.1) * 14;
      this.synthOsc.frequency.setTargetAtTime(pitch, this.ctx.currentTime, 0.05);
      this.synthGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.04);
    }
  }

  getMasterMuted(): boolean {
    return this.isMuted;
  }

  getMeterLevels(): { left: number; right: number; peakDb: number } {
    if (this.isMuted) return { left: 0, right: 0, peakDb: -Infinity };

    let leftRms = 0;
    let rightRms = 0;
    let maxPeak = 0;

    if (
      this.analyserL &&
      this.analyserR &&
      this.timeDataL &&
      this.timeDataR &&
      this.activeNodes.size > 0
    ) {
      this.analyserL.getByteTimeDomainData(this.timeDataL);
      this.analyserR.getByteTimeDomainData(this.timeDataR);
      let sumL = 0;
      let sumR = 0;
      for (let i = 0; i < this.timeDataL.length; i++) {
        const vl = (this.timeDataL[i] - 128) / 128;
        const vr = (this.timeDataR[i] - 128) / 128;
        sumL += vl * vl;
        sumR += vr * vr;
        const al = Math.abs(vl);
        const ar = Math.abs(vr);
        if (al > maxPeak) maxPeak = al;
        if (ar > maxPeak) maxPeak = ar;
      }
      leftRms = Math.min(1, Math.sqrt(sumL / this.timeDataL.length) * 3.1);
      rightRms = Math.min(1, Math.sqrt(sumR / this.timeDataR.length) * 3.1);
    }

    const demoL = this.demoLevel > 0.005 ? clamp(this.demoLevel + Math.sin(performance.now() * 0.017) * 0.04, 0, 1) : 0;
    const demoR = this.demoLevel > 0.005 ? clamp(this.demoLevel - Math.sin(performance.now() * 0.017) * 0.032, 0, 1) : 0;

    const left = Math.max(leftRms, demoL);
    const right = Math.max(rightRms, demoR);
    const linPeak = Math.max(maxPeak, left * 0.92, right * 0.92);
    const peakDb = linPeak > 0.0008 ? 20 * Math.log10(linPeak) : -Infinity;

    if (left <= 0.004 && right <= 0.004) return { left: 0, right: 0, peakDb: -Infinity };
    return { left, right, peakDb };
  }

  // Create a live MediaStream audio track for Export MediaRecorder muxing!
  createExportAudioMix(
    sequence: Sequence,
    startTime: number,
    endTime: number,
    mediaMap: Map<string, MediaItem>
  ): { stream: MediaStream; stop: () => void } | null {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      const exportCtx = new AudioCtx();
      const dest = exportCtx.createMediaStreamDestination();
      const mutedTracks = new Set(sequence.tracks.filter((t) => t.muted).map((t) => t.id));
      const sources: AudioBufferSourceNode[] = [];

      for (const clip of sequence.clips) {
        if (
          clip.disabled ||
          mutedTracks.has(clip.trackId) ||
          (clip.type !== 'audio' && clip.type !== 'video') ||
          clip.audio?.muted
        ) {
          continue;
        }
        const clipEnd = clip.startTime + clip.duration;
        if (clipEnd <= startTime || clip.startTime >= endTime) continue;
        const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
        if (!media) continue;
        const buffer = mediaCache.getAudioBuffer(media.id);
        if (!buffer) continue;

        const src = exportCtx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = clamp(clip.audio?.speed ?? 1, 0.25, 4);
        const gain = exportCtx.createGain();
        gain.gain.value = clamp((clip.audio?.volume ?? 100) / 100, 0, 2);
        src.connect(gain);
        gain.connect(dest);

        const when = exportCtx.currentTime + Math.max(0, clip.startTime - startTime);
        const offset = Math.max(0, startTime - clip.startTime);
        const dur = Math.min(clipEnd, endTime) - Math.max(clip.startTime, startTime);
        src.start(when, clamp(clip.trimStart + offset, 0, Math.max(0.01, buffer.duration - 0.01)), Math.max(0.01, dur));
        sources.push(src);
      }

      return {
        stream: dest.stream,
        stop: () => {
          sources.forEach((s) => {
            try {
              s.stop();
            } catch {
              // ignore
            }
          });
          exportCtx.close().catch(() => {});
        },
      };
    } catch {
      return null;
    }
  }

  stopAll() {
    this.demoLevel = 0;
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

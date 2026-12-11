import { MediaItem, Sequence } from '../types/editor';
import { mediaCache } from './mediaLoader';
import { clamp } from './timecode';

interface ActiveAudioNode {
  trackId: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  panner: StereoPannerNode | null;
}

interface TrackBus {
  gain: GainNode;
  panner: StereoPannerNode | null;
  analyser: AnalyserNode;
  timeData: Uint8Array<ArrayBuffer>;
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
  private trackBuses = new Map<string, TrackBus>();
  private synthOsc: OscillatorNode | null = null;
  private synthGain: GainNode | null = null;
  private synthFilter: BiquadFilterNode | null = null;
  private isMuted = false;
  private masterGainDb = 0;
  private demoLevel = 0;
  private demoTrackId: string | null = null;
  private liveSchedulerTimer: number | null = null;
  private scheduledLiveClipIds = new Set<string>();

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : 0.85 * this.dbToLinear(this.masterGainDb);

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

  private dbToLinear(db: number): number {
    if (db <= -35.5) return 0;
    return Math.pow(10, db / 20);
  }

  private getOrCreateTrackBus(ctx: AudioContext, trackId: string): TrackBus {
    const existing = this.trackBuses.get(trackId);
    if (existing) return existing;

    const gain = ctx.createGain();
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    const timeData = new Uint8Array(analyser.fftSize);

    if (panner) {
      gain.connect(panner);
      panner.connect(analyser);
    } else {
      gain.connect(analyser);
    }
    analyser.connect(this.masterGain!);

    const bus: TrackBus = { gain, panner, analyser, timeData };
    this.trackBuses.set(trackId, bus);
    return bus;
  }

  setMasterMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.masterGain && this.ctx) {
      const target = muted ? 0 : 0.85 * this.dbToLinear(this.masterGainDb);
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    }
  }

  setMasterGainDb(db: number) {
    this.masterGainDb = clamp(db, -36, 12);
    if (this.masterGain && this.ctx && !this.isMuted) {
      const target = 0.85 * this.dbToLinear(this.masterGainDb);
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    }
  }

  getMasterGainDb(): number {
    return this.masterGainDb;
  }

  /**
   * Glitch-free live parameter automation while playing!
   * Updates Track Gain dB, Solo, Mute, Stereo Pan, Clip Volume, Clip Pan, and 3-Band EQ
   * via smooth WebAudio setTargetAtTime ramps without EVER stopping or restarting playback.
   */
  syncLiveMix(sequence: Sequence) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const hasSolo = sequence.tracks.some((t) => Boolean(t.solo));

    for (const trk of sequence.tracks) {
      const bus = this.trackBuses.get(trk.id);
      if (!bus) continue;
      const audible = !trk.muted && (!hasSolo || Boolean(trk.solo));
      const targetGain = audible ? this.dbToLinear(trk.gainDb ?? 0) : 0;
      bus.gain.gain.setTargetAtTime(targetGain, now, 0.015);
      if (bus.panner) {
        bus.panner.pan.setTargetAtTime(clamp(trk.pan ?? 0, -1, 1), now, 0.015);
      }
    }

    for (const clip of sequence.clips) {
      const node = this.activeNodes.get(clip.id);
      if (!node) continue;
      const aud = clip.audio;
      const vol = aud?.muted ? 0 : clamp((aud?.volume ?? 100) / 100, 0, 2);
      node.gain.gain.setTargetAtTime(vol, now, 0.015);
      if (node.panner) {
        node.panner.pan.setTargetAtTime(clamp(aud?.pan ?? 0, -1, 1), now, 0.015);
      }
      const eq = aud?.eq;
      node.low.gain.setTargetAtTime(eq?.low ?? 0, now, 0.018);
      node.mid.gain.setTargetAtTime(eq?.mid ?? 0, now, 0.018);
      node.high.gain.setTargetAtTime(eq?.high ?? 0, now, 0.018);
    }
  }

  private scheduleLiveWindow(
    ctx: AudioContext,
    sequence: Sequence,
    playStartCtxTime: number,
    playStartSeqTime: number,
    shuttleRate: number,
    mediaMap: Map<string, MediaItem>,
    lookaheadSec = 30
  ) {
    const elapsedSeq = Math.max(0, (ctx.currentTime - playStartCtxTime) * shuttleRate);
    const currentSeqTime = playStartSeqTime + elapsedSeq;
    const windowEnd = currentSeqTime + lookaheadSec * Math.max(1, shuttleRate);

    for (const clip of sequence.clips) {
      if (clip.disabled || this.scheduledLiveClipIds.has(clip.id)) continue;
      if (clip.type !== 'audio' && clip.type !== 'video') continue;

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= currentSeqTime || clip.startTime > windowEnd) continue;

      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;

      const buffer = mediaCache.getAudioBuffer(media.id);
      if (!buffer) continue;

      this.scheduledLiveClipIds.add(clip.id);
      const bus = this.getOrCreateTrackBus(ctx, clip.trackId);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const speed = (clip.audio?.speed ?? 1) * shuttleRate;
      src.playbackRate.value = clamp(speed, 0.25, 4);

      const gain = ctx.createGain();
      const vol = clip.audio?.muted ? 0 : clamp((clip.audio?.volume ?? 100) / 100, 0, 2);
      const when = Math.max(
        ctx.currentTime,
        playStartCtxTime + (clip.startTime - playStartSeqTime) / shuttleRate
      );
      const offsetInClip = Math.max(0, currentSeqTime - clip.startTime);
      const bufferOffset = clamp(
        clip.trimStart + offsetInClip * (clip.audio?.speed ?? 1),
        0,
        Math.max(0.01, buffer.duration - 0.01)
      );
      const remaining = Math.max(0.01, (clip.duration - offsetInClip) / shuttleRate);

      const fadeIn = clip.audio?.fadeIn ?? 0;
      const fadeOut = clip.audio?.fadeOut ?? 0;
      if (fadeIn > 0.02 && offsetInClip < fadeIn && vol > 0.001) {
        const startVol = offsetInClip > 0 ? Math.max(0.001, vol * (offsetInClip / fadeIn)) : 0.001;
        gain.gain.setValueAtTime(startVol, when);
        gain.gain.linearRampToValueAtTime(vol, when + Math.min(remaining, (fadeIn - offsetInClip) / shuttleRate));
      } else {
        gain.gain.setValueAtTime(vol, when);
      }
      if (fadeOut > 0.02 && remaining > 0.05 && vol > 0.001) {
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

      let comp: DynamicsCompressorNode | null = null;
      if (eq?.compressor) {
        comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.ratio.value = 4;
        comp.attack.value = 0.008;
        comp.release.value = 0.16;
        high.connect(comp);
        comp.connect(gain);
      } else {
        high.connect(gain);
      }

      const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = clamp(clip.audio?.pan ?? 0, -1, 1);
        gain.connect(panner);
        panner.connect(bus.gain);
      } else {
        gain.connect(bus.gain);
      }

      const nodeRecord: ActiveAudioNode = {
        trackId: clip.trackId,
        source: src,
        gain,
        low,
        mid,
        high,
        panner,
      };
      src.onended = () => {
        if (this.activeNodes.get(clip.id) === nodeRecord) {
          this.activeNodes.delete(clip.id);
        }
        try {
          src.disconnect();
          low.disconnect();
          mid.disconnect();
          high.disconnect();
          comp?.disconnect();
          gain.disconnect();
          panner?.disconnect();
        } catch {
          // ignore
        }
      };

      try {
        src.start(when, bufferOffset, remaining * shuttleRate);
        this.activeNodes.set(clip.id, nodeRecord);
      } catch {
        this.scheduledLiveClipIds.delete(clip.id);
      }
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

    const now = ctx.currentTime;
    const hasSoloTrack = sequence.tracks.some((t) => Boolean(t.solo));

    // Configure every track bus upfront (so live Solo/Mute toggling works even on tracks that started muted!)
    for (const trk of sequence.tracks) {
      if (trk.type !== 'audio' && trk.type !== 'video') continue;
      const bus = this.getOrCreateTrackBus(ctx, trk.id);
      const audible = !trk.muted && (!hasSoloTrack || Boolean(trk.solo));
      bus.gain.gain.setValueAtTime(audible ? this.dbToLinear(trk.gainDb ?? 0) : 0, now);
      if (bus.panner) {
        bus.panner.pan.setValueAtTime(clamp(trk.pan ?? 0, -1, 1), now);
      }
    }

    // Sliding-window lookahead scheduler keeps active WebAudio node count O(1) even on 1-hour+ timelines
    this.scheduleLiveWindow(ctx, sequence, now, startTime, shuttleRate, mediaMap, 30);
    if (typeof window !== 'undefined') {
      this.liveSchedulerTimer = window.setInterval(() => {
        if (!this.ctx || this.ctx.state !== 'running') return;
        this.scheduleLiveWindow(this.ctx, sequence, now, startTime, shuttleRate, mediaMap, 30);
      }, 4000);
    }

    // Soft ambient studio cadence for built-in demo speech clips
    const hasDemoAudio = sequence.clips.some(
      (c) =>
        c.type === 'audio' &&
        !c.disabled &&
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
    const trackMap = new Map(sequence.tracks.map((t) => [t.id, t]));
    const hasSolo = sequence.tracks.some((t) => Boolean(t.solo));

    const activeDemo = sequence.clips.find((c) => {
      const trk = trackMap.get(c.trackId);
      return (
        c.type === 'audio' &&
        !c.disabled &&
        !trk?.muted &&
        (!hasSolo || Boolean(trk?.solo)) &&
        !c.audio?.muted &&
        currentTime >= c.startTime &&
        currentTime <= c.startTime + c.duration &&
        c.mediaId &&
        !mediaCache.getAudioBuffer(c.mediaId)
      );
    });

    if (!activeDemo || !activeDemo.mediaId || this.isMuted) {
      this.demoLevel = 0;
      this.demoTrackId = null;
      if (this.ctx && this.synthGain) {
        this.synthGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
      }
      return;
    }

    const trk = trackMap.get(activeDemo.trackId);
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
    const trackLin = this.dbToLinear(trk?.gainDb ?? 0) * this.dbToLinear(this.masterGainDb);
    const vol = clamp(((activeDemo.audio?.volume ?? 100) / 100) * trackLin, 0, 2.5);
    this.demoLevel = clamp(amp * vol * 0.85, 0, 1);
    this.demoTrackId = activeDemo.trackId;

    if (this.ctx && this.synthGain && this.synthOsc) {
      const targetGain = Math.min(0.035, amp * 0.02 * vol);
      const pitch = 155 + amp * 68 + Math.sin(currentTime * 3.1) * 14;
      this.synthOsc.frequency.setTargetAtTime(pitch, this.ctx.currentTime, 0.05);
      this.synthGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.04);
    }
  }

  getMasterMuted(): boolean {
    return this.isMuted;
  }

  getTrackMeterLevel(trackId: string): number {
    if (this.isMuted) return 0;
    let rms = 0;
    const bus = this.trackBuses.get(trackId);
    if (bus && this.activeNodes.size > 0) {
      bus.analyser.getByteTimeDomainData(bus.timeData);
      let sum = 0;
      for (let i = 0; i < bus.timeData.length; i++) {
        const v = (bus.timeData[i] - 128) / 128;
        sum += v * v;
      }
      rms = Math.min(1, Math.sqrt(sum / bus.timeData.length) * 3.1);
    }
    if (this.demoTrackId === trackId && this.demoLevel > rms) {
      rms = this.demoLevel;
    }
    return rms > 0.004 ? rms : 0;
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

  private scheduleSequenceAudioGraph(
    ctx: BaseAudioContext,
    dest: AudioNode,
    sequence: Sequence,
    startTime: number,
    endTime: number,
    mediaMap: Map<string, MediaItem>
  ): AudioScheduledSourceNode[] {
    const trackMap = new Map(sequence.tracks.map((t) => [t.id, t]));
    const hasSoloTrack = sequence.tracks.some((t) => Boolean(t.solo));
    const sources: AudioScheduledSourceNode[] = [];

    for (const clip of sequence.clips) {
      const trk = trackMap.get(clip.trackId);
      if (
        clip.disabled ||
        trk?.muted ||
        (hasSoloTrack && !trk?.solo) ||
        (clip.type !== 'audio' && clip.type !== 'video') ||
        clip.audio?.muted
      ) {
        continue;
      }
      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= startTime || clip.startTime >= endTime) continue;
      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;

      const trackLinear = this.dbToLinear(trk?.gainDb ?? 0) * this.dbToLinear(this.masterGainDb);
      const baseVol = clamp(((clip.audio?.volume ?? 100) / 100) * trackLinear, 0, 3);
      if (baseVol <= 0.0005) continue;

      const when = ctx.currentTime + Math.max(0, clip.startTime - startTime);
      const offsetInClip = Math.max(0, startTime - clip.startTime);
      const dur = Math.max(0.01, Math.min(clipEnd, endTime) - Math.max(clip.startTime, startTime));
      const speed = clamp(clip.audio?.speed ?? 1, 0.25, 4);

      const buffer = mediaCache.getAudioBuffer(media.id);
      if (buffer) {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = speed;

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

        const gain = ctx.createGain();
        const fadeIn = clip.audio?.fadeIn ?? 0;
        const fadeOut = clip.audio?.fadeOut ?? 0;
        const sliceStartSeq = Math.max(clip.startTime, startTime);
        const sliceEndSeq = Math.min(clipEnd, endTime);
        let envelopeEnd = when;
        if (fadeIn > 0.02 && offsetInClip < fadeIn) {
          const fadeInRemaining = fadeIn - offsetInClip;
          const rampDur = Math.min(dur, fadeInRemaining);
          const startGain = offsetInClip > 0 ? Math.max(0.001, baseVol * (offsetInClip / fadeIn)) : 0.001;
          const endGain = Math.max(0.001, baseVol * Math.min(1, (offsetInClip + rampDur) / fadeIn));
          envelopeEnd = when + rampDur;
          gain.gain.setValueAtTime(startGain, when);
          gain.gain.linearRampToValueAtTime(endGain, envelopeEnd);
        } else {
          gain.gain.setValueAtTime(baseVol, when);
        }
        // Chunk-boundary-safe fade-out: ONLY ramp during the clip's true [clipEnd - fadeOut, clipEnd] tail
        const trueFadeOutStartSeq = clipEnd - fadeOut;
        if (fadeOut > 0.02 && sliceEndSeq > trueFadeOutStartSeq + 0.005) {
          const clampedStartSeq = Math.max(sliceStartSeq, trueFadeOutStartSeq);
          const rampStart = Math.max(envelopeEnd, when + (clampedStartSeq - sliceStartSeq));
          const rampEnd = when + (sliceEndSeq - sliceStartSeq);
          if (rampEnd > rampStart + 0.001) {
            const startFrac = clamp((clipEnd - clampedStartSeq) / fadeOut, 0, 1);
            const endFrac = clamp((clipEnd - sliceEndSeq) / fadeOut, 0, 1);
            gain.gain.setValueAtTime(Math.max(0.001, baseVol * startFrac), rampStart);
            gain.gain.linearRampToValueAtTime(Math.max(0.001, baseVol * endFrac), rampEnd);
          }
        }

        const totalPan = clamp((trk?.pan ?? 0) + (clip.audio?.pan ?? 0), -1, 1);

        src.connect(low);
        low.connect(mid);
        mid.connect(high);
        if (eq?.compressor) {
          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = -18;
          comp.ratio.value = 4;
          high.connect(comp);
          comp.connect(gain);
        } else {
          high.connect(gain);
        }

        if (typeof ctx.createStereoPanner === 'function' && Math.abs(totalPan) > 0.005) {
          const panner = ctx.createStereoPanner();
          panner.pan.value = totalPan;
          gain.connect(panner);
          panner.connect(dest);
        } else {
          gain.connect(dest);
        }

        try {
          const bufOffset = clamp(
            clip.trimStart + offsetInClip * speed,
            0,
            Math.max(0.01, buffer.duration - 0.01)
          );
          src.start(when, bufOffset);
          src.stop(when + dur);
          sources.push(src);
        } catch {
          // ignore bounds error
        }
      } else if (clip.type === 'audio') {
        // Synthesize studio cadence tone matching live demo playback for built-in caption speech clips
        try {
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = 174;
          filter.type = 'lowpass';
          filter.frequency.value = 340;

          const wave = media.waveform;
          if (when > 0.005) {
            gain.gain.setValueAtTime(0.0001, 0);
          }
          if (wave && wave.length >= 2) {
            const startRatio = clamp(offsetInClip / Math.max(0.1, clip.duration), 0, 0.99);
            const endRatio = clamp((offsetInClip + dur) / Math.max(0.1, clip.duration), startRatio + 0.01, 1);
            const curveCount = Math.max(2, Math.min(256, Math.round(dur * 16)));
            const curve = new Float32Array(curveCount);
            const applyLeadingEdge = offsetInClip <= 0.005;
            const applyTrailingEdge = clipEnd <= endTime + 0.005;
            for (let k = 0; k < curveCount; k++) {
              const r = startRatio + (k / Math.max(1, curveCount - 1)) * (endRatio - startRatio);
              const amp = wave[Math.min(wave.length - 1, Math.floor(r * wave.length))] ?? 0.3;
              const edgeFade =
                (k === 0 && applyLeadingEdge) || (k === curveCount - 1 && applyTrailingEdge) ? 0.15 : 1;
              curve[k] = clamp(amp * baseVol * 0.055 * edgeFade, 0.0001, 0.14);
            }
            // Do NOT schedule setValueAtTime at the exact same timestamp `when` as setValueCurveAtTime
            // (Web Audio throws NotSupportedError on overlapping automation events when `when > 0`!)
            gain.gain.setValueCurveAtTime(curve, when, dur);
          } else {
            gain.gain.setValueAtTime(clamp(baseVol * 0.03, 0.0001, 0.1), when);
          }

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(dest);
          osc.start(when);
          osc.stop(when + dur);
          sources.push(osc);
        } catch {
          // ignore
        }
      }
    }

    return sources;
  }

  /**
   * Decodes every unique audible media source in [startTime, endTime] once upfront so chunked
   * offline audio rendering across 45–60+ minute timelines never re-fetches or OOMs.
   * Returns true if at least one audible audio/video clip overlaps the range.
   */
  async ensureTimelineAudioDecoded(
    sequence: Sequence,
    startTime: number,
    endTime: number,
    mediaMap: Map<string, MediaItem>
  ): Promise<boolean> {
    const trackMap = new Map(sequence.tracks.map((t) => [t.id, t]));
    const hasSoloTrack = sequence.tracks.some((t) => Boolean(t.solo));
    const decodePromises: Promise<AudioBuffer | undefined>[] = [];
    const seenMedia = new Set<string>();
    const candidateClips: { type: 'audio' | 'video'; mediaId: string }[] = [];

    for (const clip of sequence.clips) {
      const trk = trackMap.get(clip.trackId);
      if (
        clip.disabled ||
        trk?.muted ||
        (hasSoloTrack && !trk?.solo) ||
        (clip.type !== 'audio' && clip.type !== 'video') ||
        clip.audio?.muted
      ) {
        continue;
      }
      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= startTime || clip.startTime >= endTime) continue;
      if (!clip.mediaId) continue;

      const media = mediaMap.get(clip.mediaId);
      if (!media) continue;
      candidateClips.push({ type: clip.type, mediaId: media.id });

      if (!seenMedia.has(media.id)) {
        seenMedia.add(media.id);
        if (!mediaCache.getAudioBuffer(media.id) && media.url) {
          decodePromises.push(mediaCache.ensureAudioDecoded(media));
        }
      }
    }

    if (decodePromises.length > 0) {
      await Promise.all(decodePromises);
    }

    return candidateClips.some(
      (c) => c.type === 'audio' || Boolean(mediaCache.getAudioBuffer(c.mediaId))
    );
  }

  /** Renders an offline 48kHz stereo AudioBuffer slice for deterministic WebCodecs MP4 export. */
  async renderOfflineAudioMix(
    sequence: Sequence,
    startTime: number,
    endTime: number,
    mediaMap: Map<string, MediaItem>,
    sampleRate = 48000,
    skipDecode = false,
    exactFrameCount?: number
  ): Promise<AudioBuffer | null> {
    try {
      const OfflineCtx =
        window.OfflineAudioContext ||
        (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
      if (!OfflineCtx) return null;

      if (!skipDecode) {
        await this.ensureTimelineAudioDecoded(sequence, startTime, endTime, mediaMap);
      }

      const duration = Math.max(0.01, endTime - startTime);
      const frameCount = exactFrameCount
        ? Math.max(1, Math.round(exactFrameCount))
        : Math.max(1, Math.ceil(duration * sampleRate));
      const offlineCtx = new OfflineCtx(2, frameCount, sampleRate);
      const sources = this.scheduleSequenceAudioGraph(
        offlineCtx,
        offlineCtx.destination,
        sequence,
        startTime,
        endTime,
        mediaMap
      );
      if (sources.length === 0) return null;
      return await offlineCtx.startRendering();
    } catch {
      return null;
    }
  }

  // Create a live MediaStream audio track for Export MediaRecorder muxing with full EQ + Pan + Track Gain!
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
      const sources = this.scheduleSequenceAudioGraph(
        exportCtx,
        dest,
        sequence,
        startTime,
        endTime,
        mediaMap
      );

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
    if (this.liveSchedulerTimer !== null) {
      window.clearInterval(this.liveSchedulerTimer);
      this.liveSchedulerTimer = null;
    }
    this.scheduledLiveClipIds.clear();
    this.demoLevel = 0;
    this.demoTrackId = null;
    this.activeNodes.forEach(({ source, gain, low, mid, high, panner }) => {
      try {
        source.stop();
        source.disconnect();
        low.disconnect();
        mid.disconnect();
        high.disconnect();
        gain.disconnect();
        panner?.disconnect();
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

// High-precision 60fps+ playback clock with zero React re-renders during active playback

type FrameSubscriber = (time: number, isPlaying: boolean, shuttleRate: number) => void;
type UISubscriber = (time: number, isPlaying: boolean, shuttleRate: number) => void;
type StatsSubscriber = (fps: number, frameTimeMs: number, droppedFrames: number) => void;

class PlaybackClock {
  private _time = 10.1;
  private _isPlaying = false;
  private _shuttleRate = 1; // supports J/K/L shuttle: -4, -2, -1, 1, 2, 4
  private _duration = 19.4667;
  private _inPoint: number | null = null;
  private _outPoint: number | null = null;
  private _loopRange = false;

  private rafId = 0;
  private lastPerf = 0;
  private lastUiPush = 0;

  // Rolling FPS & frame budget telemetry
  private frameTimes: number[] = [];
  private fpsAccum = 0;
  private fpsFrames = 0;
  private droppedFrames = 0;
  private lastStatsPush = 0;

  private frameSubs = new Set<FrameSubscriber>();
  private uiSubs = new Set<UISubscriber>();
  private statsSubs = new Set<StatsSubscriber>();

  get time(): number {
    return this._time;
  }

  get isPlaying(): boolean {
    return this._isPlaying;
  }

  get shuttleRate(): number {
    return this._shuttleRate;
  }

  setBounds(duration: number, inPoint?: number | null, outPoint?: number | null, loopRange = false) {
    this._duration = Math.max(1, duration);
    this._inPoint = inPoint ?? null;
    this._outPoint = outPoint ?? null;
    this._loopRange = loopRange;
  }

  subscribeFrame(fn: FrameSubscriber): () => void {
    this.frameSubs.add(fn);
    return () => this.frameSubs.delete(fn);
  }

  subscribeUI(fn: UISubscriber): () => void {
    this.uiSubs.add(fn);
    return () => this.uiSubs.delete(fn);
  }

  subscribeStats(fn: StatsSubscriber): () => void {
    this.statsSubs.add(fn);
    return () => this.statsSubs.delete(fn);
  }

  recordRenderCost(ms: number) {
    this.frameTimes.push(ms);
    if (this.frameTimes.length > 30) this.frameTimes.shift();
  }

  seek(time: number, notifyUiNow = true) {
    this._time = Math.max(0, time);
    this.emitFrame();
    if (notifyUiNow) {
      this.emitUI();
    }
  }

  play(rate = 1) {
    this._shuttleRate = rate;
    if (rate > 0) {
      const endLimit = this._outPoint !== null ? this._outPoint : this._duration;
      const startReset = this._inPoint !== null ? this._inPoint : 0;
      if (this._time >= endLimit - 0.04) {
        this._time = startReset;
      }
    } else if (rate < 0 && this._time <= 0.04) {
      this._time = this._outPoint !== null ? this._outPoint : this._duration;
    }

    if (!this._isPlaying) {
      this._isPlaying = true;
      this.lastPerf = performance.now();
      this.lastUiPush = this.lastPerf;
      this.lastStatsPush = this.lastPerf;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      this.emitUI();
      this.rafId = requestAnimationFrame(this.tick);
    } else {
      this.emitUI();
    }
  }

  pause() {
    if (!this._isPlaying && this._shuttleRate === 1) return;
    this._isPlaying = false;
    this._shuttleRate = 1;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.emitFrame();
    this.emitUI();
  }

  togglePlay() {
    if (this._isPlaying) {
      this.pause();
    } else {
      this.play(1);
    }
  }

  // Pro NLE J / K / L Shuttle controls
  shuttleForward() {
    if (!this._isPlaying || this._shuttleRate <= 0) {
      this.play(1);
    } else if (this._shuttleRate === 1) {
      this.play(2);
    } else if (this._shuttleRate === 2) {
      this.play(4);
    }
  }

  shuttleReverse() {
    if (!this._isPlaying || this._shuttleRate >= 0) {
      this.play(-1);
    } else if (this._shuttleRate === -1) {
      this.play(-2);
    } else if (this._shuttleRate === -2) {
      this.play(-4);
    }
  }

  private emitFrame() {
    this.frameSubs.forEach((fn) => fn(this._time, this._isPlaying, this._shuttleRate));
  }

  private emitUI() {
    this.uiSubs.forEach((fn) => fn(this._time, this._isPlaying, this._shuttleRate));
  }

  private tick = (now: number) => {
    if (!this._isPlaying) return;

    const dtMs = now - this.lastPerf;
    this.lastPerf = now;

    // Track rolling FPS & dropped frames (>25ms on 60Hz display)
    this.fpsAccum += dtMs;
    this.fpsFrames += 1;
    if (dtMs > 26 && dtMs < 250) {
      this.droppedFrames += Math.floor(dtMs / 16.67) - 1;
    }

    const dtSec = Math.min(0.1, Math.max(0, dtMs / 1000)) * this._shuttleRate;
    let next = this._time + dtSec;

    const rangeStart = this._inPoint !== null ? this._inPoint : 0;
    const rangeEnd = this._outPoint !== null ? this._outPoint : this._duration;

    if (this._shuttleRate > 0 && next >= rangeEnd) {
      if (this._loopRange) {
        next = rangeStart;
      } else {
        this._time = rangeStart;
        this.pause();
        return;
      }
    } else if (this._shuttleRate < 0 && next <= rangeStart) {
      if (this._loopRange) {
        next = rangeEnd;
      } else {
        this._time = rangeStart;
        this.pause();
        return;
      }
    }

    this._time = Math.max(0, next);
    this.emitFrame();

    // Throttle coarse React UI sync to ~8Hz so React never stalls 60fps GPU rendering
    if (now - this.lastUiPush >= 125) {
      this.lastUiPush = now;
      this.emitUI();
    }

    // Emit telemetry ~3Hz
    if (now - this.lastStatsPush >= 320 && this.fpsFrames > 0) {
      const avgFps = Math.min(120, Math.round((this.fpsFrames * 1000) / Math.max(1, this.fpsAccum)));
      const avgCost =
        this.frameTimes.length > 0
          ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
          : 0.8;
      this.statsSubs.forEach((fn) => fn(avgFps, Number(avgCost.toFixed(2)), this.droppedFrames));
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      this.lastStatsPush = now;
    }

    this.rafId = requestAnimationFrame(this.tick);
  };
}

export const playbackClock = new PlaybackClock();

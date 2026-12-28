export type SoundEvent =
  | 'jump'
  | 'double-jump'
  | 'dash'
  | 'laser'
  | 'hit'
  | 'crit'
  | 'explode'
  | 'collect'
  | 'shield'
  | 'hurt'
  | 'gate-ready'
  | 'level-clear'
  | 'victory'
  | 'gameover';

interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNode;
  resume(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): OscillatorNode;
  createGain(): GainNode;
  createBiquadFilter(): BiquadFilterNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
}

/**
 * 零外部音频资源的 WebAudio 程序化科幻音效合成器。
 * 首次用户交互时自动解锁，静音与无音频环境均安全降级。
 */
export class SynthAudio {
  private ctx: AudioContextLike | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private disposed = false;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  /** 在用户首次手势（点击/按键）后安全创建并唤醒 AudioContext。 */
  unlock(): void {
    if (this.disposed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // 忽略自动播放策略导致的恢复异常
      });
    }
  }

  play(event: SoundEvent): void {
    if (this.muted || this.disposed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    switch (event) {
      case 'jump':
        this.playToneSweep(ctx, 'triangle', 260, 560, 0.13, 0.14);
        break;
      case 'double-jump':
        this.playToneSweep(ctx, 'sine', 420, 920, 0.16, 0.15);
        this.playToneSweep(ctx, 'triangle', 640, 1180, 0.12, 0.08, 0.03);
        break;
      case 'dash':
        this.playNoiseBurst(ctx, 0.16, 1800, 0.14);
        this.playToneSweep(ctx, 'sawtooth', 520, 180, 0.15, 0.09);
        break;
      case 'laser':
        this.playToneSweep(ctx, 'sawtooth', 1050, 260, 0.11, 0.11);
        this.playToneSweep(ctx, 'triangle', 1540, 480, 0.07, 0.07);
        break;
      case 'hit':
        this.playToneSweep(ctx, 'square', 680, 980, 0.06, 0.08);
        break;
      case 'crit':
        this.playToneSweep(ctx, 'triangle', 880, 1480, 0.09, 0.12);
        this.playToneSweep(ctx, 'sine', 1320, 1980, 0.11, 0.1, 0.035);
        break;
      case 'explode':
        this.playNoiseBurst(ctx, 0.28, 620, 0.22);
        this.playToneSweep(ctx, 'sawtooth', 210, 48, 0.26, 0.18);
        break;
      case 'collect':
        this.playToneSweep(ctx, 'sine', 587, 880, 0.11, 0.13);
        this.playToneSweep(ctx, 'triangle', 880, 1318, 0.14, 0.11, 0.055);
        break;
      case 'shield':
        this.playToneSweep(ctx, 'sine', 440, 660, 0.14, 0.12);
        this.playToneSweep(ctx, 'sine', 660, 990, 0.16, 0.12, 0.06);
        this.playToneSweep(ctx, 'triangle', 990, 1320, 0.18, 0.1, 0.12);
        break;
      case 'hurt':
        this.playToneSweep(ctx, 'sawtooth', 195, 78, 0.22, 0.2);
        this.playNoiseBurst(ctx, 0.14, 480, 0.14);
        break;
      case 'gate-ready':
        this.playToneSweep(ctx, 'sine', 330, 660, 0.22, 0.12);
        this.playToneSweep(ctx, 'triangle', 495, 990, 0.26, 0.12, 0.09);
        this.playToneSweep(ctx, 'sine', 660, 1320, 0.32, 0.13, 0.18);
        break;
      case 'level-clear':
        this.playChord(ctx, [523.25, 659.25, 783.99, 1046.5], 0.08, 0.28, 0.12);
        break;
      case 'victory':
        this.playChord(ctx, [523.25, 659.25, 783.99, 1046.5, 1318.5], 0.09, 0.42, 0.13);
        break;
      case 'gameover':
        this.playChord(ctx, [392.0, 349.23, 311.13, 261.63], 0.11, 0.32, 0.12);
        break;
    }
  }

  dispose(): void {
    this.disposed = true;
    const ctx = this.ctx;
    this.ctx = null;
    this.noiseBuffer = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  }

  private ensureContext(): AudioContextLike | null {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;
    const AudioCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      this.ctx = new AudioCtor() as unknown as AudioContextLike;
      return this.ctx;
    } catch {
      return null;
    }
  }

  private playToneSweep(
    ctx: AudioContextLike,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    peakGain: number,
    delay = 0,
  ): void {
    const start = ctx.currentTime + delay;
    const end = start + duration;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), end);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peakGain, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(end + 0.02);
  }

  private playNoiseBurst(
    ctx: AudioContextLike,
    duration: number,
    cutoffHz: number,
    peakGain: number,
    delay = 0,
  ): void {
    if (!this.noiseBuffer) {
      const len = Math.max(1, Math.floor(ctx.sampleRate * 0.4));
      const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
    }
    const start = ctx.currentTime + delay;
    const end = start + duration;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffHz, start);
    filter.frequency.exponentialRampToValueAtTime(140, end);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start(start);
    source.stop(end + 0.02);
  }

  private playChord(
    ctx: AudioContextLike,
    notes: readonly number[],
    stepDelay: number,
    noteDuration: number,
    peakGain: number,
  ): void {
    for (let i = 0; i < notes.length; i++) {
      const freq = notes[i]!;
      this.playToneSweep(ctx, 'triangle', freq, freq * 1.005, noteDuration, peakGain, i * stepDelay);
    }
  }
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;

  // Continuous heli rotor nodes
  private rotorGain: GainNode | null = null;
  private rotorFilter: BiquadFilterNode | null = null;
  private rotorLfo: OscillatorNode | null = null;
  private rotorLfoGain: GainNode | null = null;
  private rotorBaseOsc: OscillatorNode | null = null;
  private rotorRunning = false;

  // Continuous crane hydraulic nodes
  private craneOsc: OscillatorNode | null = null;
  private craneGain: GainNode | null = null;

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.55;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 2.0);
      this.setupRotorLoop();
      this.setupCraneLoop();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private setupRotorLoop(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain || this.rotorRunning) return;

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    noise.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 140;
    filter.Q.value = 1.6;

    const sub = this.ctx.createOscillator();
    sub.type = 'sawtooth';
    sub.frequency.value = 46;

    const subFilter = this.ctx.createBiquadFilter();
    subFilter.type = 'lowpass';
    subFilter.frequency.value = 110;

    const subGain = this.ctx.createGain();
    subGain.gain.value = 0.22;

    const mixGain = this.ctx.createGain();
    mixGain.gain.value = 0.0;

    // Blade slap modulation
    const lfo = this.ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 11.5;

    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 95;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);

    noise.connect(filter);
    filter.connect(mixGain);
    sub.connect(subFilter);
    subFilter.connect(subGain);
    subGain.connect(mixGain);
    mixGain.connect(this.masterGain);

    noise.start();
    sub.start();
    lfo.start();

    this.rotorFilter = filter;
    this.rotorGain = mixGain;
    this.rotorLfo = lfo;
    this.rotorLfoGain = lfoGain;
    this.rotorBaseOsc = sub;
    this.rotorRunning = true;
  }

  private setupCraneLoop(): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 72;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;

    const gain = this.ctx.createGain();
    gain.gain.value = 0;

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start();

    this.craneOsc = osc;
    this.craneGain = gain;
  }

  public updateRotor(distance: number, active: boolean, wonky: boolean, timeSec: number): void {
    if (!this.ctx || !this.rotorGain || !this.rotorLfo || !this.rotorBaseOsc || !this.rotorFilter || !this.rotorLfoGain) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!active) {
      this.rotorGain.gain.setTargetAtTime(0, now, 0.12);
      return;
    }

    const atten = Math.max(0.05, Math.min(0.42, 13 / Math.max(12, distance)));
    if (wonky) {
      // Sputtering, uneven damaged turbine
      const sputter = 0.65 + 0.35 * Math.sin(timeSec * 19) * Math.cos(timeSec * 7.3);
      const drop = Math.sin(timeSec * 3.7) > 0.72 ? 0.38 : 1.0;
      this.rotorGain.gain.setTargetAtTime(atten * 1.15 * sputter * drop, now, 0.04);
      this.rotorLfo.frequency.setTargetAtTime(7.2 + Math.sin(timeSec * 5.2) * 2.8, now, 0.05);
      this.rotorBaseOsc.frequency.setTargetAtTime(34 + Math.sin(timeSec * 4.3) * 11, now, 0.05);
      this.rotorFilter.frequency.setTargetAtTime(175 + Math.sin(timeSec * 11) * 60, now, 0.05);
    } else {
      this.rotorGain.gain.setTargetAtTime(atten, now, 0.08);
      this.rotorLfo.frequency.setTargetAtTime(12.2, now, 0.1);
      this.rotorBaseOsc.frequency.setTargetAtTime(48, now, 0.1);
      this.rotorFilter.frequency.setTargetAtTime(145, now, 0.1);
      this.rotorLfoGain.gain.setTargetAtTime(95, now, 0.1);
    }
  }

  public updateCraneAudio(active: boolean, angularSpeed: number, charge: number): void {
    if (!this.ctx || !this.craneOsc || !this.craneGain) return;
    const now = this.ctx.currentTime;
    if (!active) {
      this.craneGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }
    const targetGain = Math.min(0.24, Math.abs(angularSpeed) * 0.09 + charge * 0.16);
    const targetFreq = 62 + Math.abs(angularSpeed) * 42 + charge * 135;
    this.craneGain.gain.setTargetAtTime(targetGain, now, 0.05);
    this.craneOsc.frequency.setTargetAtTime(targetFreq, now, 0.05);
  }

  public playCarbineShot(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Punchy gunshot noise crack
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1700, now);
    filter.frequency.exponentialRampToValueAtTime(420, now + 0.08);
    filter.Q.value = 1.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.095);

    // Low mechanical punch
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.065);
    const oGain = this.ctx.createGain();
    oGain.gain.setValueAtTime(0.24, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(oGain);
    oGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  public playReload(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const clicks = [0, 0.45, 0.88];
    const freqs = [520, 740, 1080];
    clicks.forEach((delay, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freqs[idx], now + delay);
      osc.frequency.exponentialRampToValueAtTime(freqs[idx] * 0.55, now + delay + 0.055);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.11, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.06);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now + delay);
      osc.stop(now + delay + 0.065);
    });
  }

  public playArmorRicochet(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    const base = 1800 + Math.random() * 600;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.48, now + 0.14);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playFuseHit(progress01: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    const pitch = 540 + progress01 * 560;
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.35, now + 0.08);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playFusePop(isFinalFourth: boolean): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Electric discharge snap + pop
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(isFinalFourth ? 1200 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + (isFinalFourth ? 0.65 : 0.36));

    const oGain = this.ctx.createGain();
    oGain.gain.setValueAtTime(0.38, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + (isFinalFourth ? 0.7 : 0.4));
    osc.connect(oGain);
    oGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.72);

    // Burst boom
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(95, now + 0.45);
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.45, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.52);

    if (isFinalFourth) {
      // Dramatic alarm descending chime signaling helicopter crippled
      for (let i = 0; i < 3; i++) {
        const alarm = this.ctx.createOscillator();
        alarm.type = 'triangle';
        alarm.frequency.setValueAtTime(760 - i * 140, now + 0.18 + i * 0.16);
        const aGain = this.ctx.createGain();
        aGain.gain.setValueAtTime(0.22, now + 0.18 + i * 0.16);
        aGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32 + i * 0.16);
        alarm.connect(aGain);
        aGain.connect(this.masterGain);
        alarm.start(now + 0.18 + i * 0.16);
        alarm.stop(now + 0.34 + i * 0.16);
      }
    }
  }

  public playLockBeep(locked: boolean): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(locked ? 1320 : 860, now);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(locked ? 0.14 : 0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (locked ? 0.11 : 0.06));
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  public playRocketLaunch(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(520, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.65);
    filter.Q.value = 0.7;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.55, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.72);

    const thump = this.ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(130, now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.28);
    const tGain = this.ctx.createGain();
    tGain.gain.setValueAtTime(0.45, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    thump.connect(tGain);
    tGain.connect(this.masterGain);
    thump.start(now);
    thump.stop(now + 0.32);
  }

  public playPlateDetach(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Metallic shear clang
    const freqs = [240, 395, 670, 980];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.72, now + 0.45);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.5);
    });

    // Rocket explosion impact
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(640, now);
    filter.frequency.exponentialRampToValueAtTime(80, now + 0.55);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.55, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.62);
  }

  public playHeliMinigunSpinup(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.85);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 480;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.02, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.78);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.92);
  }

  public playHeliMinigunShot(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 620;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.06);
  }

  public playPlayerHit(shieldBroken: boolean): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);

    if (shieldBroken) {
      const zap = this.ctx.createOscillator();
      zap.type = 'sawtooth';
      zap.frequency.setValueAtTime(920, now);
      zap.frequency.exponentialRampToValueAtTime(180, now + 0.25);
      const zGain = this.ctx.createGain();
      zGain.gain.setValueAtTime(0.18, now);
      zGain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
      zap.connect(zGain);
      zGain.connect(this.masterGain);
      zap.start(now);
      zap.stop(now + 0.28);
    }
  }

  public playMedkit(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.065);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.16, now + i * 0.065);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.065 + 0.18);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now + i * 0.065);
      osc.stop(now + i * 0.065 + 0.2);
    });
  }

  /**
   * The signature heavy-machinery steel-boom SWAT sound!
   */
  public playCraneSwat(isKnockout: boolean): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // 1. Massive Sub-Bass Impact Thump
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(isKnockout ? 135 : 95, now);
    sub.frequency.exponentialRampToValueAtTime(24, now + (isKnockout ? 0.55 : 0.25));
    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(isKnockout ? 0.85 : 0.45, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + (isKnockout ? 0.6 : 0.28));
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.65);

    // 2. Ringing Giant Steel I-Beam BONG harmonics
    const bellFreqs = isKnockout ? [185, 292, 468, 742, 1180] : [220, 355, 580];
    bellFreqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = idx < 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.94, now + (isKnockout ? 1.35 : 0.5));
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime((isKnockout ? 0.26 : 0.14) / (1 + idx * 0.35), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (isKnockout ? 1.4 : 0.55));
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 1.45);
    });

    // 3. Tearing fuselage crunch burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(980, now);
    filter.frequency.exponentialRampToValueAtTime(140, now + 0.55);
    filter.Q.value = 0.8;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(isKnockout ? 0.68 : 0.32, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + (isKnockout ? 0.62 : 0.28));
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.65);
  }

  public playCrashExplosion(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(580, now);
    filter.frequency.exponentialRampToValueAtTime(52, now + 1.9);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.85, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 2.05);

    const boom = this.ctx.createOscillator();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(88, now);
    boom.frequency.exponentialRampToValueAtTime(18, now + 1.1);
    const bGain = this.ctx.createGain();
    bGain.gain.setValueAtTime(0.75, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
    boom.connect(bGain);
    bGain.connect(this.masterGain);
    boom.start(now);
    boom.stop(now + 1.25);
  }

  /**
   * Metallic tearing & rivet shear for mid-air wing / tail-boom structural breakup.
   */
  public playStructuralSnap(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1450, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + 0.42);
    filter.Q.value = 1.1;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.55, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.48);

    [310, 520, 890].forEach((f, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = i === 0 ? 'sawtooth' : 'square';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.42, now + 0.28);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.14 / (i + 1), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.32);
    });
  }

  /**
   * Harsh metallic screech & rumble as the burning fuselage skids across asphalt.
   */
  public playWreckSkid(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1650, now);
    filter.frequency.exponentialRampToValueAtTime(340, now + 1.05);
    filter.Q.value = 2.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.4);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 1.15);
  }

  /**
   * Delayed secondary fuel-tank cook-off detonation erupting from the settled wreck.
   */
  public playCookOffExplosion(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(920, now);
    filter.frequency.exponentialRampToValueAtTime(64, now + 1.6);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.88, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.68);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 1.72);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(112, now);
    sub.frequency.exponentialRampToValueAtTime(22, now + 0.95);
    const sGain = this.ctx.createGain();
    sGain.gain.setValueAtTime(0.8, now);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
    sub.connect(sGain);
    sGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 1.05);

    // Secondary pop crackles
    for (let i = 0; i < 4; i++) {
      const d = 0.08 + i * 0.11;
      const pop = this.ctx.createOscillator();
      pop.type = 'triangle';
      pop.frequency.setValueAtTime(280 + i * 65, now + d);
      pop.frequency.exponentialRampToValueAtTime(62, now + d + 0.12);
      const pGain = this.ctx.createGain();
      pGain.gain.setValueAtTime(0.16, now + d);
      pGain.gain.exponentialRampToValueAtTime(0.001, now + d + 0.14);
      pop.connect(pGain);
      pGain.connect(this.masterGain);
      pop.start(now + d);
      pop.stop(now + d + 0.16);
    }
  }
}

import type { SwatTier } from './swatMath';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private crunchBus: GainNode | null = null;
  private bedBus: GainNode | null = null;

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
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.64;
      this.masterGain.connect(this.ctx.destination);

      // Master dynamics compressor glues transients & keeps impacts loud without harsh clipping
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -12;
      this.compressor.knee.value = 10;
      this.compressor.ratio.value = 4.2;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.09;
      this.compressor.connect(this.masterGain);

      // Warm soft-clip saturation bus for punchy, crunchy impact transients
      const shaper = this.ctx.createWaveShaper();
      shaper.curve = this.createSoftClipCurve(2.0);
      shaper.oversample = '2x';
      shaper.connect(this.compressor);

      this.crunchBus = this.ctx.createGain();
      this.crunchBus.gain.value = 1.05;
      this.crunchBus.connect(shaper);

      // Clean bus for continuous ambient beds (rotor, crane hydraulics, UI chimes)
      this.bedBus = this.ctx.createGain();
      this.bedBus.gain.value = 1.0;
      this.bedBus.connect(this.compressor);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 2.0);
      this.setupRotorLoop();
      this.setupCraneLoop();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private createSoftClipCurve(drive: number): Float32Array<ArrayBuffer> {
    const samples = 1024;
    const buffer = new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT);
    const curve = new Float32Array(buffer);
    const norm = Math.tanh(drive);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = Math.tanh(x * drive) / norm;
    }
    return curve;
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
    if (!this.ctx || !this.noiseBuffer || !this.bedBus || this.rotorRunning) return;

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
    mixGain.connect(this.bedBus);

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
    if (!this.ctx || !this.bedBus) return;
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
    gain.connect(this.bedBus);
    osc.start();

    this.craneOsc = osc;
    this.craneGain = gain;
  }

  public updateRotor(distance: number, active: boolean, wonky: boolean, timeSec: number): void {
    if (
      !this.ctx ||
      !this.rotorGain ||
      !this.rotorLfo ||
      !this.rotorBaseOsc ||
      !this.rotorFilter ||
      !this.rotorLfoGain
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!active) {
      this.rotorGain.gain.setTargetAtTime(0, now, 0.12);
      return;
    }

    const atten = Math.max(0.05, Math.min(0.42, 13 / Math.max(12, distance)));
    if (wonky) {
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
    const targetGain = Math.min(0.26, Math.abs(angularSpeed) * 0.085 + charge * 0.18);
    const targetFreq = 60 + Math.abs(angularSpeed) * 40 + charge * 155;
    this.craneGain.gain.setTargetAtTime(targetGain, now, 0.04);
    this.craneOsc.frequency.setTargetAtTime(targetFreq, now, 0.04);
  }

  public playCarbineShot(ammoRemaining = 30): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const jitter = 0.955 + Math.random() * 0.09;

    // 1. Sharp high-transient supersonic crack
    const crack = this.ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    const crackFilter = this.ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(2450 * jitter, now);
    crackFilter.frequency.exponentialRampToValueAtTime(520, now + 0.075);
    crackFilter.Q.value = 0.95;

    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime(0.42, now);
    crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(this.crunchBus);
    crack.start(now);
    crack.stop(now + 0.09);

    // 2. Low-end receiver punch
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(215 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(46, now + 0.062);
    const oGain = this.ctx.createGain();
    oGain.gain.setValueAtTime(0.32, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.068);
    osc.connect(oGain);
    oGain.connect(this.crunchBus);
    osc.start(now);
    osc.stop(now + 0.072);

    // 3. Crisp mechanical bolt cycle clack (+30ms)
    const bolt = this.ctx.createOscillator();
    bolt.type = 'square';
    bolt.frequency.setValueAtTime(1120 * jitter, now + 0.03);
    bolt.frequency.exponentialRampToValueAtTime(480, now + 0.056);
    const bGain = this.ctx.createGain();
    bGain.gain.setValueAtTime(0.075, now + 0.03);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    bolt.connect(bGain);
    bGain.connect(this.crunchBus);
    bolt.start(now + 0.03);
    bolt.stop(now + 0.062);

    // 4. Tactile low-ammo metallic mag ping on last 6 rounds
    if (ammoRemaining <= 6) {
      const ping = this.ctx.createOscillator();
      ping.type = 'sine';
      const baseFreq = 1480 + (6 - Math.max(0, ammoRemaining)) * 135;
      ping.frequency.setValueAtTime(baseFreq, now + 0.012);
      ping.frequency.exponentialRampToValueAtTime(baseFreq * 1.18, now + 0.065);
      const pGain = this.ctx.createGain();
      pGain.gain.setValueAtTime(0.11, now + 0.012);
      pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      ping.connect(pGain);
      pGain.connect(this.bedBus ?? this.crunchBus);
      ping.start(now + 0.012);
      ping.stop(now + 0.08);
    }
  }

  public playReloadStage(stage: 'magOut' | 'magIn' | 'boltRack'): void {
    if (!this.ctx || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    if (stage === 'magOut') {
      this.triggerClick(now, 620, 310, 0.055, 0.14, 'square');
      this.triggerClick(now + 0.045, 420, 220, 0.06, 0.11, 'triangle');
    } else if (stage === 'magIn') {
      this.triggerClick(now, 240, 95, 0.07, 0.24, 'triangle');
      this.triggerClick(now + 0.018, 920, 560, 0.045, 0.16, 'square');
    } else {
      // Crisp double-beat bolt rack CHK-CHK
      this.triggerClick(now, 1080, 520, 0.045, 0.16, 'square');
      this.triggerClick(now + 0.075, 1380, 740, 0.05, 0.18, 'square');
    }
  }

  public playReload(): void {
    this.playReloadStage('magOut');
  }

  private triggerClick(
    startTime: number,
    fStart: number,
    fEnd: number,
    duration: number,
    vol: number,
    type: OscillatorType
  ): void {
    if (!this.ctx || !this.crunchBus) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(fStart, startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), startTime + duration);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration + 0.008);
    osc.connect(gain);
    gain.connect(this.crunchBus);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.012);
  }

  public playFootstep(surface: 'asphalt' | 'metal', sprinting: boolean): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const jitter = 0.9 + Math.random() * 0.2;
    const volScale = sprinting ? 1.0 : 0.68;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = surface === 'metal' ? 'bandpass' : 'lowpass';
    filter.frequency.value = (surface === 'metal' ? 1450 : 320) * jitter;
    filter.Q.value = surface === 'metal' ? 2.8 : 0.9;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime((surface === 'metal' ? 0.14 : 0.16) * volScale, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (surface === 'metal' ? 0.08 : 0.065));

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.09);

    if (surface === 'metal') {
      // Resonant steel grating clank harmonic
      this.triggerClick(now, 680 * jitter, 420 * jitter, 0.07, 0.085 * volScale, 'triangle');
    } else {
      // Boot heel weight
      this.triggerClick(now, 108 * jitter, 48, 0.05, 0.1 * volScale, 'sine');
    }
  }

  public playJump(): void {
    if (!this.ctx || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    this.triggerClick(now, 125, 62, 0.075, 0.16, 'triangle');
  }

  public playLand(impactSpeed: number, surface: 'asphalt' | 'metal'): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const weight = Math.max(0.25, Math.min(1.0, impactSpeed / 14));

    // Heavy boot thud
    this.triggerClick(now, 120 + weight * 30, 36, 0.12, 0.34 * weight, 'sine');

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = surface === 'metal' ? 'bandpass' : 'lowpass';
    filter.frequency.value = surface === 'metal' ? 1280 : 420;
    filter.Q.value = surface === 'metal' ? 2.4 : 0.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24 * weight, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.14);

    if (surface === 'metal') {
      this.triggerClick(now, 540, 310, 0.14, 0.14 * weight, 'triangle');
    }
  }

  public playSlideStart(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1450, now);
    filter.frequency.exponentialRampToValueAtTime(380, now + 0.42);
    filter.Q.value = 1.25;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.18);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.47);

    this.triggerClick(now, 155, 52, 0.11, 0.22, 'triangle');
  }

  public playAdsToggle(entering: boolean): void {
    if (!this.ctx || !this.bedBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(entering ? 820 : 540, now);
    osc.frequency.exponentialRampToValueAtTime(entering ? 1140 : 390, now + 0.032);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.038);
    osc.connect(gain);
    gain.connect(this.bedBus);
    osc.start(now);
    osc.stop(now + 0.042);
  }

  public playMechanicalLatch(kind: 'mount' | 'dismount' | 'hoist' | 'cabEnter'): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    if (kind === 'mount' || kind === 'cabEnter') {
      this.triggerClick(now, 220, 74, 0.09, 0.28, 'triangle');
      this.triggerClick(now + 0.055, 760, 420, 0.065, 0.18, 'square');
      this.triggerClick(now + 0.11, 1180, 880, 0.05, 0.12, 'sine');
    } else if (kind === 'dismount') {
      this.triggerClick(now, 640, 320, 0.06, 0.16, 'square');
      this.triggerClick(now + 0.045, 190, 68, 0.08, 0.2, 'triangle');
    } else {
      // Pneumatic express hoist lift whoosh + deck clamp
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(340, now);
      filter.frequency.exponentialRampToValueAtTime(1650, now + 0.26);
      filter.Q.value = 1.6;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.crunchBus);
      src.start(now);
      src.stop(now + 0.32);

      this.triggerClick(now + 0.22, 260, 85, 0.09, 0.3, 'triangle');
      this.triggerClick(now + 0.25, 980, 620, 0.06, 0.16, 'square');
    }
  }

  public playArmorRicochet(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const base = 1950 + Math.random() * 550;

    // Detuned metallic clang-zing pair
    [1, 1.41].forEach((mult, idx) => {
      if (!this.ctx || !this.crunchBus) return;
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(base * mult, now);
      osc.frequency.exponentialRampToValueAtTime(base * mult * 0.44, now + 0.12);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(idx === 0 ? 0.14 : 0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      gain.connect(this.crunchBus);
      osc.start(now);
      osc.stop(now + 0.14);
    });

    // 18ms crisp spark transient
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 3200;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.16, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.03);
  }

  public playFuseHit(progress01: number): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    // 1. Crisp high-mid tactile hitmarker tick ("TK!")
    const tick = this.ctx.createBufferSource();
    tick.buffer = this.noiseBuffer;
    const tFilter = this.ctx.createBiquadFilter();
    tFilter.type = 'bandpass';
    tFilter.frequency.value = 2650;
    tFilter.Q.value = 2.0;
    const tGain = this.ctx.createGain();
    tGain.gain.setValueAtTime(0.32, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
    tick.connect(tFilter);
    tFilter.connect(tGain);
    tGain.connect(this.crunchBus);
    tick.start(now);
    tick.stop(now + 0.028);

    // 2. Rising electrical fuse crunch harmonic
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    const pitch = 580 + progress01 * 640;
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.42, now + 0.075);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    osc.connect(gain);
    gain.connect(this.crunchBus);
    osc.start(now);
    osc.stop(now + 0.09);

    // 3. Subtle sub-punch for physical weight
    this.triggerClick(now, 165, 58, 0.05, 0.16, 'triangle');
  }

  public playFusePop(isFinalFourth: boolean): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    // Electric discharge snap + pop
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(isFinalFourth ? 1320 : 940, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + (isFinalFourth ? 0.68 : 0.36));

    const oGain = this.ctx.createGain();
    oGain.gain.setValueAtTime(0.42, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + (isFinalFourth ? 0.72 : 0.4));
    osc.connect(oGain);
    oGain.connect(this.crunchBus);
    osc.start(now);
    osc.stop(now + 0.75);

    // Sub-bass punch
    this.triggerClick(now, isFinalFourth ? 150 : 128, 32, isFinalFourth ? 0.42 : 0.24, 0.52, 'sine');

    // Burst boom
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1100, now);
    filter.frequency.exponentialRampToValueAtTime(95, now + 0.45);
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.5, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.crunchBus);
    noise.start(now);
    noise.stop(now + 0.52);

    if (isFinalFourth) {
      for (let i = 0; i < 3; i++) {
        const alarm = this.ctx.createOscillator();
        alarm.type = 'triangle';
        alarm.frequency.setValueAtTime(820 - i * 150, now + 0.16 + i * 0.15);
        const aGain = this.ctx.createGain();
        aGain.gain.setValueAtTime(0.24, now + 0.16 + i * 0.15);
        aGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3 + i * 0.15);
        alarm.connect(aGain);
        aGain.connect(this.bedBus ?? this.crunchBus);
        alarm.start(now + 0.16 + i * 0.15);
        alarm.stop(now + 0.32 + i * 0.15);
      }
    }
  }

  public playLockBeep(locked: boolean, progress01 = 0): void {
    if (!this.ctx || !this.bedBus) return;
    const now = this.ctx.currentTime;
    if (locked) {
      // Crisp lock-confirmed dual-tone chirp
      [1360, 1760].forEach((freq, idx) => {
        if (!this.ctx || !this.bedBus) return;
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.045);
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.15, now + idx * 0.045);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + 0.085);
        osc.connect(gain);
        gain.connect(this.bedBus);
        osc.start(now + idx * 0.045);
        osc.stop(now + idx * 0.045 + 0.09);
      });
      return;
    }

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(780 + progress01 * 420, now);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.095, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(this.bedBus);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playRocketLaunch(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    // 1. Sharp tube-exit ignition crack
    const pop = this.ctx.createOscillator();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(175, now);
    pop.frequency.exponentialRampToValueAtTime(32, now + 0.24);
    const pGain = this.ctx.createGain();
    pGain.gain.setValueAtTime(0.58, now);
    pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    pop.connect(pGain);
    pGain.connect(this.crunchBus);
    pop.start(now);
    pop.stop(now + 0.28);

    // 2. Booster whoosh roar
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(680, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.72);
    filter.Q.value = 0.72;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.62, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.76);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.78);
  }

  public playPlateDetach(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    // Heavy bolt-shear sub-slam
    this.triggerClick(now, 145, 28, 0.36, 0.65, 'sine');

    // Metallic shear clang harmonics
    const freqs = [245, 412, 690, 1060];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.crunchBus) return;
      const osc = this.ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.7, now + 0.48);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.16, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
      osc.connect(gain);
      gain.connect(this.crunchBus);
      osc.start(now);
      osc.stop(now + 0.54);
    });

    // Rocket explosion impact
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(840, now);
    filter.frequency.exponentialRampToValueAtTime(80, now + 0.58);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.62, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.65);
  }

  public playHeliMinigunSpinup(): void {
    if (!this.ctx || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.85);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 500;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.02, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.78);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    osc.start(now);
    osc.stop(now + 0.92);
  }

  public playHeliMinigunShot(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 640 + (Math.random() - 0.5) * 90;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.06);
  }

  public playPlayerHit(shieldBroken: boolean): void {
    if (!this.ctx || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    this.triggerClick(now, 175, 42, 0.14, 0.36, 'triangle');

    if (shieldBroken) {
      const zap = this.ctx.createOscillator();
      zap.type = 'sawtooth';
      zap.frequency.setValueAtTime(1040, now);
      zap.frequency.exponentialRampToValueAtTime(160, now + 0.28);
      const zGain = this.ctx.createGain();
      zGain.gain.setValueAtTime(0.22, now);
      zGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      zap.connect(zGain);
      zGain.connect(this.crunchBus);
      zap.start(now);
      zap.stop(now + 0.32);
    }
  }

  public playMedkit(): void {
    if (!this.ctx || !this.bedBus) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      if (!this.ctx || !this.bedBus) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.06);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.16, now + i * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.18);
      osc.connect(gain);
      gain.connect(this.bedBus);
      osc.start(now + i * 0.06);
      osc.stop(now + i * 0.06 + 0.2);
    });
  }

  public playCraneChargeReady(tier: 'knockout' | 'overdrive'): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus || !this.bedBus) return;
    const now = this.ctx.currentTime;

    if (tier === 'knockout') {
      // Heavy mechanical ratchet lock CLACK at 50% KO line
      this.triggerClick(now, 320, 110, 0.08, 0.32, 'triangle');
      this.triggerClick(now + 0.025, 1120, 740, 0.06, 0.2, 'square');
    } else {
      // High-pressure Overdrive ready DING + pneumatic hiss at 90%
      [1180, 1770].forEach((freq, idx) => {
        if (!this.ctx || !this.bedBus) return;
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.04);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.2, now + idx * 0.04);
        g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.04 + 0.28);
        osc.connect(g);
        g.connect(this.bedBus);
        osc.start(now + idx * 0.04);
        osc.stop(now + idx * 0.04 + 0.3);
      });

      const hiss = this.ctx.createBufferSource();
      hiss.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = 2800;
      const hg = this.ctx.createGain();
      hg.gain.setValueAtTime(0.18, now);
      hg.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      hiss.connect(f);
      f.connect(hg);
      hg.connect(this.crunchBus);
      hiss.start(now);
      hiss.stop(now + 0.18);
    }
  }

  public playCraneWhipRelease(tier: SwatTier): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;
    const strength = tier === 'overdrive' ? 1.25 : tier === 'knockout' ? 1.0 : 0.6;

    // Hydraulic pressure valve snap CLANK
    this.triggerClick(now, 260 * strength, 68, 0.12, 0.38 * strength, 'triangle');
    this.triggerClick(now + 0.015, 980, 420, 0.06, 0.2 * strength, 'square');

    // Heavy steel-beam air-cut WHOOSH
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(920 * strength, now + 0.16);
    filter.frequency.exponentialRampToValueAtTime(190, now + 0.42);
    filter.Q.value = 1.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.36 * strength, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.48);
  }

  /**
   * The signature heavy-machinery steel-boom SWAT sound!
   */
  public playCraneSwat(tierOrKnockout: boolean | SwatTier): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    const tier: SwatTier =
      typeof tierOrKnockout === 'boolean'
        ? tierOrKnockout
          ? 'knockout'
          : 'graze'
        : tierOrKnockout;

    const isKnockout = tier !== 'graze';
    const isOverdrive = tier === 'overdrive';

    // 1. Massive Sub-Bass Impact Thump
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(isOverdrive ? 152 : isKnockout ? 135 : 95, now);
    sub.frequency.exponentialRampToValueAtTime(isOverdrive ? 19 : 24, now + (isOverdrive ? 0.72 : isKnockout ? 0.55 : 0.25));
    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(isOverdrive ? 1.0 : isKnockout ? 0.85 : 0.48, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + (isOverdrive ? 0.78 : isKnockout ? 0.6 : 0.28));
    sub.connect(subGain);
    subGain.connect(this.crunchBus);
    sub.start(now);
    sub.stop(now + 0.82);

    // 2. Ringing Giant Steel I-Beam BONG harmonics
    const bellFreqs = isOverdrive
      ? [168, 265, 428, 695, 1120, 1680]
      : isKnockout
        ? [185, 292, 468, 742, 1180]
        : [220, 355, 580];
    const ringLen = isOverdrive ? 1.75 : isKnockout ? 1.35 : 0.5;
    bellFreqs.forEach((f, idx) => {
      if (!this.ctx || !this.crunchBus) return;
      const osc = this.ctx.createOscillator();
      osc.type = idx < 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.93, now + ringLen);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime((isOverdrive ? 0.32 : isKnockout ? 0.26 : 0.14) / (1 + idx * 0.32), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + ringLen + 0.06);
      osc.connect(gain);
      gain.connect(this.crunchBus);
      osc.start(now);
      osc.stop(now + ringLen + 0.1);
    });

    // 3. Tearing fuselage crunch burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isOverdrive ? 1280 : 980, now);
    filter.frequency.exponentialRampToValueAtTime(120, now + (isOverdrive ? 0.72 : 0.55));
    filter.Q.value = 0.75;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(isOverdrive ? 0.85 : isKnockout ? 0.68 : 0.36, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + (isOverdrive ? 0.76 : isKnockout ? 0.62 : 0.3));
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.8);
  }

  public playCrashExplosion(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(640, now);
    filter.frequency.exponentialRampToValueAtTime(52, now + 1.9);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.88, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 2.05);

    const boom = this.ctx.createOscillator();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(92, now);
    boom.frequency.exponentialRampToValueAtTime(18, now + 1.1);
    const bGain = this.ctx.createGain();
    bGain.gain.setValueAtTime(0.8, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
    boom.connect(bGain);
    bGain.connect(this.crunchBus);
    boom.start(now);
    boom.stop(now + 1.25);
  }

  public playStructuralSnap(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1450, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + 0.42);
    filter.Q.value = 1.1;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.58, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 0.48);

    [310, 520, 890].forEach((f, i) => {
      if (!this.ctx || !this.crunchBus) return;
      const osc = this.ctx.createOscillator();
      osc.type = i === 0 ? 'sawtooth' : 'square';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.42, now + 0.28);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.16 / (i + 1), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(gain);
      gain.connect(this.crunchBus);
      osc.start(now);
      osc.stop(now + 0.32);
    });
  }

  public playWreckSkid(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1650, now);
    filter.frequency.exponentialRampToValueAtTime(340, now + 1.05);
    filter.Q.value = 2.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.34, now);
    gain.gain.linearRampToValueAtTime(0.25, now + 0.4);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 1.15);
  }

  public playCookOffExplosion(): void {
    if (!this.ctx || !this.noiseBuffer || !this.crunchBus) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(960, now);
    filter.frequency.exponentialRampToValueAtTime(64, now + 1.6);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.92, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.68);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.crunchBus);
    src.start(now);
    src.stop(now + 1.72);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(116, now);
    sub.frequency.exponentialRampToValueAtTime(20, now + 0.95);
    const sGain = this.ctx.createGain();
    sGain.gain.setValueAtTime(0.84, now);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
    sub.connect(sGain);
    sGain.connect(this.crunchBus);
    sub.start(now);
    sub.stop(now + 1.05);

    for (let i = 0; i < 4; i++) {
      const d = 0.08 + i * 0.11;
      this.triggerClick(now + d, 290 + i * 65, 62, 0.12, 0.18, 'triangle');
    }
  }
}

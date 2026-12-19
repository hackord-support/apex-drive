/**
 * Zero-asset procedural Web Audio synthesizer for twin-turbo V8 engine rumble,
 * pitch scaling with RPM, tire screech, dual-tone car horn, and reverse chime.
 */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private gainNode: GainNode | null = null;
  private filterNode: BiquadFilterNode | null = null;

  private screechGain: GainNode | null = null;

  // Dual-tone car horn oscillators (local player)
  private hornOscA: OscillatorNode | null = null;
  private hornOscB: OscillatorNode | null = null;
  private hornGain: GainNode | null = null;
  private hornOn = false;

  // Remote player horn oscillator
  private remoteHornOscA: OscillatorNode | null = null;
  private remoteHornOscB: OscillatorNode | null = null;
  private remoteHornGain: GainNode | null = null;

  private muted = false;
  private initialized = false;
  private lastReverseBeep = 0;

  public init(): void {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') {
        this.ctx.resume().catch(() => undefined);
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.oscPrimary = this.ctx.createOscillator();
    this.oscSub = this.ctx.createOscillator();
    this.filterNode = this.ctx.createBiquadFilter();
    this.gainNode = this.ctx.createGain();

    this.oscPrimary.type = 'sawtooth';
    this.oscPrimary.frequency.value = 48;

    this.oscSub.type = 'triangle';
    this.oscSub.frequency.value = 24;

    this.filterNode.type = 'lowpass';
    this.filterNode.frequency.value = 220;
    this.filterNode.Q.value = 2.8;

    this.gainNode.gain.value = this.muted ? 0 : 0.04;

    this.oscPrimary.connect(this.filterNode);
    this.oscSub.connect(this.filterNode);
    this.filterNode.connect(this.gainNode);
    this.gainNode.connect(this.ctx.destination);

    this.oscPrimary.start();
    this.oscSub.start();

    // Tire screech white-noise loop
    const bufferSize = this.ctx.sampleRate;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const out = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      out[i] = Math.random() * 2 - 1;
    }
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;

    const screechFilter = this.ctx.createBiquadFilter();
    screechFilter.type = 'bandpass';
    screechFilter.frequency.value = 1450;
    screechFilter.Q.value = 6;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0;

    noiseSrc.connect(screechFilter);
    screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.ctx.destination);
    noiseSrc.start();

    // Classic harmonized dual-tone car horn (F4/A4-like: 405 Hz + 508 Hz)
    const hornFilter = this.ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.value = 1450;
    hornFilter.Q.value = 1.6;

    this.hornGain = this.ctx.createGain();
    this.hornGain.gain.value = 0;

    this.hornOscA = this.ctx.createOscillator();
    this.hornOscB = this.ctx.createOscillator();
    this.hornOscA.type = 'sawtooth';
    this.hornOscB.type = 'sawtooth';
    this.hornOscA.frequency.value = 405;
    this.hornOscB.frequency.value = 508;

    this.hornOscA.connect(hornFilter);
    this.hornOscB.connect(hornFilter);
    hornFilter.connect(this.hornGain);
    this.hornGain.connect(this.ctx.destination);
    this.hornOscA.start();
    this.hornOscB.start();

    // Remote multiplayer horn channel
    const remoteFilter = this.ctx.createBiquadFilter();
    remoteFilter.type = 'lowpass';
    remoteFilter.frequency.value = 1200;

    this.remoteHornGain = this.ctx.createGain();
    this.remoteHornGain.gain.value = 0;

    this.remoteHornOscA = this.ctx.createOscillator();
    this.remoteHornOscB = this.ctx.createOscillator();
    this.remoteHornOscA.type = 'sawtooth';
    this.remoteHornOscB.type = 'sawtooth';
    this.remoteHornOscA.frequency.value = 430;
    this.remoteHornOscB.frequency.value = 540;

    this.remoteHornOscA.connect(remoteFilter);
    this.remoteHornOscB.connect(remoteFilter);
    remoteFilter.connect(this.remoteHornGain);
    this.remoteHornGain.connect(this.ctx.destination);
    this.remoteHornOscA.start();
    this.remoteHornOscB.start();

    this.initialized = true;
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.gainNode?.gain.setTargetAtTime(mute ? 0 : 0.05, t, 0.05);
    if (mute) {
      this.screechGain?.gain.setTargetAtTime(0, t, 0.04);
      this.hornGain?.gain.setTargetAtTime(0, t, 0.02);
      this.remoteHornGain?.gain.setTargetAtTime(0, t, 0.02);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setHornActive(active: boolean): void {
    this.hornOn = active;
    if (!this.initialized || !this.ctx || !this.hornGain) return;
    const target = active && !this.muted ? 0.14 : 0;
    this.hornGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  public updateRemoteHorn(anyRemoteHonking: boolean, minDistanceMeters: number): void {
    if (!this.initialized || !this.ctx || !this.remoteHornGain) return;
    if (!anyRemoteHonking || this.muted) {
      this.remoteHornGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
      return;
    }
    const attenuation = Math.max(0.08, Math.min(1, 1.8 / (minDistanceMeters + 1.0)));
    this.remoteHornGain.gain.setTargetAtTime(0.11 * attenuation, this.ctx.currentTime, 0.02);
  }

  public update(
    rpmNormalized: number,
    throttle: number,
    isReversing: boolean,
    driftIntensity: number,
    nowMs: number
  ): void {
    if (
      !this.initialized ||
      !this.ctx ||
      !this.oscPrimary ||
      !this.oscSub ||
      !this.filterNode ||
      !this.gainNode
    ) {
      return;
    }

    const t = this.ctx.currentTime;
    if (this.muted) {
      this.gainNode.gain.setTargetAtTime(0, t, 0.04);
      this.screechGain?.gain.setTargetAtTime(0, t, 0.04);
      this.hornGain?.gain.setTargetAtTime(0, t, 0.02);
      return;
    }

    const baseFreq = 44 + rpmNormalized * 155;
    this.oscPrimary.frequency.setTargetAtTime(baseFreq, t, 0.05);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, t, 0.05);
    this.filterNode.frequency.setTargetAtTime(190 + rpmNormalized * 820 + throttle * 260, t, 0.06);

    const targetGain = 0.035 + throttle * 0.05 + rpmNormalized * 0.03;
    this.gainNode.gain.setTargetAtTime(targetGain, t, 0.06);

    if (this.hornGain) {
      this.hornGain.gain.setTargetAtTime(this.hornOn ? 0.14 : 0, t, 0.015);
    }

    if (this.screechGain) {
      const targetScreech = driftIntensity > 0.2 ? (driftIntensity - 0.2) * 0.045 : 0;
      this.screechGain.gain.setTargetAtTime(targetScreech, t, 0.05);
    }

    if (isReversing && nowMs - this.lastReverseBeep > 900) {
      this.lastReverseBeep = nowMs;
      this.playReverseBeep();
    }
  }

  public playCrashThud(intensity: number): void {
    if (!this.initialized || !this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const thudOsc = this.ctx.createOscillator();
    const thudGain = this.ctx.createGain();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(115, t);
    thudOsc.frequency.exponentialRampToValueAtTime(36, t + 0.16);

    const vol = Math.min(0.28, 0.08 + intensity * 0.18);
    thudGain.gain.setValueAtTime(vol, t);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);

    thudOsc.connect(thudGain);
    thudGain.connect(this.ctx.destination);
    thudOsc.start(t);
    thudOsc.stop(t + 0.19);
  }

  private playReverseBeep(): void {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const beepOsc = this.ctx.createOscillator();
    const beepGain = this.ctx.createGain();
    beepOsc.type = 'sine';
    beepOsc.frequency.setValueAtTime(880, t);
    beepGain.gain.setValueAtTime(0.0001, t);
    beepGain.gain.exponentialRampToValueAtTime(0.028, t + 0.02);
    beepGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    beepOsc.connect(beepGain);
    beepGain.connect(this.ctx.destination);
    beepOsc.start(t);
    beepOsc.stop(t + 0.15);
  }
}

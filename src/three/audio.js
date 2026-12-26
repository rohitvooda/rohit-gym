/**
 * Procedural Web Audio synthesizer:
 * - Low 5 AM concrete-room drone (quiet, warm low-pass filtered)
 * - Crisp forged-steel barbell clink synthesized with inharmonic partials
 * Off by default; activates cleanly on user gesture.
 */
export class GymAudio {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.master = null;
    this.droneNodes = null;
  }

  _ensureContext() {
    if (this.ctx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    this.ctx = new AudioCtx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.0;
    this.master.connect(this.ctx.destination);
    return true;
  }

  _startDrone() {
    if (this.droneNodes || !this.ctx) return;

    // Low concrete room sub-hum
    const osc1 = this.ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = 51.5;

    const osc2 = this.ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 103.2;

    const subGain = this.ctx.createGain();
    subGain.gain.value = 0.065;

    const sub2Gain = this.ctx.createGain();
    sub2Gain.gain.value = 0.012;

    // Filtered brown noise for quiet 5 AM ventilation/air
    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.02 * white) / 1.02;
      lastOut = data[i];
      data[i] *= 2.8;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 185;
    filter.Q.value = 0.6;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.value = 0.09;

    osc1.connect(subGain);
    osc2.connect(sub2Gain);
    noise.connect(filter);
    filter.connect(noiseGain);

    subGain.connect(this.master);
    sub2Gain.connect(this.master);
    noiseGain.connect(this.master);

    osc1.start();
    osc2.start();
    noise.start();

    this.droneNodes = { osc1, osc2, noise };
  }

  async toggle() {
    if (!this._ensureContext()) return false;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.enabled = !this.enabled;
    const now = this.ctx.currentTime;

    if (this.enabled) {
      this._startDrone();
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0.45, now, 0.28);
      this.playClink(0.42);
    } else {
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0.0, now, 0.18);
    }
    return this.enabled;
  }

  playClink(strength = 0.35) {
    if (!this.enabled || !this.ctx || !this.master) return;
    const now = this.ctx.currentTime;

    // Steel plate ring partials (inharmonic ratios give genuine cast-iron chime)
    const freqs = [312, 742, 1188, 1935, 2810];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f * (0.985 + Math.random() * 0.03), now);

      const g = this.ctx.createGain();
      const peak = (strength * 0.16) / (idx * 0.72 + 1);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.65 / (idx * 0.4 + 1));

      osc.connect(g);
      g.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.85);
    });

    // Short metallic impact click
    const len = Math.floor(this.ctx.sampleRate * 0.03);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.18));
    }
    const click = this.ctx.createBufferSource();
    click.buffer = buf;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 2400;
    hp.Q.value = 1.8;

    const cg = this.ctx.createGain();
    cg.gain.value = strength * 0.28;

    click.connect(hp);
    hp.connect(cg);
    cg.connect(this.master);
    click.start(now);
  }
}

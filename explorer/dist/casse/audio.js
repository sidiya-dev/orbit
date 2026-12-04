// Tiny synthesized sound effects — no audio files needed.

export class Sfx {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  // Browsers only allow audio after a user gesture; call this from input handlers.
  unlock() {
    if (!this.enabled || !window.AudioContext) return;
    this.ctx ??= new AudioContext();
    if (!this.out) {
      this.out = this.ctx.createGain();
      this.out.gain.value = 0.5;
      this.out.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  tone(freq, { dur = 0.1, type = 'square', vol = 0.06, slide = 0, delay = 0 } = {}) {
    if (!this.enabled || !this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    osc.connect(gain).connect(this.out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  noise(dur = 0.12, vol = 0.08) {
    if (!this.enabled || !this.ctx) return;
    const length = Math.floor(this.ctx.sampleRate * dur);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2;
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    gain.gain.value = vol;
    source.buffer = buffer;
    source.connect(gain).connect(this.out);
    source.start();
  }

  paddle() { this.tone(196, { dur: 0.07, vol: 0.05 }); }
  wall() { this.tone(330, { dur: 0.03, type: 'triangle', vol: 0.03 }); }
  steel() { this.tone(1320, { dur: 0.06, type: 'triangle', vol: 0.05 }); }
  hit() { this.tone(520, { dur: 0.05, vol: 0.04 }); }
  break(chain) {
    const semitone = Math.min(chain, 14);
    this.tone(392 * 2 ** (semitone / 12), { dur: 0.09, vol: 0.05 });
    this.noise(0.08, 0.05);
  }
  boss() { this.tone(110, { dur: 0.18, type: 'sawtooth', vol: 0.07, slide: -40 }); this.noise(0.15, 0.08); }
  powerup() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, { dur: 0.08, vol: 0.045, delay: i * 0.05 })); }
  shield() { this.tone(880, { dur: 0.2, type: 'triangle', vol: 0.06, slide: -400 }); }
  lose() { this.tone(330, { dur: 0.5, type: 'sawtooth', vol: 0.06, slide: -260 }); }
  clear() { [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, { dur: 0.16, type: 'triangle', vol: 0.06, delay: i * 0.08 })); }
  crash() {
    this.noise(1.2, 0.14);
    this.tone(220, { dur: 1.4, type: 'sawtooth', vol: 0.08, slide: -180 });
  }
}

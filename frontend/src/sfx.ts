// Synthesized sound effects (WebAudio, no assets): drill rumble, heartbeat, gold chime, explosion, cash-out.
// Everything runs through one bus: a gentle compressor plus a dark "mine shaft" reverb built once from decaying noise,
// so overlapping hits glue together and every sound echoes like it was made underground.
let ctx: AudioContext | undefined;
let input: GainNode | undefined;
let muted = localStorage.getItem('blinddig.muted') === '1';

function cave(a: AudioContext, seconds = 2.8) {
  const len = Math.ceil(a.sampleRate * seconds);
  const buf = a.createBuffer(2, len, a.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const k = i / len;
      lp += (0.5 - 0.42 * k) * (Math.random() * 2 - 1 - lp);
      // early slap-back from the tunnel walls, then a long dark tail
      const slap = Math.abs(i - a.sampleRate * (0.09 + ch * 0.013)) < 300 ? 0.6 : 0;
      d[i] = (lp + slap * (Math.random() - 0.5)) * (1 - k) ** 3;
    }
  }
  return buf;
}

const ac = () => {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 3;
    comp.attack.value = 0.004;
    comp.release.value = 0.25;
    comp.connect(ctx.destination);
    input = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.value = 0.85;
    const wet = ctx.createGain();
    wet.gain.value = 0.32;
    const verb = ctx.createConvolver();
    verb.buffer = cave(ctx);
    input.connect(dry).connect(comp);
    input.connect(verb).connect(wet).connect(comp);
  }
  return ctx;
};
const out = () => (ac(), input!);

export const setMuted = (m: boolean) => {
  muted = m;
  localStorage.setItem('blinddig.muted', m ? '1' : '0');
  if (m) {
    stopLoop();
    stopAmbience();
  }
};
export const isMuted = () => muted;

function noise(seconds: number) {
  const a = ac();
  const buf = a.createBuffer(1, Math.floor(a.sampleRate * seconds), a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource();
  src.buffer = buf;
  return src;
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', gain = 0.2, slideTo?: number) {
  const a = ac();
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, a.currentTime + start);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, a.currentTime + start + dur);
  g.gain.setValueAtTime(0.0001, a.currentTime + start);
  g.gain.exponentialRampToValueAtTime(gain, a.currentTime + start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + start + dur);
  o.connect(g).connect(out());
  o.start(a.currentTime + start);
  o.stop(a.currentTime + start + dur + 0.05);
}

export function click() {
  if (muted) return;
  tone(420, 0, 0.06, 'square', 0.05, 260);
}

export function thud() {
  if (muted) return;
  const a = ac();
  const n = noise(0.25);
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 500;
  const g = a.createGain();
  g.gain.setValueAtTime(0.5, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.25);
  n.connect(f).connect(g).connect(out());
  n.start();
  tone(90, 0, 0.2, 'sine', 0.35, 45);
}

let loopTimer: number | undefined;
let beat = 0;
/** Drill + heartbeat loop while a transaction is pending. Gets faster as `urgency` rises. */
export function startLoop() {
  if (muted) return;
  stopLoop();
  beat = 0;
  const step = () => {
    beat++;
    tone(58, 0, 0.12, 'sine', 0.45, 40);
    tone(58, 0.16, 0.12, 'sine', 0.3, 40);
    if (beat % 2 === 0) thud();
    const interval = Math.max(520, 1000 - beat * 25);
    loopTimer = window.setTimeout(step, interval);
  };
  step();
}
export function stopLoop() {
  if (loopTimer) window.clearTimeout(loopTimer);
  loopTimer = undefined;
}

export function gold(streak: number) {
  if (muted) return;
  const base = 587.33 * Math.pow(2, [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24][Math.min(streak, 10)] / 12); // D major, rising with the streak
  [0, 4, 7, 12].forEach((s, i) => tone(base * Math.pow(2, s / 12), i * 0.07, 0.35, 'triangle', 0.18));
  tone(base * 4, 0.28, 0.5, 'sine', 0.06);
}

export function boom() {
  if (muted) return;
  const a = ac();
  const n = noise(1.6);
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.setValueAtTime(2400, a.currentTime);
  f.frequency.exponentialRampToValueAtTime(80, a.currentTime + 1.4);
  const g = a.createGain();
  g.gain.setValueAtTime(0.9, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 1.6);
  n.connect(f).connect(g).connect(out());
  n.start();
  tone(70, 0, 1.2, 'sawtooth', 0.4, 28);
}

export function cashout() {
  if (muted) return;
  [0, 2, 4, 7, 9, 12, 16, 19, 24].forEach((s, i) => tone(587.33 * Math.pow(2, s / 12), i * 0.06, 0.4, 'triangle', 0.14));
  for (let i = 0; i < 10; i++) tone(2000 + Math.random() * 2500, 0.5 + i * 0.05, 0.12, 'sine', 0.05);
}

let ambient: { stop: () => void } | undefined;
/** Low cave ambience: dark filtered wind plus the odd water drip echoing down the shaft. */
export function startAmbience() {
  if (muted || ambient) return;
  const a = ac();
  void a.resume();
  const n = noise(4);
  n.loop = true;
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 260;
  const g = a.createGain();
  g.gain.value = 0.05;
  const lfo = a.createOscillator();
  const lg = a.createGain();
  lfo.frequency.value = 0.07;
  lg.gain.value = 0.025;
  lfo.connect(lg).connect(g.gain);
  n.connect(f).connect(g).connect(out());
  n.start();
  lfo.start();
  let t: number | undefined;
  const drip = () => {
    if (!muted) tone(1400 + Math.random() * 900, 0, 0.12, 'sine', 0.05, 500);
    t = window.setTimeout(drip, 2200 + Math.random() * 4500);
  };
  drip();
  ambient = {
    stop: () => {
      n.stop();
      lfo.stop();
      if (t) clearTimeout(t);
      ambient = undefined;
    },
  };
}
export function stopAmbience() {
  ambient?.stop();
}
export function achievement() {
  if (muted) return;
  [0, 7, 12, 16, 19].forEach((s, i) => tone(587.33 * Math.pow(2, s / 12), i * 0.09, 0.6, 'triangle', 0.12));
}

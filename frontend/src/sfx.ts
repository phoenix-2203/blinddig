// Synthesized sound effects (WebAudio, no assets): drill rumble, heartbeat, gold chime, explosion, cash-out.
let ctx: AudioContext | undefined;
let muted = false;
const ac = () => (ctx ??= new AudioContext());

export const setMuted = (m: boolean) => {
  muted = m;
  if (m) stopLoop();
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
  o.connect(g).connect(a.destination);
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
  n.connect(f).connect(g).connect(a.destination);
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
  const base = 660 * Math.pow(1.06, Math.min(streak, 12));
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
  n.connect(f).connect(g).connect(a.destination);
  n.start();
  tone(70, 0, 1.2, 'sawtooth', 0.4, 28);
}

export function cashout() {
  if (muted) return;
  [0, 2, 4, 7, 9, 12, 16, 19, 24].forEach((s, i) => tone(523 * Math.pow(2, s / 12), i * 0.06, 0.4, 'triangle', 0.14));
  for (let i = 0; i < 10; i++) tone(2000 + Math.random() * 2500, 0.5 + i * 0.05, 0.12, 'sine', 0.05);
}

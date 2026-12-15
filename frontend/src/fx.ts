// Canvas particle effects: dust while drilling, coin bursts, explosions, coin rain.
type P = { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string; kind: 'coin' | 'spark' | 'dust' | 'smoke' | 'mote' };

const canvas = document.getElementById('fx') as HTMLCanvasElement;
const g = canvas.getContext('2d')!;
let parts: P[] = [];
let running = false;

function resize() {
  canvas.width = innerWidth * devicePixelRatio;
  canvas.height = innerHeight * devicePixelRatio;
  g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
}
addEventListener('resize', resize);
resize();

function loop() {
  g.clearRect(0, 0, innerWidth, innerHeight);
  parts = parts.filter((p) => p.life < p.max);
  for (const p of parts) {
    p.life++;
    p.x += p.vx;
    p.y += p.vy;
    p.vy += p.kind === 'mote' ? 0 : p.kind === 'smoke' ? -0.02 : p.kind === 'dust' ? 0.05 : 0.32;
    if (p.kind === 'mote') p.vx += Math.sin((p.life + p.x) / 40) * 0.01;
    p.vx *= 0.99;
    const a = p.kind === 'mote' ? Math.sin((p.life / p.max) * Math.PI) * 0.9 : 1 - p.life / p.max;
    g.globalAlpha = Math.max(0, a);
    if (p.kind === 'coin') {
      const w = Math.abs(Math.cos(p.life * 0.25)) * p.size;
      g.fillStyle = '#ffcc33';
      g.beginPath();
      g.ellipse(p.x, p.y, w + 1, p.size, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#fff3b0';
      g.beginPath();
      g.ellipse(p.x - w * 0.3, p.y - p.size * 0.3, (w + 1) * 0.35, p.size * 0.35, 0, 0, Math.PI * 2);
      g.fill();
    } else {
      g.fillStyle = p.color;
      g.beginPath();
      g.arc(p.x, p.y, p.kind === 'smoke' ? p.size * (1 + p.life / 20) : p.size, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.globalAlpha = 1;
  if (parts.length) requestAnimationFrame(loop);
  else running = false;
}
function kick() {
  if (!running) {
    running = true;
    requestAnimationFrame(loop);
  }
}

const center = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

export function dust(el: Element) {
  const { x, y } = center(el);
  for (let i = 0; i < 4; i++)
    parts.push({ x: x + (Math.random() - 0.5) * 40, y: y + 20, vx: (Math.random() - 0.5) * 2, vy: -Math.random() * 2, life: 0, max: 30, size: 2 + Math.random() * 2, color: '#9c8063', kind: 'dust' });
  kick();
}

export function coins(el: Element, n = 26) {
  const { x, y } = center(el);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = 3 + Math.random() * 7;
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 6, life: 0, max: 60 + Math.random() * 30, size: 5 + Math.random() * 4, color: '', kind: 'coin' });
  }
  for (let i = 0; i < 20; i++) {
    const a = Math.random() * Math.PI * 2;
    parts.push({ x, y, vx: Math.cos(a) * 6, vy: Math.sin(a) * 6, life: 0, max: 25, size: 2, color: '#fff3b0', kind: 'spark' });
  }
  kick();
}

export function explosion(el: Element) {
  const { x, y } = center(el);
  for (let i = 0; i < 90; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = 2 + Math.random() * 13;
    const c = ['#ff4d3d', '#ff8a3d', '#ffd27a', '#ffffff'][i % 4];
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 3, life: 0, max: 35 + Math.random() * 30, size: 2 + Math.random() * 4, color: c, kind: 'spark' });
  }
  for (let i = 0; i < 25; i++)
    parts.push({ x: x + (Math.random() - 0.5) * 50, y: y + (Math.random() - 0.5) * 50, vx: (Math.random() - 0.5) * 2, vy: -Math.random() * 1.5, life: 0, max: 90, size: 8 + Math.random() * 10, color: 'rgba(60,50,45,0.6)', kind: 'smoke' });
  kick();
}

export function rain(n = 160) {
  for (let i = 0; i < n; i++)
    parts.push({ x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * 0.8, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 4, life: 0, max: 160, size: 6 + Math.random() * 5, color: '', kind: 'coin' });
  kick();
}

/** Floating dust and ember motes drifting up through the lantern light, forever. */
export function ambientMotes() {
  setInterval(() => {
    if (document.hidden || parts.length > 260) return;
    parts.push({ x: Math.random() * innerWidth, y: innerHeight + 10, vx: (Math.random() - 0.5) * 0.4, vy: -0.4 - Math.random() * 0.8, life: 0, max: 380, size: 1 + Math.random() * 1.8, color: Math.random() < 0.25 ? 'rgba(255,190,80,.9)' : 'rgba(220,190,150,.45)', kind: 'mote' });
    kick();
  }, 140);
}

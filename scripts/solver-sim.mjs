// How many digs does a player need if they see the hints? Greedy candidate elimination, random treasures.
// This is the "why FHE" number: on a public chain, a spectator can run this on YOUR hints and claim first.
const bucket = (d) => (d === 0 ? 0 : d <= 2 ? 1 : d <= 5 ? 2 : 3);
const N = Number(process.argv[2] ?? 500);
const counts = [];
for (let t = 0; t < N; t++) {
  const T = [Math.floor(Math.random() * 16), Math.floor(Math.random() * 16)];
  let c = [];
  for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) c.push([x, y]);
  const dug = [];
  for (;;) {
    let best,
      bs = Infinity;
    for (let x = 0; x < 16; x++)
      for (let y = 0; y < 16; y++) {
        if (dug.some((d) => d[0] === x && d[1] === y)) continue;
        const k = [0, 0, 0, 0];
        for (const [a, b] of c) k[bucket(Math.abs(a - x) + Math.abs(b - y))]++;
        const s = Math.max(...k) - (c.some(([a, b]) => a === x && b === y) ? 0.5 : 0);
        if (s < bs) {
          bs = s;
          best = [x, y];
        }
      }
    dug.push(best);
    const h = bucket(Math.abs(T[0] - best[0]) + Math.abs(T[1] - best[1]));
    c = c.filter(([a, b]) => bucket(Math.abs(a - best[0]) + Math.abs(b - best[1])) === h);
    if (h === 0) break;
  }
  counts.push(dug.length);
}
counts.sort((a, b) => a - b);
const avg = counts.reduce((a, b) => a + b, 0) / N;
console.log(`${N} random treasures: avg ${avg.toFixed(2)} digs, median ${counts[N >> 1]}, max ${counts.at(-1)}`);

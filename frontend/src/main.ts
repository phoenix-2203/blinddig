import './style.css';
import {
  createPublicClient,
  createWalletClient,
  custom,
  formatEther,
  http,
  parseEventLogs,
  type Address,
  type Hex,
  type WalletClient,
} from 'viem';
import { sepolia as viemSepolia } from 'viem/chains';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { sepolia as fhevmSepolia } from '@fhevm/sdk/chains';
import abi from './abi.json';

// ---------------------------------------------------------------- config
const params = new URLSearchParams(location.search);
const CONTRACT = (params.get('c') ?? import.meta.env.VITE_CONTRACT ?? '0x595bd3feee211be3bad5a1b1f4928f34e41f3fc7') as Address;
const RPC = import.meta.env.VITE_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const GRID = 16;
const HINTS = ['found', 'hot', 'warm', 'cold'] as const;
const bucket = (d: number) => (d === 0 ? 0 : d <= 2 ? 1 : d <= 5 ? 2 : 3);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const logEl = $('log');
function log(msg: string, opts: { err?: boolean; tx?: Hex } = {}) {
  const li = document.createElement('li');
  const t = new Date().toLocaleTimeString();
  li.innerHTML = `${t} · ${msg}` + (opts.tx ? ` <a href="https://sepolia.etherscan.io/tx/${opts.tx}" target="_blank">tx↗</a>` : '');
  if (opts.err) li.className = 'err';
  logEl.prepend(li);
}

// ---------------------------------------------------------------- clients
const publicClient = createPublicClient({ chain: viemSepolia, transport: http(RPC) });
setFhevmRuntimeConfig({ singleThread: true });
const fhevm = createFhevmClient({ publicClient, chain: fhevmSepolia });
const fhevmReady = fhevm.ready.then(() => log('FHE client ready (Zama relayer, Sepolia)'));

let wallet: WalletClient | undefined;
let me: Address | undefined;
// Decryption permit, signed once per session.
let permit: { transportKeyPair: any; signedPermit: any } | undefined;

type MyDig = { id: bigint; round: bigint; x: number; y: number; hint: number; claimed: boolean; finalized: boolean; hit: Hex };
let myDigs: MyDig[] = [];
let round = 0n;
let fee = 0n;
let busy = false;
let foundDig: MyDig | undefined;

const read = (functionName: string, args: unknown[] = []) =>
  publicClient.readContract({ address: CONTRACT, abi, functionName, args }) as Promise<any>;

// ---------------------------------------------------------------- board
const board = $('board');
const cells: HTMLButtonElement[] = [];
for (let y = 0; y < GRID; y++) {
  for (let x = 0; x < GRID; x++) {
    const b = document.createElement('button');
    b.className = 'cell';
    b.title = `(${x}, ${y})`;
    b.onclick = () => void onDig(x, y);
    board.appendChild(b);
    cells.push(b);
  }
}
const cellAt = (x: number, y: number) => cells[y * GRID + x];

function paint() {
  for (const c of cells) {
    c.className = 'cell';
    c.textContent = '';
  }
  for (const d of myDigs) {
    if (d.round !== round) continue;
    const c = cellAt(d.x, d.y);
    c.classList.add(HINTS[d.hint] ?? 'cold');
    if (d.hint === 0) c.textContent = '★';
  }
  // Treasure radar: cells still consistent with all of YOUR private hints this round.
  const cur = myDigs.filter((d) => d.round === round);
  if (cur.length) {
    let left = 0;
    for (let y = 0; y < GRID; y++)
      for (let x = 0; x < GRID; x++) {
        const ok = cur.every((d) => bucket(Math.abs(d.x - x) + Math.abs(d.y - y)) === d.hint);
        if (ok) left++;
        else if (!cur.some((d) => d.x === x && d.y === y)) cellAt(x, y).classList.add('ruled-out');
      }
    $('radar').textContent = `Radar: ${left} cell${left === 1 ? '' : 's'} still possible (from your private hints only)`;
  } else $('radar').textContent = 'Radar: dig anywhere to start narrowing it down';
  paintSpy(cur);
  foundDig = myDigs.find((d) => d.round === round && d.hint === 0 && !d.finalized);
  $('claim-card').hidden = !foundDig;
}

// Spectator comparison: same digs, seen with public hints vs with FHE.
const miniPub: HTMLElement[] = [];
const miniFhe: HTMLElement[] = [];
for (const [el, arr] of [[$('mini-public'), miniPub], [$('mini-fhe'), miniFhe]] as const) {
  for (let i = 0; i < GRID * GRID; i++) {
    const c = document.createElement('i');
    el.appendChild(c);
    arr.push(c);
  }
}
function paintSpy(cur: MyDig[]) {
  let left = 0;
  for (let y = 0; y < GRID; y++)
    for (let x = 0; x < GRID; x++) {
      const i = y * GRID + x;
      const d = cur.find((m) => m.x === x && m.y === y);
      const ok = cur.every((m) => bucket(Math.abs(m.x - x) + Math.abs(m.y - y)) === m.hint);
      if (ok) left++;
      miniPub[i].className = d ? HINTS[d.hint] : cur.length && !ok ? 'ruled-out' : '';
      miniFhe[i].className = '';
    }
  $('spy-public').textContent = cur.length
    ? `From your ${cur.length} dig${cur.length === 1 ? '' : 's'}, anyone could narrow it to ${left} cell${left === 1 ? '' : 's'} and race you to the claim, without paying for a single dig.`
    : 'Dig to see what your hints would give away.';
  $('spy-fhe').textContent = cur.length
    ? `They see ${cur.length} dig transaction${cur.length === 1 ? '' : 's'} from your address. Where you dug and what you learned stay encrypted. All 256 cells are still possible to them.`
    : '256 cells possible. Coordinates and hints are ciphertext.';
}

// ---------------------------------------------------------------- wallet + decryption
async function connect() {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No injected wallet found. Install MetaMask or Rabby.');
  const [addr] = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] });
  } catch {
    log('Please switch your wallet to Sepolia', { err: true });
  }
  me = addr;
  wallet = createWalletClient({ account: addr, chain: viemSepolia, transport: custom(eth) });
  $('connect').textContent = `${addr.slice(0, 6)}…${addr.slice(-4)}`;
  log(`Connected ${addr.slice(0, 6)}…${addr.slice(-4)}`);
  await refresh();
}

async function getPermit() {
  if (permit) return permit;
  await fhevmReady;
  log('Sign once to let your browser decrypt your private hints…');
  const transportKeyPair = await fhevm.generateTransportKeyPair();
  const signedPermit = await fhevm.signLegacyDecryptionPermit({
    contractAddresses: [CONTRACT],
    startTimestamp: Math.floor(Date.now() / 1000) - 60,
    durationSeconds: 24 * 60 * 60,
    signerAddress: me!,
    signer: wallet!,
    transportKeyPair,
  } as any);
  permit = { transportKeyPair, signedPermit };
  return permit;
}

async function userDecrypt(handles: Hex[]): Promise<number[]> {
  if (handles.length === 0) return [];
  const p = await getPermit();
  const out: number[] = [];
  for (let i = 0; i < handles.length; i += 30) {
    const chunk = handles.slice(i, i + 30);
    const vals = await fhevm.decryptValues({
      encryptedValues: chunk,
      contractAddress: CONTRACT,
      transportKeyPair: p.transportKeyPair,
      signedPermit: p.signedPermit,
    });
    out.push(...vals.map((v: any) => Number(v.value)));
  }
  return out;
}

async function withRetry<T>(label: string, fn: () => Promise<T>, tries = 12, waitMs = 5000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      log(`${label}: waiting for the decryption network (${i}/${tries})…`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

// ---------------------------------------------------------------- state
async function refresh() {
  if (!CONTRACT) {
    log('No contract address set. Add ?c=0x… to the URL.', { err: true });
    return;
  }
  const [r, p, f, n] = await Promise.all([read('round'), read('pot'), read('digFee'), read('digCount')]);
  round = r;
  fee = f;
  $('round').textContent = String(r);
  $('pot').textContent = `${formatEther(p)} ETH`;
  $('fee').textContent = `${formatEther(f)} ETH`;
  $('digs').textContent = String(n);

  if (me) {
    const ids: bigint[] = await read('digsOf', [me]);
    const known = new Set(myDigs.map((d) => d.id));
    const fresh = ids.filter((id) => !known.has(id));
    if (fresh.length) {
      const raw = await Promise.all(fresh.map((id) => read('getDig', [id])));
      const handles = raw.flatMap((d) => [d[4], d[5], d[6]] as Hex[]);
      const clear = await withRetry('Decrypt hints', () => userDecrypt(handles));
      fresh.forEach((id, i) => {
        const d = raw[i];
        myDigs.push({ id, round: d[1], claimed: d[2], finalized: d[3], x: clear[i * 3], y: clear[i * 3 + 1], hint: clear[i * 3 + 2], hit: d[7] });
      });
    }
    // Claim/finalize flags change; re-read for current-round digs only.
    await Promise.all(
      myDigs
        .filter((d) => d.round === round)
        .map(async (d) => {
          const g = await read('getDig', [d.id]);
          d.claimed = g[2];
          d.finalized = g[3];
        }),
    );
  }
  paint();
  void renderAudit();
}

// ---------------------------------------------------------------- actions
async function onDig(x: number, y: number) {
  if (busy) return;
  try {
    if (!wallet) await connect();
    if (myDigs.some((d) => d.round === round && d.x === x && d.y === y)) return log(`Already dug (${x}, ${y})`);
    busy = true;
    const c = cellAt(x, y);
    c.classList.add('pending');
    await fhevmReady;
    log(`Encrypting (${x}, ${y}) in your browser…`);
    const enc = await fhevm.encryptValues({
      values: [
        { type: 'euint8', value: x },
        { type: 'euint8', value: y },
      ],
      contractAddress: CONTRACT,
      userAddress: me!,
    });
    const hash = await wallet!.writeContract({
      address: CONTRACT,
      abi,
      functionName: 'dig',
      args: [enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
      value: fee,
      account: me!,
      chain: viemSepolia,
    });
    log('Dig sent. Coordinates stay encrypted on-chain', { tx: hash });
    await publicClient.waitForTransactionReceipt({ hash });
    log('Dig mined. Decrypting your private hint…');
    // Public RPCs can lag a block behind: poll until the new dig is visible.
    let d: MyDig | undefined;
    for (let i = 0; i < 10 && !d; i++) {
      await refresh();
      d = myDigs.find((m) => m.round === round && m.x === x && m.y === y);
      if (!d) await new Promise((r) => setTimeout(r, 3000));
    }
    if (d) log(`(${x}, ${y}) → <b>${HINTS[d.hint].toUpperCase()}</b>`);
  } catch (e: any) {
    log(e?.shortMessage ?? e?.message ?? String(e), { err: true });
    paint();
  } finally {
    busy = false;
  }
}

async function onClaim() {
  const d = foundDig;
  if (!d || busy) return;
  busy = true;
  const btn = $<HTMLButtonElement>('claim');
  btn.disabled = true;
  try {
    if (!d.claimed) {
      const h1 = await wallet!.writeContract({ address: CONTRACT, abi, functionName: 'claim', args: [d.id], account: me!, chain: viemSepolia });
      log('Claim sent. Asking the KMS to publicly decrypt this dig’s hit flag', { tx: h1 });
      await publicClient.waitForTransactionReceipt({ hash: h1 });
    }
    const res: any = await withRetry('Public decrypt', () => fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [d.hit] }));
    log(`KMS says hit = ${String(res.clearValues[0]?.value)}. Verifying the signatures on-chain…`);
    const h2 = await wallet!.writeContract({
      address: CONTRACT,
      abi,
      functionName: 'finalize',
      args: [d.id, res.checkSignaturesArgs.abiEncodedCleartexts, res.checkSignaturesArgs.decryptionProof],
      account: me!,
      chain: viemSepolia,
    });
    const rcpt = await publicClient.waitForTransactionReceipt({ hash: h2 });
    const won = parseEventLogs({ abi, logs: rcpt.logs, eventName: 'RoundWon' }) as any[];
    if (won.length) log(`🏆 You won round ${won[0].args.round}: ${formatEther(won[0].args.prize)} ETH`, { tx: h2 });
    else log('Claim rejected. Someone may have won this round first.', { tx: h2, err: true });
    await refresh();
  } catch (e: any) {
    log(e?.shortMessage ?? e?.message ?? String(e), { err: true });
  } finally {
    busy = false;
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- audit
const auditCache = new Map<bigint, { x: number; y: number }>();
async function renderAudit() {
  const el = $('audit');
  const last = round - 1n;
  if (last < 1n) return;
  try {
    const winner: Address = await read('winnerOf', [last]);
    const prize: bigint = await read('prizeOf', [last]);
    let t = auditCache.get(last);
    if (!t) {
      const [hx, hy] = await read('treasureOf', [last]);
      const vals: any = await fhevm.decryptPublicValues({ encryptedValues: [hx, hy] });
      t = { x: Number(vals[0].value), y: Number(vals[1].value) };
      auditCache.set(last, t);
    }
    const mine = myDigs.filter((d) => d.round === last);
    let ok = 0;
    for (const d of mine) {
      const dist = Math.abs(d.x - t.x) + Math.abs(d.y - t.y);
      if (bucket(dist) === d.hint) ok++;
    }
    el.innerHTML =
      `Round ${last} treasure was at <b>(${t.x}, ${t.y})</b>, publicly decrypted with a KMS proof.<br/>` +
      `Winner ${winner.slice(0, 6)}…${winner.slice(-4)} took ${formatEther(prize)} ETH.<br/>` +
      (mine.length
        ? `Your ${mine.length} hints in that round: <span class="${ok === mine.length ? 'ok' : 'bad'}">${ok}/${mine.length} match the rule ✓</span>`
        : 'You had no digs in that round.');
  } catch (e: any) {
    el.textContent = `Round ${last} reveal pending: ${e?.shortMessage ?? e?.message ?? e}`;
  }
}

// ---------------------------------------------------------------- boot
$('connect').onclick = () => void connect().catch((e) => log(e.message, { err: true }));
$('claim').onclick = () => void onClaim();
const link = $<HTMLAnchorElement>('contract-link');
link.href = `https://sepolia.etherscan.io/address/${CONTRACT}`;
link.textContent = CONTRACT ? `${CONTRACT.slice(0, 8)}…` : 'not set';
void refresh().catch((e) => log(e.message, { err: true }));
setInterval(() => {
  if (!busy) void refresh().catch(() => {});
}, 20000);

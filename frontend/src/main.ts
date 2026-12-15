import './style.css';
import { createPublicClient, createWalletClient, custom, http, type Address, type Hex, type WalletClient } from 'viem';
import { sepolia as viemSepolia } from 'viem/chains';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { sepolia as fhevmSepolia } from '@fhevm/sdk/chains';
import abi from './abi.json';
import * as sfx from './sfx';
import * as fx from './fx';

// ---------------------------------------------------------------- config
const params = new URLSearchParams(location.search);
const CONTRACT = (params.get('c') ?? import.meta.env.VITE_CONTRACT ?? '0x2d6c5ae8ae28e942180dde5aed7220d8fea5b615') as Address;
const DEPLOY_BLOCK = BigInt(import.meta.env.VITE_DEPLOY_BLOCK ?? 12341770);
const RPC = import.meta.env.VITE_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const TILES = 25;
const STAKE = 10;
const RISK_NAMES = ['', 'Prospector', 'Miner', 'Daredevil'];
const ZERO = ('0x' + '0'.repeat(64)) as Hex;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function log(msg: string, opts: { err?: boolean; tx?: Hex } = {}) {
  const li = document.createElement('li');
  li.innerHTML = `${new Date().toLocaleTimeString()} · ${msg}` + (opts.tx ? ` <a href="https://sepolia.etherscan.io/tx/${opts.tx}" target="_blank">tx↗</a>` : '');
  if (opts.err) li.className = 'err';
  $('log').prepend(li);
}

// ---------------------------------------------------------------- multiplier (mirrors GoldRush.multiplierBps)
function multBps(risk: number, picks: number) {
  if (picks === 0) return 10_000;
  const d = 2 ** (4 - risk);
  let m = 9_700;
  for (let i = 0; i < picks; i++) m = Math.floor((m * d) / (d - 1));
  return m;
}
const fmtMult = (bps: number) => `×${(bps / 10_000).toFixed(2)}`;

// ---------------------------------------------------------------- clients
const publicClient = createPublicClient({ chain: viemSepolia, transport: http(RPC) });
setFhevmRuntimeConfig({ singleThread: true });
const fhevm = createFhevmClient({ publicClient, chain: fhevmSepolia });
const fhevmReady = fhevm.ready;

let wallet: WalletClient | undefined;
let me: Address | undefined;
let permit: { transportKeyPair: any; signedPermit: any } | undefined;

async function retry<T>(fn: () => Promise<T>, tries = 15, ms = 2500): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(ms);
    }
  }
}
const read = (functionName: string, args: unknown[] = []) =>
  retry(() => publicClient.readContract({ address: CONTRACT, abi, functionName, args }) as Promise<any>, 5, 2000);
/** Public RPCs can lag a block behind a fresh receipt: wait until the handle exists. */
const handleOf = (functionName: string, args: unknown[]) =>
  retry(async () => {
    const h = (await publicClient.readContract({ address: CONTRACT, abi, functionName, args })) as Hex;
    if (h === ZERO) throw new Error('handle not visible yet');
    return h;
  });

async function getPermit() {
  if (permit) return permit;
  await fhevmReady;
  log('Sign once so your browser can decrypt your private results');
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
async function userDecrypt(handles: Hex[]): Promise<unknown[]> {
  const p = await getPermit();
  const vals = await retry(() => fhevm.decryptValues({ encryptedValues: handles, contractAddress: CONTRACT, transportKeyPair: p.transportKeyPair, signedPermit: p.signedPermit }), 10, 3000);
  return vals.map((v: any) => v.value);
}
async function send(functionName: string, args: unknown[] = []) {
  const hash = await wallet!.writeContract({ address: CONTRACT, abi, functionName, args, account: me!, chain: viemSepolia });
  setStep('mine');
  const rcpt = await publicClient.waitForTransactionReceipt({ hash });
  if (rcpt.status !== 'success') throw new Error(`${functionName} reverted`);
  return { hash, rcpt };
}

// ---------------------------------------------------------------- progress bar
let barTimer: number | undefined;
function setStep(step: 'sign' | 'mine' | 'decrypt' | 'idle', text?: string) {
  const order = ['sign', 'mine', 'decrypt'];
  const idx = order.indexOf(step);
  document.querySelectorAll<HTMLElement>('.steps span').forEach((s, i) => {
    s.className = step === 'idle' ? '' : i < idx ? 'done' : i === idx ? 'on' : '';
  });
  const bar = $('bar');
  if (barTimer) clearInterval(barTimer);
  const ranges: Record<string, [number, number]> = { sign: [3, 15], mine: [15, 75], decrypt: [75, 97], idle: [0, 0] };
  const [from, to] = ranges[step];
  let w = from;
  bar.style.width = `${w}%`;
  if (step !== 'idle') barTimer = window.setInterval(() => (w = Math.min(to, w + (to - w) * 0.08 + 0.2), (bar.style.width = `${w}%`)), 400);
  else bar.style.width = '0%';
  if (text) $('status-text').textContent = text;
}

// ---------------------------------------------------------------- state
type Run = { id: bigint; risk: number; picks: number; open: boolean; results: Map<number, boolean> };
let run: Run | undefined;
let risk = 2;
let selected = new Set<number>();
let busy = false;
let claimed = false;
let lastEnded: { id: bigint; alive: boolean; win: number } | undefined;

const field = $('field');
const tiles: HTMLButtonElement[] = [];
for (let i = 0; i < TILES; i++) {
  const b = document.createElement('button');
  b.className = 'tile';
  b.onclick = () => toggle(i);
  field.appendChild(b);
  tiles.push(b);
}

const alive = () => !!run && [...run.results.values()].every(Boolean);
const safeCount = () => (run ? [...run.results.values()].filter(Boolean).length : 0);

function toggle(i: number) {
  if (busy || !run || !run.open || run.results.has(i) || !alive()) return;
  if (selected.has(i)) selected.delete(i);
  else if (selected.size < 3) selected.add(i);
  else return;
  sfx.click();
  render();
}

function render() {
  const inRun = !!run && run.open;
  $('start-card').classList.toggle('hidden', inRun);
  $('run-card').classList.toggle('hidden', !inRun);
  $('starter').classList.toggle('hidden', !me || claimed);
  $<HTMLButtonElement>('start').disabled = busy || !me || !claimed;
  $('start').textContent = !me ? 'Connect wallet to play' : `Enter the mine · ${STAKE} GOLD`;

  tiles.forEach((t, i) => {
    if (t.classList.contains('drilling')) return;
    const r = run?.results.get(i);
    t.className = 'tile' + (r === true ? ' gold' : r === false ? ' dyn' : '') + (selected.has(i) ? ' selected' : '');
    t.textContent = r === true ? '💰' : r === false ? '🧨' : '';
    t.disabled = busy || !inRun || r !== undefined || !alive();
  });

  if (run) {
    const picks = run.picks;
    const bps = multBps(run.risk, picks);
    $('mult').textContent = alive() ? fmtMult(bps) : '×0.00';
    $('next').textContent = alive() ? `next tile ${fmtMult(multBps(run.risk, picks + 1))}` : 'busted';
    const ladder = $('ladder');
    ladder.innerHTML = '';
    for (let k = 1; k <= Math.min(24, Math.max(8, picks + 6)); k++) {
      const s = document.createElement('span');
      s.textContent = fmtMult(multBps(run.risk, k));
      if (k < picks) s.className = 'hit';
      if (k === picks) s.className = 'now';
      ladder.appendChild(s);
    }
    const win = (STAKE * bps) / 10_000;
    const sw = $<HTMLButtonElement>('swing');
    sw.disabled = busy || selected.size === 0 || !alive();
    sw.textContent = selected.size ? `⛏ Swing ×${selected.size}` : '⛏ Swing';
    const co = $<HTMLButtonElement>('cashout');
    co.disabled = busy;
    co.textContent = alive() ? (picks ? `Cash out ${win.toFixed(2)} GOLD` : 'Leave (refund)') : 'Reveal the field';
    co.classList.toggle('gold', alive());
  }
}

async function refreshBalance(animate = false) {
  if (!me) return;
  claimed = await read('claimedStarterGold', [me]);
  if (!claimed) {
    $('balance').textContent = '0';
    return render();
  }
  try {
    const h = await handleOf('confidentialBalanceOf', [me]);
    const [v] = await userDecrypt([h]);
    $('balance').textContent = (Number(v) / 1e6).toFixed(2);
    if (animate) {
      $('purse').classList.remove('bump');
      void $('purse').offsetWidth;
      $('purse').classList.add('bump');
    }
  } catch (e: any) {
    log(`Balance: ${e?.shortMessage ?? e?.message}`, { err: true });
  }
  render();
}

async function loadRun() {
  const p1: bigint = await read('activeRunPlusOne', [me]);
  if (p1 === 0n) {
    run = undefined;
    return render();
  }
  const id = p1 - 1n;
  const r = await read('getRun', [id]);
  const picked = [...Array(TILES).keys()].filter((t) => (Number(r[5]) >> t) & 1);
  run = { id, risk: Number(r[1]), picks: Number(r[2]), open: r[3], results: new Map() };
  if (picked.length) {
    const handles = await Promise.all(picked.map((t) => handleOf('tileResult', [id, t])));
    const vals = await userDecrypt(handles);
    picked.forEach((t, i) => run!.results.set(t, Boolean(vals[i])));
  }
  log(`Resumed run #${id} (${RISK_NAMES[run.risk]}, ${picked.length} tiles dug)`);
  overlay('');
  render();
}

// ---------------------------------------------------------------- overlay
function overlay(html: string, peek = false) {
  const o = $('overlay');
  o.className = 'overlay' + (peek ? ' peek' : '');
  o.innerHTML = html;
}

// ---------------------------------------------------------------- actions
async function connect() {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No wallet found. Install MetaMask or Rabby.');
  const [addr] = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] });
  } catch {
    log('Switch your wallet to Sepolia', { err: true });
  }
  me = addr;
  wallet = createWalletClient({ account: addr, chain: viemSepolia, transport: custom(eth) });
  $('connect').textContent = `${addr.slice(0, 6)}…${addr.slice(-4)}`;
  log(`Connected ${addr.slice(0, 6)}…${addr.slice(-4)}`);
  setStep('idle', 'Choose your nerve and enter the mine.');
  await refreshBalance();
  await loadRun();
}

async function guarded(label: string, fn: () => Promise<void>) {
  if (busy) return;
  busy = true;
  render();
  try {
    await fn();
  } catch (e: any) {
    sfx.stopLoop();
    tiles.forEach((t) => t.classList.remove('drilling'));
    log(`${label}: ${e?.shortMessage ?? e?.message ?? e}`, { err: true });
    setStep('idle', `${label} failed. Check the log and try again.`);
  } finally {
    busy = false;
    render();
  }
}

const claimStarter = () =>
  guarded('Claim', async () => {
    setStep('sign', 'Confirm in your wallet: 100 free GOLD, minted as an encrypted balance.');
    const { hash } = await send('claimStarterGold');
    log('Claimed 100 GOLD (encrypted)', { tx: hash });
    setStep('decrypt', 'Decrypting your balance privately…');
    await refreshBalance(true);
    fx.coins($('purse'), 30);
    sfx.cashout();
    setStep('idle', 'You have 100 GOLD. Only you can see that number.');
  });

const startRun = () =>
  guarded('Start', async () => {
    overlay('');
    setStep('sign', `Confirm: pay ${STAKE} GOLD. The contract draws your sealed 25-tile field.`);
    const { hash } = await send('startRun', [risk]);
    log(`Entered the mine as ${RISK_NAMES[risk]}. Field sealed on-chain`, { tx: hash });
    sfx.thud();
    setStep('decrypt', 'Field sealed. Nobody can see it…');
    await loadRun();
    await refreshBalance();
    setStep('idle', 'Pick up to 3 tiles, then swing. Each safe tile raises your multiplier.');
  });

const swing = () =>
  guarded('Swing', async () => {
    if (!run) return;
    const pick = [...selected];
    selected = new Set();
    pick.forEach((t) => {
      tiles[t].classList.add('drilling');
      tiles[t].textContent = '';
    });
    sfx.startLoop();
    const dustTimer = window.setInterval(() => pick.forEach((t) => fx.dust(tiles[t])), 220);
    try {
      setStep('sign', `Confirm your swing at ${pick.length} tile${pick.length > 1 ? 's' : ''}…`);
      const { hash } = await send('dig', [pick]);
      log(`Swung at ${pick.length} tile(s). Results are encrypted for you only`, { tx: hash });
      setStep('decrypt', 'The dust settles… decrypting what only you can see');
      const handles = await Promise.all(pick.map((t) => handleOf('tileResult', [run!.id, t])));
      const vals = await userDecrypt(handles);
      clearInterval(dustTimer);
      sfx.stopLoop();
      // Reveal safe tiles first and dynamite last, for the drama.
      const res = pick.map((t, i) => ({ t, safe: Boolean(vals[i]) })).sort((a, b) => Number(b.safe) - Number(a.safe));
      for (const { t, safe } of res) {
        await sleep(650);
        tiles[t].classList.remove('drilling');
        run!.results.set(t, safe);
        run!.picks++;
        if (safe) {
          sfx.gold(safeCount());
          fx.coins(tiles[t]);
          const m = $('mult');
          m.classList.remove('jump');
          void m.offsetWidth;
          m.classList.add('jump');
        } else {
          sfx.boom();
          fx.explosion(tiles[t]);
          document.body.classList.add('shake');
          $('flash').classList.add('boom');
          setTimeout(() => (document.body.classList.remove('shake'), $('flash').classList.remove('boom')), 650);
        }
        render();
      }
      if (alive()) {
        const win = (STAKE * multBps(run!.risk, run!.picks)) / 10_000;
        setStep('idle', `Alive at ${fmtMult(multBps(run!.risk, run!.picks))}. Cash out ${win.toFixed(2)} GOLD, or dig deeper?`);
      } else {
        setStep('idle', 'BOOM. Reveal the field to see how close it was.');
        overlay(`<h3 class="lose">BOOM</h3><p>Dynamite. The run is lost. Reveal the sealed field to audit it.</p><div class="row"><button id="o-reveal" class="big">Reveal the field</button></div>`);
        $('o-reveal').onclick = () => void cashOut();
      }
    } finally {
      clearInterval(dustTimer);
      sfx.stopLoop();
    }
  });

const cashOut = () =>
  guarded('Cash out', async () => {
    if (!run) return;
    const r = run;
    const wasAlive = alive();
    const win = wasAlive ? (STAKE * multBps(r.risk, r.picks)) / 10_000 : 0;
    overlay('');
    setStep('sign', wasAlive ? `Confirm: cash out ${win.toFixed(2)} GOLD (paid encrypted)` : 'Confirm: close the run and unseal the field');
    const { hash } = await send('cashOut');
    log(wasAlive ? `Cashed out at ${fmtMult(multBps(r.risk, r.picks))}` : 'Run closed', { tx: hash });
    r.open = false;
    if (wasAlive) {
      sfx.cashout();
      fx.rain();
    }
    setStep('decrypt', 'Unsealing the field with a KMS-signed public decryption…');
    const rr = await read('getRun', [r.id]);
    const fv: any = await retry(() => fhevm.decryptPublicValues({ encryptedValues: [rr[6]] }), 20, 3000);
    const bits = Number(fv[0].value);
    let ok = 0;
    let near = 0;
    for (const [t, safe] of r.results) if (safe === (((bits >> t) & 1) === 0)) ok++;
    tiles.forEach((el, t) => {
      if (r.results.has(t)) return;
      const dyn = ((bits >> t) & 1) === 1;
      el.className = 'tile ' + (dyn ? 'ghost-dyn' : 'ghost-safe');
      el.style.animationDelay = `${t * 30}ms`;
      el.textContent = dyn ? '🧨' : '';
      el.disabled = true;
      const adj = [t - 5, t + 5, t % 5 ? t - 1 : -1, t % 5 < 4 ? t + 1 : -1].filter((n) => n >= 0 && n < TILES);
      if (dyn && adj.some((n) => r.results.get(n) === true)) {
        el.classList.add('near');
        near++;
      }
    });
    const total = [...Array(TILES).keys()].filter((t) => (bits >> t) & 1).length;
    lastEnded = { id: r.id, alive: wasAlive, win };
    await refreshBalance(wasAlive);
    setStep('idle', `Field unsealed: ${total} dynamite. Audit ${ok}/${r.results.size} ✓`);
    overlay(
      `${wasAlive ? `<h3 class="win">STRUCK GOLD</h3><div class="big-num">+${win.toFixed(2)} GOLD</div>` : `<h3 class="lose">BUSTED</h3>`}
       <p>${total} sticks of dynamite were sealed in this field.${near ? ` <b>${near}</b> sat right next to your gold.` : ''}</p>
       <p class="audit">✓ ${ok}/${r.results.size} of your private results match the public field (KMS proof)</p>
       <div class="row"><button id="o-again" class="big gold">Dig again</button>${wasAlive ? '<button id="o-brag" class="ghost">Brag (make this win public)</button>' : ''}</div>`,
      true,
    );
    $('o-again').onclick = () => {
      run = undefined;
      overlay('');
      render();
    };
    const brag = document.getElementById('o-brag');
    if (brag) brag.onclick = () => void doBrag();
  });

const doBrag = () =>
  guarded('Brag', async () => {
    if (!lastEnded) return;
    setStep('sign', 'Confirm: publicly reveal this one payout. Everything else stays private.');
    const { hash } = await send('brag', [lastEnded.id]);
    log('Bragged to the Hall of Fame', { tx: hash });
    setStep('idle', 'Your win is in the Hall of Fame.');
    document.getElementById('o-brag')?.remove();
    await loadFame();
  });

// ---------------------------------------------------------------- hall of fame
async function loadFame() {
  try {
    const event = (abi as any[]).find((x) => x.type === 'event' && x.name === 'Bragged');
    const logs: any[] = await publicClient.getLogs({ address: CONTRACT, event, fromBlock: DEPLOY_BLOCK, toBlock: 'latest' });
    if (!logs.length) return;
    const handles = logs.map((l) => l.args.payoutHandle as Hex);
    const vals: any = await retry(() => fhevm.decryptPublicValues({ encryptedValues: handles }), 5, 3000);
    const runs = await Promise.all(logs.map((l) => read('getRun', [l.args.runId])));
    const rows = logs
      .map((l, i) => ({ who: l.args.player as string, gold: Number(vals[i].value) / 1e6, risk: Number(runs[i][1]), picks: Number(runs[i][2]) }))
      .sort((a, b) => b.gold - a.gold)
      .slice(0, 8);
    $('fame').innerHTML = rows
      .map((r) => `<li><b>${r.gold.toFixed(2)} GOLD</b> · ${r.who.slice(0, 6)}…${r.who.slice(-4)} · ${RISK_NAMES[r.risk]}, ${r.picks} tiles</li>`)
      .join('');
  } catch (e: any) {
    log(`Hall of Fame: ${e?.shortMessage ?? e?.message}`, { err: true });
  }
}

// ---------------------------------------------------------------- boot
document.querySelectorAll<HTMLButtonElement>('.risk').forEach((b) => {
  b.onclick = () => {
    risk = Number(b.dataset.risk);
    document.querySelectorAll('.risk').forEach((x) => x.classList.toggle('selected', x === b));
    sfx.click();
  };
});
$('connect').onclick = () => void connect().catch((e) => log(e.message, { err: true }));
$('starter').onclick = () => void claimStarter();
$('start').onclick = () => void (me ? startRun() : connect().catch((e) => log(e.message, { err: true })));
$('swing').onclick = () => void swing();
$('cashout').onclick = () => void cashOut();
$('sound').onclick = () => {
  sfx.setMuted(!sfx.isMuted());
  $('sound').textContent = sfx.isMuted() ? '🔇' : '🔊';
};
const link = $<HTMLAnchorElement>('contract-link');
link.href = `https://sepolia.etherscan.io/address/${CONTRACT}`;
link.textContent = `${CONTRACT.slice(0, 8)}…`;
void fhevmReady.then(() => log('FHE client ready (Zama relayer, Sepolia)'));
void loadFame();
render();

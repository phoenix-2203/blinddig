// Gold Rush end-to-end on Sepolia against Zama's live relayer and KMS:
// deploy (optional) -> starter GOLD -> start run -> dig (3 tiles per tx) -> private tile results ->
// cash out (encrypted payout) -> public field reveal -> tile audit -> confidential balance -> brag.
//
//   PRIVATE_KEY=0x... node scripts/e2e-sepolia.mjs [contractAddress] [risk=2] [targetSafeTiles=3]
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia as viemSepolia } from 'viem/chains';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { sepolia } from '@fhevm/sdk/chains';

const artifact = JSON.parse(
  readFileSync(new URL('../artifacts/contracts/GoldRush.sol/GoldRush.json', import.meta.url)),
);
const { abi } = artifact;
const RPC = process.env.RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const account = privateKeyToAccount(process.env.PRIVATE_KEY);
const publicClient = createPublicClient({ chain: viemSepolia, transport: http(RPC) });
const wallet = createWalletClient({ account, chain: viemSepolia, transport: http(RPC) });
setFhevmRuntimeConfig({ singleThread: true });
const fhevm = createFhevmClient({ publicClient, chain: sepolia });
await fhevm.ready;

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...a);
const retry = async (label, fn, tries = 20, ms = 4000) => {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      log(`${label}: not ready (${i}), retrying…`);
      await new Promise((r) => setTimeout(r, ms));
    }
  }
};

let address = process.argv[2];
const risk = Number(process.argv[3] ?? 2);
const target = Number(process.argv[4] ?? 3);
if (!address) {
  const hash = await wallet.deployContract({ abi, bytecode: artifact.bytecode });
  address = (await publicClient.waitForTransactionReceipt({ hash })).contractAddress;
  log('Deployed GoldRush at', address, '· tx', hash);
}
const read = (functionName, args = []) =>
  retry(`read ${functionName}`, () => publicClient.readContract({ address, abi, functionName, args }), 8, 3000);
const write = async (functionName, args = []) => {
  const hash = await wallet.writeContract({ address, abi, functionName, args });
  const rcpt = await publicClient.waitForTransactionReceipt({ hash });
  if (rcpt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
  log(
    `${functionName}(${args.map(String).join(', ')}) · gas ${rcpt.gasUsed} · https://sepolia.etherscan.io/tx/${hash}`,
  );
  return rcpt;
};

const ZERO = '0x' + '0'.repeat(64);
// Public RPCs can lag a block: keep reading until the handle is set.
const handleOf = (fn, args) =>
  retry(
    `${fn} handle`,
    async () => {
      const h = await publicClient.readContract({ address, abi, functionName: fn, args });
      if (h === ZERO) throw new Error('zero handle');
      return h;
    },
    15,
    3000,
  );
const transportKeyPair = await fhevm.generateTransportKeyPair();
const signedPermit = await fhevm.signLegacyDecryptionPermit({
  contractAddresses: [address],
  startTimestamp: Math.floor(Date.now() / 1000) - 60,
  durationSeconds: 86400,
  signerAddress: account.address,
  signer: account,
  transportKeyPair,
});
const userDecrypt = (handles) =>
  retry('user decrypt', () =>
    fhevm.decryptValues({ encryptedValues: handles, contractAddress: address, transportKeyPair, signedPermit }),
  );
const balance = async () => {
  const h = await handleOf('confidentialBalanceOf', [account.address]);
  return Number((await userDecrypt([h]))[0].value) / 1e6;
};

if (!(await read('claimedStarterGold', [account.address]))) await write('claimStarterGold');
log('GOLD balance (decrypted privately):', await balance());

const names = { 1: 'Prospector', 2: 'Miner', 3: 'Daredevil' };
const active = await read('activeRunPlusOne', [account.address]);
let runId;
const results = [];
if (active > 0n) {
  runId = active - 1n;
  const r = await read('getRun', [runId]);
  const picked = [...Array(25).keys()].filter((t) => (Number(r[5]) >> t) & 1);
  const vals = await userDecrypt(await Promise.all(picked.map((t) => handleOf('tileResult', [runId, t]))));
  picked.forEach((t, i) => results.push({ t, safe: Boolean(vals[i].value) }));
  log(`Resuming run #${runId}:`, results.map((x) => `${x.t}:${x.safe ? '💰' : '💥'}`).join(' '));
} else {
  runId = await read('runCount');
  await write('startRun', [risk]);
  log(`Run #${runId} as ${names[risk]}`);
}

// Pick tiles in a random order, 3 per transaction, until `target` safe tiles or a dynamite.
const order = [...Array(25).keys()].filter((t) => !results.some((r) => r.t === t)).sort(() => Math.random() - 0.5);
while (results.filter((r) => r.safe).length < target && !results.some((r) => !r.safe)) {
  const batch = order.splice(0, 3);
  await write('dig', [batch]);
  const handles = await Promise.all(batch.map((t) => handleOf('tileResult', [runId, t])));
  const vals = await userDecrypt(handles);
  batch.forEach((t, i) => results.push({ t, safe: Boolean(vals[i].value) }));
  log('dug', batch.map((t, i) => `${t}:${vals[i].value ? '💰' : '💥'}`).join(' '));
}
const alive = results.every((r) => r.safe);
await write('cashOut');
const run = await retry('getRun', () => read('getRun', [runId]), 10, 3000);
const mult = await read('multiplierBps', [risk, run[2]]);
log(`Cashed out after ${run[2]} tiles at ${Number(mult) / 10000}x · ${alive ? 'ALIVE' : 'BOOM'}`);

const fv = await retry('field reveal', () => fhevm.decryptPublicValues({ encryptedValues: [run[6]] }));
const payoutHandle = await handleOf('getRun', [runId])
  .then(() => read('getRun', [runId]))
  .then((x) => x[8]);
const field = Number(fv[0].value);
const grid = [...Array(25).keys()].map((t) => ((field >> t) & 1 ? '💥' : '·'));
log('Revealed field:\n' + [0, 1, 2, 3, 4].map((r) => '        ' + grid.slice(r * 5, r * 5 + 5).join(' ')).join('\n'));
const ok = results.filter((r) => r.safe === (((field >> r.t) & 1) === 0)).length;
log(`Audit: ${ok}/${results.length} private tile results match the public field`);
log('GOLD balance (decrypted privately):', await balance());

await write('brag', [runId]);
const pv = await retry('brag reveal', () => fhevm.decryptPublicValues({ encryptedValues: [payoutHandle] }));
log('Bragged payout (now public):', Number(pv[0].value) / 1e6, 'GOLD');
console.log(
  JSON.stringify({ address, runId: String(runId), risk, picks: run[2], alive, audit: `${ok}/${results.length}` }),
);

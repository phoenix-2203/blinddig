// End-to-end run on Sepolia against the real Zama relayer and KMS:
// deploy (optional) -> encrypted digs -> private hint decryption -> claim -> KMS-signed public decryption
// -> on-chain finalize -> public treasure reveal -> hint audit.
//
// Usage:
//   PRIVATE_KEY=0x... node scripts/e2e-sepolia.mjs [contractAddress]
//   RPC_URL defaults to a public Sepolia node.
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, formatEther, http, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia as viemSepolia } from 'viem/chains';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { sepolia } from '@fhevm/sdk/chains';

const artifact = JSON.parse(
  readFileSync(new URL('../artifacts/contracts/BlindDig.sol/BlindDig.json', import.meta.url)),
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
const retry = async (label, fn, tries = 20, ms = 5000) => {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      log(`${label} not ready yet (${i}), retrying…`);
      await new Promise((r) => setTimeout(r, ms));
    }
  }
};

let address = process.argv[2];
if (!address) {
  log('Deploying BlindDig (fee 0.0001 ETH)…');
  const hash = await wallet.deployContract({ abi, bytecode: artifact.bytecode, args: [100_000_000_000_000n] });
  const rcpt = await publicClient.waitForTransactionReceipt({ hash });
  address = rcpt.contractAddress;
  log('Deployed at', address, 'tx', hash);
}
const read = (functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });
const write = async (functionName, args, value) => {
  const hash = await wallet.writeContract({ address, abi, functionName, args, value });
  const rcpt = await publicClient.waitForTransactionReceipt({ hash });
  if (rcpt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
  log(`${functionName} ok · gas ${rcpt.gasUsed} · https://sepolia.etherscan.io/tx/${hash}`);
  return rcpt;
};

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

const fee = await read('digFee');
const round = await read('round');
log('Round', round, 'fee', formatEther(fee));

// Candidate-elimination search: each private hint filters the 256 cells.
const bucket = (d) => (d === 0 ? 0 : d <= 2 ? 1 : d <= 5 ? 2 : 3);
let cands = [];
for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) cands.push([x, y]);
const dug = [];
let found;
while (!found) {
  // Pick the cell whose hint splits the candidates most evenly (smallest worst-case bucket).
  let best,
    bestScore = Infinity;
  for (let x = 0; x < 16; x++)
    for (let y = 0; y < 16; y++) {
      if (dug.some((d) => d.x === x && d.y === y)) continue;
      const counts = [0, 0, 0, 0];
      for (const [cx, cy] of cands) counts[bucket(Math.abs(cx - x) + Math.abs(cy - y))]++;
      const score = Math.max(...counts) - (cands.some(([cx, cy]) => cx === x && cy === y) ? 0.5 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = [x, y];
      }
    }
  const [x, y] = best;
  const enc = await fhevm.encryptValues({
    values: [
      { type: 'euint8', value: x },
      { type: 'euint8', value: y },
    ],
    contractAddress: address,
    userAddress: account.address,
  });
  const rcpt = await write('dig', [enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof], fee);
  const [ev] = parseEventLogs({ abi, logs: rcpt.logs, eventName: 'Dug' });
  const id = ev.args.digId;
  const g = await retry('getDig', () => read('getDig', [id]), 10, 3000);
  const [hint] = (await userDecrypt([g[6]])).map((v) => Number(v.value));
  dug.push({ id, x, y, hint, hit: g[7] });
  cands = cands.filter(([cx, cy]) => bucket(Math.abs(cx - x) + Math.abs(cy - y)) === hint);
  log(`dig #${id} at (${x},${y}) -> ${['FOUND', 'HOT', 'WARM', 'COLD'][hint]} · ${cands.length} candidates left`);
  if (hint === 0) found = dug.at(-1);
}

log('Pot', formatEther(await read('pot')), 'ETH. Claiming dig', found.id);
await write('claim', [found.id]);
const res = await retry('public decrypt', () =>
  fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [found.hit] }),
);
log('KMS public decryption: hit =', res.clearValues[0].value);
const before = await publicClient.getBalance({ address: account.address });
const fin = await write('finalize', [
  found.id,
  res.checkSignaturesArgs.abiEncodedCleartexts,
  res.checkSignaturesArgs.decryptionProof,
]);
const [won] = parseEventLogs({ abi, logs: fin.logs, eventName: 'RoundWon' });
log('RoundWon: round', won.args.round, 'prize', formatEther(won.args.prize), 'winner', won.args.winner);

const [hx, hy] = await read('treasureOf', [round]);
const tv = await retry('treasure reveal', () => fhevm.decryptPublicValues({ encryptedValues: [hx, hy] }));
const tx = Number(tv[0].value),
  ty = Number(tv[1].value);
log(`Treasure of round ${round} publicly revealed at (${tx},${ty})`);
let ok = 0;
for (const d of dug) if (bucket(Math.abs(d.x - tx) + Math.abs(d.y - ty)) === d.hint) ok++;
log(`Audit: ${ok}/${dug.length} private hints match the revealed treasure`);
log('New round:', await read('round'), '· contract', address);
console.log(
  JSON.stringify({
    address,
    digs: dug.length,
    treasure: [tx, ty],
    audit: `${ok}/${dug.length}`,
    balanceDelta: String((await publicClient.getBalance({ address: account.address })) - before),
  }),
);

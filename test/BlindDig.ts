import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseEther } from 'viem';

const FEE = parseEther('0.001');

void describe('BlindDig', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [alice, bob] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  async function deploy() {
    return viem.deployContract('BlindDig', [FEE]);
  }

  type Game = Awaited<ReturnType<typeof deploy>>;

  // Encrypt (x, y) as one input bundle (one proof) through the SDK client exposed by the plugin.
  async function encryptXY(game: Game, who: typeof alice, x: number, y: number) {
    const res = await fhevm.client.encryptValues({
      values: [
        { type: 'euint8', value: x },
        { type: 'euint8', value: y },
      ],
      contractAddress: game.address,
      userAddress: who.account.address,
    });
    return { handles: res.encryptedValues.map((v) => v as unknown as `0x${string}`), inputProof: res.inputProof };
  }

  async function dig(game: Game, who: typeof alice, x: number, y: number) {
    const enc = await encryptXY(game, who, x, y);
    const id = await game.read.digCount();
    await game.write.dig([enc.handles[0], enc.handles[1], enc.inputProof], { value: FEE, account: who.account });
    const d = await game.read.getDig([id]);
    const hint = await fhevm.helpers.decryptUint8({
      euint8: d[6],
      contractAddress: game.address,
      userAddress: who.account.address,
    });
    return { id, hint };
  }

  // Candidate elimination: every private hint filters the 256 cells. Always terminates (max ~11 digs).
  const bucket = (d: number) => (d === 0 ? 0 : d <= 2 ? 1 : d <= 5 ? 2 : 3);
  async function findTreasure(game: Game, who: typeof alice) {
    let cands: [number, number][] = [];
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) cands.push([x, y]);
    const dug = new Set<string>();
    for (;;) {
      let best: [number, number] = cands[0];
      let bestScore = Infinity;
      for (let x = 0; x < 16; x++)
        for (let y = 0; y < 16; y++) {
          if (dug.has(`${String(x)},${String(y)}`)) continue;
          const k = [0, 0, 0, 0];
          for (const [cx, cy] of cands) k[bucket(Math.abs(cx - x) + Math.abs(cy - y))]++;
          const score = Math.max(...k) - (cands.some(([cx, cy]) => cx === x && cy === y) ? 0.5 : 0);
          if (score < bestScore) {
            bestScore = score;
            best = [x, y];
          }
        }
      const [x, y] = best;
      dug.add(`${String(x)},${String(y)}`);
      const r = await dig(game, who, x, y);
      if (r.hint === 0) return { ...r, x, y };
      cands = cands.filter(([cx, cy]) => bucket(Math.abs(cx - x) + Math.abs(cy - y)) === r.hint);
      if (cands.length === 0) throw new Error('hints inconsistent');
    }
  }

  void it('starts round 1 with an empty pot', async function () {
    const game = await deploy();
    assert.equal(await game.read.round(), 1n);
    assert.equal(await game.read.pot(), 0n);
    assert.equal(await game.read.digFee(), FEE);
  });

  void it('rejects a dig with the wrong fee', async function () {
    const game = await deploy();
    const enc = await encryptXY(game, alice, 3, 4);
    await assert.rejects(game.write.dig([enc.handles[0], enc.handles[1], enc.inputProof], { value: 1n }));
  });

  void it('gives each digger a private hint in 0..3 that a rival cannot decrypt', async function () {
    const game = await deploy();
    const { id, hint } = await dig(game, alice, 7, 7);
    assert.ok(hint >= 0 && hint <= 3);
    const d = await game.read.getDig([id]);
    await assert.rejects(
      fhevm.helpers.decryptUint8({ euint8: d[6], contractAddress: game.address, userAddress: bob.account.address }),
    );
    // Alice can read back her own encrypted coordinates.
    const x = await fhevm.helpers.decryptUint8({
      euint8: d[4],
      contractAddress: game.address,
      userAddress: alice.account.address,
    });
    assert.equal(x, 7);
  });

  void it('hints are consistent with the revealed treasure after a win (full round audit)', async function () {
    const game = await deploy();
    const found = await findTreasure(game, alice);
    const potBefore = await game.read.pot();
    assert.ok(potBefore > 0n);

    // Bob cannot claim Alice's dig.
    await assert.rejects(game.write.claim([found.id], { account: bob.account }));

    await game.write.claim([found.id], { account: alice.account });
    const d = await game.read.getDig([found.id]);
    const res = await fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: d[7] });
    assert.equal(res.clearValue, true);

    const balBefore = await publicClient.getBalance({ address: alice.account.address });
    // Bob finalizes on Alice's behalf: the prize still goes to Alice.
    await game.write.finalize(
      [found.id, res.checkSignaturesArgs.abiEncodedCleartexts, res.checkSignaturesArgs.decryptionProof],
      {
        account: bob.account,
      },
    );
    const balAfter = await publicClient.getBalance({ address: alice.account.address });
    assert.equal(balAfter - balBefore, potBefore);

    assert.equal(await game.read.round(), 2n);
    assert.equal(await game.read.pot(), 0n);
    assert.equal((await game.read.winnerOf([1n])).toLowerCase(), alice.account.address.toLowerCase());

    // The finished round's treasure is now publicly decryptable and matches the winning dig.
    const [hx, hy] = await game.read.treasureOf([1n]);
    const tx = await fhevm.helpers.decryptPublicUint8({ euint8: hx });
    const ty = await fhevm.helpers.decryptPublicUint8({ euint8: hy });
    assert.equal(tx, found.x);
    assert.equal(ty, found.y);

    // Audit: every hint Alice got in round 1 matches the bucket rule.
    const ids = await game.read.digsOf([alice.account.address]);
    for (const id of ids) {
      const g = await game.read.getDig([id]);
      const gx = await fhevm.helpers.decryptUint8({
        euint8: g[4],
        contractAddress: game.address,
        userAddress: alice.account.address,
      });
      const gy = await fhevm.helpers.decryptUint8({
        euint8: g[5],
        contractAddress: game.address,
        userAddress: alice.account.address,
      });
      const h = await fhevm.helpers.decryptUint8({
        euint8: g[6],
        contractAddress: game.address,
        userAddress: alice.account.address,
      });
      assert.equal(
        h,
        bucket(Math.abs(gx - tx) + Math.abs(gy - ty)),
        `dig ${String(id)} at (${String(gx)},${String(gy)})`,
      );
    }

    // A round-1 dig cannot be claimed again in round 2.
    await assert.rejects(game.write.claim([found.id], { account: alice.account }));
  });

  void it('a claimed miss is rejected and pays nothing', async function () {
    const game = await deploy();
    // Find a dig that is not a hit.
    let miss: { id: bigint; hint: number } | undefined;
    for (let i = 0; i < 4 && !miss; i++) {
      const r = await dig(game, alice, i * 5, 15 - i * 5);
      if (r.hint !== 0) miss = r;
    }
    assert.ok(miss);
    await game.write.claim([miss.id], { account: alice.account });
    const d = await game.read.getDig([miss.id]);
    const res = await fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: d[7] });
    assert.equal(res.clearValue, false);
    const pot = await game.read.pot();
    await game.write.finalize([
      miss.id,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]);
    assert.equal(await game.read.pot(), pot);
    assert.equal(await game.read.round(), 1n);
    await assert.rejects(
      game.write.finalize([
        miss.id,
        res.checkSignaturesArgs.abiEncodedCleartexts,
        res.checkSignaturesArgs.decryptionProof,
      ]),
    );
  });

  void it('rejects a forged decryption result', async function () {
    const game = await deploy();
    const r = await dig(game, alice, 0, 0);
    await game.write.claim([r.id], { account: alice.account });
    const d = await game.read.getDig([r.id]);
    const res = await fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: d[7] });
    const forged = res.clearValue
      ? '0x0000000000000000000000000000000000000000000000000000000000000000'
      : '0x0000000000000000000000000000000000000000000000000000000000000001';
    await assert.rejects(game.write.finalize([r.id, forged, res.checkSignaturesArgs.decryptionProof]));
  });
});

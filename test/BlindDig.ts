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
    const hint = await fhevm.helpers.decryptUint8({ euint8: d[6], contractAddress: game.address, userAddress: who.account.address });
    return { id, hint: Number(hint) };
  }

  // Coarse lattice then local search: finds the treasure with at most ~50 digs.
  async function findTreasure(game: Game, who: typeof alice) {
    for (let x = 1; x < 16; x += 3) {
      for (let y = 1; y < 16; y += 3) {
        const r = await dig(game, who, x, y);
        if (r.hint === 0) return { ...r, x, y };
        if (r.hint === 1) {
          for (let dx = -2; dx <= 2; dx++) {
            for (let dy = -2; dy <= 2; dy++) {
              const nx = x + dx;
              const ny = y + dy;
              if (Math.abs(dx) + Math.abs(dy) > 2 || nx < 0 || ny < 0 || nx > 15 || ny > 15) continue;
              const r2 = await dig(game, who, nx, ny);
              if (r2.hint === 0) return { ...r2, x: nx, y: ny };
            }
          }
        }
      }
    }
    throw new Error('treasure not found');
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
    const x = await fhevm.helpers.decryptUint8({ euint8: d[4], contractAddress: game.address, userAddress: alice.account.address });
    assert.equal(Number(x), 7);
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
    await game.write.finalize([found.id, res.checkSignaturesArgs.abiEncodedCleartexts, res.checkSignaturesArgs.decryptionProof], {
      account: bob.account,
    });
    const balAfter = await publicClient.getBalance({ address: alice.account.address });
    assert.equal(balAfter - balBefore, potBefore);

    assert.equal(await game.read.round(), 2n);
    assert.equal(await game.read.pot(), 0n);
    assert.equal((await game.read.winnerOf([1n])).toLowerCase(), alice.account.address.toLowerCase());

    // The finished round's treasure is now publicly decryptable and matches the winning dig.
    const [hx, hy] = await game.read.treasureOf([1n]);
    const tx = Number(await fhevm.helpers.decryptPublicUint8({ euint8: hx }));
    const ty = Number(await fhevm.helpers.decryptPublicUint8({ euint8: hy }));
    assert.equal(tx, found.x);
    assert.equal(ty, found.y);

    // Audit: every hint Alice got in round 1 matches the bucket rule.
    const ids = await game.read.digsOf([alice.account.address]);
    for (const id of ids) {
      const g = await game.read.getDig([id]);
      const gx = Number(await fhevm.helpers.decryptUint8({ euint8: g[4], contractAddress: game.address, userAddress: alice.account.address }));
      const gy = Number(await fhevm.helpers.decryptUint8({ euint8: g[5], contractAddress: game.address, userAddress: alice.account.address }));
      const h = Number(await fhevm.helpers.decryptUint8({ euint8: g[6], contractAddress: game.address, userAddress: alice.account.address }));
      const dist = Math.abs(gx - tx) + Math.abs(gy - ty);
      const expected = dist === 0 ? 0 : dist <= 2 ? 1 : dist <= 5 ? 2 : 3;
      assert.equal(h, expected, `dig ${id} at (${gx},${gy})`);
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
    await game.write.finalize([miss.id, res.checkSignaturesArgs.abiEncodedCleartexts, res.checkSignaturesArgs.decryptionProof]);
    assert.equal(await game.read.pot(), pot);
    assert.equal(await game.read.round(), 1n);
    await assert.rejects(
      game.write.finalize([miss.id, res.checkSignaturesArgs.abiEncodedCleartexts, res.checkSignaturesArgs.decryptionProof]),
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

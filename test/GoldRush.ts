import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

const GOLD = 1_000_000n;
const STAKE = 10n * GOLD;

void describe('GoldRush', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [alice, bob] = await viem.getWalletClients();

  type Wallet = typeof alice;

  async function deploy() {
    return viem.deployContract('GoldRush');
  }
  type Game = Awaited<ReturnType<typeof deploy>>;

  async function gold(game: Game, who: Wallet) {
    const h = await game.read.confidentialBalanceOf([who.account.address]);
    return fhevm.helpers.decryptUint64({ euint64: h, contractAddress: game.address, userAddress: who.account.address });
  }

  async function tile(game: Game, who: Wallet, runId: bigint, t: number) {
    const h = await game.read.tileResult([runId, t]);
    return fhevm.helpers.decryptBool({ ebool: h, contractAddress: game.address, userAddress: who.account.address });
  }

  async function startRun(game: Game, who: Wallet, risk: number) {
    const runId = await game.read.runCount();
    await game.write.startRun([risk], { account: who.account });
    return runId;
  }

  // Play until `target` safe tiles or the first dynamite, digging up to 3 tiles per transaction.
  async function play(game: Game, who: Wallet, runId: bigint, target: number) {
    const results: { t: number; safe: boolean }[] = [];
    let next = 0;
    while (results.filter((r) => r.safe).length < target && !results.some((r) => !r.safe) && next < 25) {
      const batch = [next, next + 1, next + 2].filter((t) => t < 25).slice(0, 3);
      next += batch.length;
      await game.write.dig([batch], { account: who.account });
      for (const t of batch) results.push({ t, safe: await tile(game, who, runId, t) });
    }
    return results;
  }

  void it('hands out a one-time 100 GOLD starter purse', async function () {
    const game = await deploy();
    await game.write.claimStarterGold({ account: alice.account });
    assert.equal(await gold(game, alice), 100n * GOLD);
    await assert.rejects(game.write.claimStarterGold({ account: alice.account }));
  });

  void it('multiplier table: 0.97 x (1/(1-p))^k, refund at 0 picks', async function () {
    const game = await deploy();
    assert.equal(await game.read.multiplierBps([2, 0]), 10_000n);
    assert.equal(await game.read.multiplierBps([3, 1]), 19_400n); // Daredevil: 0.97 x 2
    assert.equal(await game.read.multiplierBps([2, 1]), 12_933n); // Miner: 0.97 x 4/3
    assert.equal(await game.read.multiplierBps([1, 1]), 11_085n); // Prospector: 0.97 x 8/7
    await assert.rejects(game.read.multiplierBps([4, 1]));
  });

  void it('charges the stake, allows one open run, rejects repeat and out-of-range tiles', async function () {
    const game = await deploy();
    await game.write.claimStarterGold({ account: alice.account });
    const runId = await startRun(game, alice, 2);
    assert.equal(await gold(game, alice), 90n * GOLD);
    await assert.rejects(game.write.startRun([2], { account: alice.account }));
    await game.write.dig([[0, 1]], { account: alice.account });
    await assert.rejects(game.write.dig([[1]], { account: alice.account }));
    await assert.rejects(game.write.dig([[25]], { account: alice.account }));
    await assert.rejects(game.write.dig([[2, 3, 4, 5]], { account: alice.account }));
    const run = await game.read.getRun([runId]);
    assert.equal(run[2], 2); // picks
    assert.equal(run[5], 3); // picked bitmask: tiles 0 and 1
  });

  void it('tile results are private to the player; the field is unreadable while the run is open', async function () {
    const game = await deploy();
    await game.write.claimStarterGold({ account: alice.account });
    const runId = await startRun(game, alice, 3);
    await game.write.dig([[12]], { account: alice.account });
    const h = await game.read.tileResult([runId, 12]);
    await tile(game, alice, runId, 12);
    await assert.rejects(
      fhevm.helpers.decryptBool({ ebool: h, contractAddress: game.address, userAddress: bob.account.address }),
    );
    const run = await game.read.getRun([runId]);
    await assert.rejects(fhevm.helpers.decryptPublicUint32({ euint32: run[6] }));
    await assert.rejects(
      fhevm.helpers.decryptUint32({
        euint32: run[6],
        contractAddress: game.address,
        userAddress: alice.account.address,
      }),
    );
  });

  for (const risk of [1, 2, 3]) {
    void it(`risk ${String(risk)}: payout and every tile audit against the revealed field`, async function () {
      const game = await deploy();
      await game.write.claimStarterGold({ account: alice.account });
      const runId = await startRun(game, alice, risk);
      const results = await play(game, alice, runId, 3);
      const alive = results.every((r) => r.safe);
      await game.write.cashOut({ account: alice.account });

      const run = await game.read.getRun([runId]);
      const field = await fhevm.helpers.decryptPublicUint32({ euint32: run[6] });
      for (const r of results) assert.equal(r.safe, ((field >> r.t) & 1) === 0, `tile ${String(r.t)}`);

      const mult = await game.read.multiplierBps([risk, run[2]]);
      const expected = alive ? (STAKE * mult) / 10_000n : 0n;
      assert.equal(await gold(game, alice), 90n * GOLD + expected);
      assert.equal(await game.read.activeRunPlusOne([alice.account.address]), 0n);
    });
  }

  void it('a run without GOLD is dead from the start: cash-out pays 0', async function () {
    const game = await deploy();
    const runId = await startRun(game, bob, 1); // bob has no GOLD
    await game.write.dig([[0]], { account: bob.account });
    await game.write.cashOut({ account: bob.account });
    assert.equal(await gold(game, bob), 0n);
    const run = await game.read.getRun([runId]);
    const payout = await fhevm.helpers.decryptUint64({
      euint64: run[8],
      contractAddress: game.address,
      userAddress: bob.account.address,
    });
    assert.equal(payout, 0n);
  });

  void it('brag publishes only the chosen payout, once, and only by the player after the run', async function () {
    const game = await deploy();
    await game.write.claimStarterGold({ account: alice.account });
    const runId = await startRun(game, alice, 2);
    await assert.rejects(game.write.brag([runId], { account: alice.account }));
    await game.write.cashOut({ account: alice.account }); // 0 picks: refund
    await assert.rejects(game.write.brag([runId], { account: bob.account }));
    await game.write.brag([runId], { account: alice.account });
    const run = await game.read.getRun([runId]);
    assert.equal(await fhevm.helpers.decryptPublicUint64({ euint64: run[8] }), STAKE);
    await assert.rejects(game.write.brag([runId], { account: alice.account }));
  });
});

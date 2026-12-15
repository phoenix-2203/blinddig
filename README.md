# ⛏ BlindDig: Gold Rush

**Push-your-luck mining on a field nobody can see. Not you, not us, not the house.**

Each run gets its own 5×5 mine field, drawn with FHE randomness on-chain before your first swing. The dynamite stays encrypted. You pick tiles, only you can decrypt what you found, and your multiplier climbs with every safe tile. Cash out whenever you like, and you're paid in **confidential GOLD (ERC-7984)** that only you can see. Hit dynamite and the run is lost. When a run ends, the field is publicly decrypted with a KMS proof so every tile can be audited.

Built on the Zama Protocol (FHEVM) for **Zama Developer Program Mainnet Season 5: Confidential Gaming**. Deployed on Sepolia.

- **Play:** https://blinddig.vercel.app
- **Contract (Sepolia):** [`0x2d6c5ae8ae28e942180dde5aed7220d8fea5b615`](https://sepolia.etherscan.io/address/0x2d6c5ae8ae28e942180dde5aed7220d8fea5b615)
- **Video:** `<VIDEO_URL>`

## For judges (2 minutes)

1. Open the app and click **Play now · no wallet needed**. A guest key is created in your browser and gets free test gas from a small drip (`frontend/api/drip.ts`), so there are no wallet popups at all. It also claims your free 100 GOLD, minted as an encrypted balance only your browser can show. (Prefer MetaMask? **Connect wallet** works too.)
2. Pick a nerve level, then **Enter the mine** (10 GOLD).
3. Select up to 3 tiles and **Swing**. One transaction per swing, results decrypted privately.
4. **Cash out**, or hit dynamite. Either way, the field is then unsealed and the app shows `✓ n/n of your private results match the public field`.
5. Optional: **Brag & challenge** publishes that one payout to the opt-in leaderboard and copies a challenge link (`/?vs=<runId>#play`). Whoever opens it is challenged to beat your multiplier. Balances stay encrypted, so the leaderboard only ranks wins that players chose to reveal.

Or run the whole loop from a terminal against the live relayer and KMS: `PRIVATE_KEY=0x… node scripts/e2e-sepolia.mjs <contract> <risk 1-3> <safeTiles>`.

## Why Mines, and why it needs FHE

Mines is one of the most-played crypto casino games. Stake reports about 830,000 monthly players and 354 million monthly bets on its Mines alone (stake.com/casino/games/mines). Every version of it shares one flaw: **somebody knows the board.** "Provably fair" Mines commits to a server seed and proves _afterwards_ that the server didn't change it, but the server, and anyone who breaches it, knows where every mine is during play. On a transparent chain it's worse: the board would sit in public storage.

With FHE that flaw goes away:

| What                       | Plain chain | Provably-fair casino       | **Gold Rush (FHEVM)**                                                      |
| -------------------------- | ----------- | -------------------------- | -------------------------------------------------------------------------- |
| Mine positions during play | Public      | Known to the server        | **Encrypted. Nobody can read them**                                        |
| Your tile results          | Public      | Server + you               | **Only you** (ACL)                                                         |
| Your winnings / balance    | Public      | Casino database            | **Encrypted ERC-7984 balance**                                             |
| Proof the board was fixed  | n/a         | Seed reveal after the fact | **Field drawn on-chain before your first pick, revealed with a KMS proof** |
| Trusted server             | n/a         | Required                   | **None**                                                                   |

## How a run works

1. **`startRun(risk)`** burns 10 GOLD under encryption (ERC-7984 moves 0 if your balance is short, and then the run is dead from the start, decided without revealing your balance). It draws the field with `FHE.randEuint32()`. Each tile is dynamite with probability ½, ¼ or ⅛, made by AND-ing 1, 2 or 3 independent random masks.
2. **`dig(tiles[])`** takes 1 to 3 tiles per transaction. For each one: `safe = (field & (1 << t)) == 0` under FHE, ACL'd to you only. An encrypted `alive` flag tracks whether you've hit dynamite. Tile _positions_ are public, which leaks nothing because every run has its own field.
3. **`cashOut()`** pays `STAKE × 0.97 × (1/(1−p))^picks` as `FHE.select(alive, win, 0)`, minted as confidential GOLD. Busted runs call the same function to close. It then calls `FHE.makePubliclyDecryptable(field)`.
4. **Audit:** the browser publicly decrypts the field (KMS-signed) and checks every private result you saw against it.
5. **`brag(runId)`** (optional) makes one payout publicly decryptable for the Hall of Fame.

| Nerve      | Dynamite per tile | Per-tile multiplier |
| ---------- | ----------------- | ------------------- |
| Prospector | 1 in 8            | ×1.11               |
| Miner      | 1 in 4            | ×1.29               |
| Daredevil  | 1 in 2            | ×1.94               |

The return to player is 97% at every depth, because each tile is independent. `multiplierBps()` is on-chain and the UI mirrors it.

## Sepolia proof

Two full runs with `scripts/e2e-sepolia.mjs` against Zama's live relayer and KMS. The full logs are in [`docs/sepolia-e2e-runs.txt`](docs/sepolia-e2e-runs.txt).

| Step                       | Result                                                 | Tx                                                                                                                |
| -------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Deploy                     | `GoldRush` (ERC-7984 GOLD + game)                      | [0x7bdc…ab98](https://sepolia.etherscan.io/tx/0x7bdc0e5954f1ad9b6b62851c65d0b53f9c1b1a01327bdc8116493afb5495ab98) |
| Claim starter GOLD         | balance decrypts privately to 100                      | [0xbd1c…bd0d](https://sepolia.etherscan.io/tx/0xbd1ccbfb1bb44322f40e23155bc0c33e1011ae0d974e2014bdff4b705f90bd0d) |
| Run 0 · Miner · start      | field sealed                                           | [0x1987…8815](https://sepolia.etherscan.io/tx/0x19879b7ccc3de6db609d8fd7ec08d8396b638c414d1042e2f4d728cc93d78815) |
| Run 0 · dig 3 tiles        | 💥 💰 💥 (private)                                     | [0x9ef2…8518](https://sepolia.etherscan.io/tx/0x9ef2b7c1d16eee1b0f3b5940dba4b0849cc1b322051176c35321b2bbfcc18518) |
| Run 0 · close              | pays 0, field unsealed, audit 3/3                      | [0x9a36…9673](https://sepolia.etherscan.io/tx/0x9a36f10c87b8180178662bc6a9a0a08b02fd450c696a57e0f375d4e809c59673) |
| Run 1 · Prospector · start | field sealed                                           | [0xe974…2b16](https://sepolia.etherscan.io/tx/0xe97443137d471c31a260dc5a788f6f9715959c0a569eb840f7b215d35d816b2b) |
| Run 1 · dig 3 tiles        | 💰 💰 💰 (private)                                     | [0x9a96…8215](https://sepolia.etherscan.io/tx/0x9a96229000797bd47652b7e2e270552fdf8dafc51bf2b238e91ba784cbea8215) |
| Run 1 · cash out ×1.45     | +14.48 GOLD (encrypted), audit 3/3, balance 80 → 94.48 | [0xb32e…a42b](https://sepolia.etherscan.io/tx/0xb32e2c77970321a726226468dbee1d2a75ca39bf786e6591bd7cb72d9179a42b) |
| Run 1 · brag               | payout 14.48 now public                                | [0xc441…7370](https://sepolia.etherscan.io/tx/0xc4417209f666b5fbb8d2510a01e3fe7e5e2f16565b1ee0f39b328e47c2857370) |

Gas on Sepolia: startRun ≈ 1.73–1.79M, dig ×3 ≈ 1.53M, cashOut ≈ 1.32M, claimStarterGold ≈ 1.06M, brag ≈ 0.18M.

## Judging criteria → evidence

| Criterion                | Where                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gameplay & UX            | Push-your-luck loop, 3 nerve levels, multi-tile swings, live multiplier ladder, cash-out button that shows your current win, synthesized sound (drill, heartbeat, chime, explosion), particle effects, screen shake, near-miss reveal, Hall of Fame |
| Confidentiality design   | Encrypted field, per-player ACL on results, confidential ERC-7984 stake and payout, opt-in disclosure (`brag`). See the table above                                                                                                                 |
| Fairness                 | `FHE.randEuint32` field fixed before the first pick; KMS-proven public reveal; in-browser audit of every tile; 97% RTP formula on-chain                                                                                                             |
| Functionality on Sepolia | Live contract + two scripted runs above; frontend at blinddig.vercel.app                                                                                                                                                                            |
| Code quality             | `npm test`: 9 tests on the FHEVM mock (privacy, ACL, all 3 risk levels audited against the revealed field, unfunded run, brag rules); lint and typecheck clean                                                                                      |

## Run it

```bash
npm install
npm test                                   # 9 tests on the FHEVM mock
npm run compile
PRIVATE_KEY=0x... node scripts/e2e-sepolia.mjs [contract] [risk] [safeTiles]   # deploys if no contract given

cd frontend && npm install
npm run dev                                # uses the live contract; override with ?c=0x... or VITE_CONTRACT
```

## Stack

`@fhevm/solidity` 0.14.9 · `@openzeppelin/confidential-contracts` 0.5.3 (ERC-7984) · `@fhevm/sdk` 0.14 · Hardhat 3 + `@fhevm/hardhat-plugin-v3` · viem · Vite (vanilla TS, WebAudio, canvas).

## Honest limits

- GOLD is play money on a testnet: the starter purse is free and payouts are minted. There's no house bankroll.
- That you played, when you played, which tiles you dug and how many are public. What you found and what you won are not.
- Each tile is an independent draw, so the number of dynamite sticks varies from run to run (shown in the reveal), unlike Stake's fixed mine count.
- Every swing waits for a Sepolia block plus a decryption, about 15–25 s. The UI turns that wait into the suspense beat.
- Not audited.

## License

MIT (contracts). The Hardhat template's BSD-3-Clause-Clear `LICENSE` is kept.

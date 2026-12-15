# ⛏ BlindDig: a confidential treasure-hunt race

**A treasure is buried on a 16×16 grid. Nobody knows where it is, including the deployer. Every dig gets a hot/cold hint that only the digger can read. First to prove a hit takes the pot.**

Built on the Zama Protocol (FHEVM) for Zama Developer Program Mainnet Season 5: Confidential Gaming. Deployed on Sepolia.

- **Live app:** `<VERCEL_URL>`
- **Contract (Sepolia):** [`0x595bd3feee211be3bad5a1b1f4928f34e41f3fc7`](https://sepolia.etherscan.io/address/0x595bd3feee211be3bad5a1b1f4928f34e41f3fc7)
- **Video:** `<VIDEO_URL>`

## Why this game needs FHE

Hot/cold hints are the whole game, and on a normal chain they would be public. Anyone could read everyone's hints, narrow the board down and claim before you do.

How fast? `node scripts/solver-sim.mjs` runs a greedy solver over 500 random treasures. Reading the hints, it finds the treasure in **6.5 digs on average (median 6, max 11)**. So on a public chain, a spectator who has spent nothing could solve the board from your hints and take the pot.

In BlindDig:

| What                           | Who can see it                                                  |
| ------------------------------ | --------------------------------------------------------------- |
| Treasure location              | Nobody, until the round is won. Then everyone, with a KMS proof |
| Where you dug                  | Only you (coordinates are encrypted inputs)                     |
| Your hint                      | Only you (ACL: contract + digger)                               |
| Whether a claimed dig is a hit | Everyone, but only after the digger claims it                   |
| That you dug, and how often    | Everyone (addresses, fees and timing are public)                |

## How a round works

1. **Bury.** The constructor (and every new round) calls `FHE.randEuint8(16)` twice. The coordinates are encrypted and ACL'd to the contract only. The bound has to be a power of 2, which is why the grid is 16×16.
2. **Dig.** The browser encrypts `(x, y)` with `@fhevm/sdk` (one input proof for both). The contract masks them to the grid (`FHE.and(·, 15)`) and computes the Manhattan distance under FHE with `ge/select/sub/add`. It then buckets the distance: `0 FOUND · ≤2 HOT · ≤5 WARM · else COLD`. Only the hint is granted to the digger, via `FHE.allow`.
3. **Read.** The player signs one EIP-712 decryption permit, and the browser user-decrypts their hints. The **radar** shades every cell that is no longer consistent with _your own_ hints.
4. **Claim.** `claim(digId)` (only the digger, only in the current round) calls `FHE.makePubliclyDecryptable` on that dig's `ebool hit`. That reveals hit or miss for that one dig and nothing about where it is.
5. **Finalize.** Anyone submits the KMS-signed decryption. `FHE.checkSignatures` verifies it on-chain. On a hit, the pot goes to the digger, the round's treasure is made publicly decryptable, and a new round starts with fresh randomness. A miss, a stale round or a forged proof pays nothing.
6. **Audit.** The UI publicly decrypts the finished round's treasure and checks every hint you got in that round against it.

## Fairness

- The treasure is fixed when the round starts, before any dig, by the protocol's on-chain FHE randomness. There is no server, no commit-reveal operator, and no admin function that can move or read it.
- After the round, its location is published through public decryption with a KMS proof. Every player can check that all of their hints were computed honestly (`renderAudit` in the UI, and the last test).
- Payouts depend on `FHE.checkSignatures`. A forged cleartext reverts (see the test `rejects a forged decryption result`).

Trust assumptions: Zama's KMS threshold and the coprocessors behave honestly. This is a hackathon build and has not been audited.

## Judging criteria → where to look

| Criterion                | Evidence                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gameplay & UX            | One screen, click to dig, colour hints, radar of remaining cells, a side-by-side "what a spectator learns" view, one-click claim, activity log with tx links |
| Confidentiality design   | Encrypted inputs + per-user ACL hints + targeted public decryption (see table above); `contracts/BlindDig.sol`                                               |
| Fairness                 | `FHE.randEuint8` treasure, KMS-verified claims, post-round public reveal + hint audit                                                                        |
| Functionality on Sepolia | `scripts/e2e-sepolia.mjs` runs deploy → digs → claim → finalize → reveal → audit against the live relayer/KMS; tx links below                                |
| Code quality             | `npm test` (6 tests on the FHEVM mock), typed custom errors, events, CEI payout                                                                              |

## Run it

```bash
npm install
npm test                                   # 6 tests on the FHEVM mock
node scripts/solver-sim.mjs                # the "why FHE" number

# Sepolia end-to-end (needs a funded key; deploys if no address is given)
npm run compile
PRIVATE_KEY=0x... node scripts/e2e-sepolia.mjs [contractAddress]

# Frontend
cd frontend && npm install
VITE_CONTRACT=0x... npm run dev            # or open the app with ?c=0x...
```

Deploy with Hardhat Ignition: `SEPOLIA_RPC_URL=... SEPOLIA_PRIVATE_KEY=... npm run deploy:sepolia`.

## Sepolia proof

A full round played on Sepolia with `scripts/e2e-sepolia.mjs` against Zama's live relayer and KMS (full log in [`docs/sepolia-e2e-run.txt`](docs/sepolia-e2e-run.txt)):

| Step        | Result                                                                    | Tx                                                                                                                 |
| ----------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Deploy      | `BlindDig(fee = 0.0001 ETH)`                                              | [0x7ceb…e5c5](https://sepolia.etherscan.io/tx/0x7cebb408843c1e57f7c27b6782372af519ddc81e865f5b5cb31f6bc35ac1e5c5)  |
| Dig (5,5)   | COLD · 195 cells left                                                     | [0x8bf8…f389](https://sepolia.etherscan.io/tx/0x8bf89ae02fc9832b94f4a121551fcdf74fa7b109bc11d47b6f3bbe0a803df389)  |
| Dig (10,11) | WARM · 47 left                                                            | [0xe341…4aa8](https://sepolia.etherscan.io/tx/0xe3418199fb5505d7b844a17302cffa0854b8b66347f077df0fbd42007ae74aa8)  |
| Dig (8,10)  | WARM · 18 left                                                            | [0xd7ec…0121](https://sepolia.etherscan.io/tx/0xd7ec51d36aba7dfc6a4706e65a4bedc43f4b90441ffb76e6ec27117d60210121)  |
| Dig (7,11)  | WARM · 5 left                                                             | [0x405e…9e3c](https://sepolia.etherscan.io/tx/0x405e3c542e95fd52ed765e1d2c110cd9d019631e10c8c5071839d26de5429e3c)  |
| Dig (8,13)  | **FOUND**                                                                 | [0x6773…70a7](https://sepolia.etherscan.io/tx/0x6773cc8561484b15aa96d841295dd91098ba56cf11da790ae649b308bea470a7)  |
| Claim       | hit flag made publicly decryptable                                        | [0xbed9…ec9](https://sepolia.etherscan.io/tx/0xbed957636c8072cd3ba4f33875330cb02025c7a488512c48eae536e51da2aec9)   |
| Finalize    | KMS proof verified on-chain, `RoundWon`, pot 0.0006 ETH paid              | [0x5df7…c55c2](https://sepolia.etherscan.io/tx/0x5df7463e40eb0a401b6a751d7897b9773bbcb2a8433ba9977e93faf731ad55c2) |
| Audit       | Round 1 treasure publicly revealed at (8,13); **5/5 private hints match** | (public decryption)                                                                                                |

The coordinates in the table come from the script's local log. On-chain, the dig transactions only carry ciphertext handles.

Gas on Sepolia: dig ≈ 2.18M, claim ≈ 0.18M, finalize ≈ 1.42M (finalize includes drawing the next round's encrypted treasure).

## Stack

`@fhevm/solidity` 0.14.9 · `@fhevm/sdk` 0.14 · Hardhat 3 + `@fhevm/hardhat-plugin-v3` · viem · Vite (vanilla TS).

## Limitations and next steps

- The pot is Sepolia ETH. The next step is paying out in a confidential ERC-7984 token (e.g. cUSDT) so prize sizes are private too.
- Activity is public metadata: anyone can see that an address dug, how often and when. They can't see where or what it learned.
- Claims are first-finalized-wins. Two players who find the treasure in the same block race on `finalize`.
- Not audited.

## License

MIT (contracts). The template's BSD-3-Clause-Clear notice is kept in `LICENSE`.

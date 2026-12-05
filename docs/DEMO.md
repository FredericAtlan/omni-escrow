# Omni-Escrow demo — 90-second script and video shot list

This page scripts the cockpit tour **Play the demo** (scenario S1, then S2) and a generic video shot list. The
submission video is the Pool project, scripted in `docs/VIDEO.md`. In the cockpit's words, the Homeowner is the locking
DAO (`dao` in the contracts), the Trade is the `beneficiary` and Who approves is the designated `signer`.

Two reproducible paths, each started with **a single click** and no keyboard input:

- **Real run**: the cockpit follows the real events indexed by the subgraph; this mode only reads. Each step shows its
  hash and its explorer link. The transactions of the demo are sent by the maintainer (or by the "paid on merge"
  workflow once enabled), never by the tour. (The wallet modes, "Plan your own" and the signed plan, are a different
  thing: they send transactions from the visitor's own wallet, on the visitor's click.)
- **Simulate**: the same demo as a local simulation (no network, no key), with pre-filled data.

Single source of durations: `apps/web/src/logic/demo-script.js` (steps `lock`, `proof`, `release`, `refund-lock`,
`refund`). The shots of the script below use these durations to the second (checked by `tests/demo-script.test.mjs`
and `tests/demo-timeline.test.mjs`). The graph animation durations are derived from them (`logic/animation.js`).

Schedule (`DEMO_TIMELINE`, the same in a scripted real run and in Simulate): the first step appears **from the click**
(0 s, no wait), then one step every 12 s, at a steady pace:

| Time (s) | Step | Path |
|---|---|---|
| 0 | `lock` — lock | success |
| 12 | `proof` — merge → signed proof | success |
| 24 | `release` — Reactive reaction → release, funds received | success |
| 36 | `refund-lock` — lock (accelerated deadline) | refund |
| 48 | `refund` — deadline passed → automatic refund | refund |
| 62 | end of the run, timer stopped | — |

Pre-filled demo data (`apps/web/src/logic/demo-data.js`): Homeowner `…da0a`, Trade `…be01`, Who approves `…519a`
(fictitious, readable public addresses), amount 50,000 USDC, a 7-day deadline for the success path and an
**accelerated** deadline (10 s) for the refund path in Simulate. No key, no mnemonic.

## Demo script (90 s)

**Play the demo** (home screen) starts the tour: scenario S1 then S2 on the scenario screen. The tour timer starts at
the click and is shown against the 01:30 budget; the full run (success then refund) stops at 01:02.
Budget: opening 10 s (before the click) + success path 36 s + refund path 26 s + closing 18 s = **90 s**.

### Opening

| Shot | Duration (s) | Step | On screen | Voice-over |
|---|---|---|---|---|
| #1 | 10 | — | Home screen at rest: Homeowner → ProofVerifier → reactive contract (Lasna) → DAOEscrow → Trade. Click **Play the demo**, in **Real run** or **Simulate** mode. | "A homeowner funds a job. Here, nobody clicks to pay: an on-chain proof and the Reactive Network take care of it." |

### Success path "paid on merge"

| Shot | Duration (s) | Step | On screen | Voice-over |
|---|---|---|---|---|
| #2 | 12 | `lock` | Homeowner → ProofVerifier edge animated ("lock / who approves"); closed padlock, LOCKED badge; step list: `FundsLocked` hash and Etherscan link (real run). | "The Homeowner locks 50,000 USDC in the escrow and names Who approves itself." |
| #3 | 12 | `proof` | PR merged on main; the workflow signs the proof (keccak256 of the merge SHA); `MilestoneVerified`, VERIFIED badge, hash and link. | "The developer merges the PR. The merge SHA becomes the proof, signed by Who approves and verified on-chain." |
| #4 | 12 | `release` | Particle ProofVerifier → reactive contract (Lasna) → DAOEscrow → Trade; open padlock, RELEASED badge; simulated notification toast "Trade Paid"; timer visible. | "The reactive contract on Lasna picks up the event and calls the escrow back: the funds go out, with no multisig and no human. The Trade is notified." |

### Refund path (deadline → CRON)

| Shot | Duration (s) | Step | On screen | Voice-over |
|---|---|---|---|---|
| #5 | 12 | `refund-lock` | Second escrow locked, short deadline displayed ("accelerated deadline: in 10 s" in Simulate). | "Second case: a milestone that is never delivered. Short deadline, no proof." |
| #6 | 14 | `refund` | Deadline passed; the reactive contract's CRON triggers the refund; DAOEscrow → Homeowner edge; REFUNDED badge; toast "Homeowner Refunded". | "Once the deadline has passed, the Reactive CRON refunds the Homeowner automatically, and only the Homeowner. A refunded escrow can never be released." |

### Closing

| Shot | Duration (s) | Step | On screen | Voice-over |
|---|---|---|---|---|
| #7 | 18 | — | Full step list (5 steps, hashes and links in a real run, "simulation" label in Simulate), timer stopped at 01:02, under 01:30. | "Lock, prove, release or refund: everything is on-chain, automatic and verifiable. Omni-Escrow." |

Conventions of the "paid on merge" proof: `proofHash = keccak256` of the UTF-8 bytes of the merge SHA string
(40 lowercase hexadecimal characters); the signed digest is the EIP-712 digest of `ProofVerifier` (domain
`OmniEscrowProofVerifier`, version `1`, type `Milestone(uint256 escrowId,bytes32 proofHash)`), signed raw (no
`personal_sign` prefix) by Who approves. Anyone can submit it; the workflow does. The reference vector
`tests/fixtures/proof-digest-vector.json` is checked identically by forge and by node.

In a real run, the actual waits (GitHub workflow run, indexing, CRON tick after the deadline) exceed the length of a
shot: the 90-second timer applies to the **edited video**. Waits are cut in editing; shot #6 can be filmed in Simulate
if the CRON has not ticked yet.

## Simulate mode (one click)

- **Simulate** then **Play**: runs the full demo as a simulation in a single click (no network, no key, no input).
  First step shown from the click, then the schedule above. Same sequence of states on every run
  (LOCKED → VERIFIED → RELEASED, then LOCKED → REFUNDED), same duration (62 s, under the 90 s budget), simulated notification
  toasts on release and refund.
- **Automatic switch**: in a real run, if a step does not arrive within 15 s (per-step timeout), the cockpit switches
  to Simulate on its own and finishes the demo as a simulation; a banner says so. Time already spent waiting counts
  toward the step: the demo does not get longer.
- **Switch to Simulate**: button available during a real run, to switch in one click without waiting.
- **Replay**: restarts the last run from the beginning, in one click.
- In Simulate, no step shows an explorer link: the "simulation" label replaces the hash.

## Video shot list (video < 3 min)

Generic cut built on the tour above. The submission video itself is the Pool project, 90 s (`docs/VIDEO.md`).
1280×720 format. Full-screen cockpit (the graph refits itself, readable nodes), visible cursor, sound off during dead
time. The video is recorded and published by the maintainer.

| Shot | Duration (s) | What is shown | Voice-over |
|---|---|---|---|
| Hook | 12 | "Omni-Escrow" title, then the cockpit at rest. | "Money for a job sits locked until someone signs it off. What if proof of the work were enough to get paid?" |
| Problem | 15 | Homeowner → escrow → proof → Reactive → Trade diagram (cockpit graph). | "Today you need human signers, delays and trust." |
| Architecture | 18 | Tour of the nodes: ProofVerifier (Sepolia), reactive contract (Lasna), DAOEscrow; The Graph mentioned. | "A signed proof, a reactive contract that listens, an escrow that releases or refunds." |
| Demo | 90 | The 90-second script above (edited real run, or one-click Simulate), timer on screen. | Text of the demo script. |
| Paid on merge | 15 | The `.github/workflows/paid-on-merge.yml` workflow and the `--dry-run` output (proofHash, digest, signature). | "The proof is the merge: a commit SHA, hashed, signed and submitted automatically." |
| Closing | 12 | Full step list, Reactive and The Graph logos. | "Omni-Escrow: money that pays on proof, with no human friction." |

Total: 162 s (< 180 s).

## Live procedure (maintainer)

Run by the maintainer only: the tour's Real run deploys nothing, sends no transaction and handles no key. Details and
commands: `docs/RUNBOOK.md`, sections "Live demo" and "Enabling paid-on-merge".

Variables cited by name (values kept outside the repository):

| Variable | Where | Role |
|---|---|---|
| `VITE_SUBGRAPH_URL` | root `.env` | subgraph URL read by the cockpit; without it, **Real run** is unavailable |
| `PROOF_SIGNER_PRIVATE_KEY` | GitHub secret | key of Who approves, the signer designated by the Homeowner at the lock of the demo escrow |
| `RPC_URL` | GitHub variable | RPC endpoint of the `ProofVerifier` chain |
| `PROOF_VERIFIER_ADDRESS` | GitHub variable | address of `ProofVerifier` |
| `ESCROW_ID` | GitHub variable | demo escrow proven by the merge |
| `PAID_ON_MERGE_ENABLED` | GitHub variable | `true` to enable the workflow (otherwise it is skipped) |

Checks before filming:

- [ ] Success-path escrow locked by the Homeowner with Who approves = the address of `PROOF_SIGNER_PRIVATE_KEY` (never
  the locking wallet: `SignerIsPayer`); its number copied into `ESCROW_ID`.
- [ ] `node scripts/paid-on-merge/submit-proof.mjs --dry-run --chain-id 11155111` prints proofHash and digest (it reads
  `PROOF_VERIFIER_ADDRESS`, `ESCROW_ID` and `MERGE_COMMIT_SHA` from the environment; without `--chain-id` the digest is
  computed for chain 31337, the chain of the test vector). With `--live`, the script itself checks that the local digest
  equals `ProofVerifier.digest` and that the key is the signer designated at the lock (`signerOf`).
- [ ] `node scripts/demo-preflight.mjs` (read-only, no key) reports OK, WARN or BLOCK for the state of the three testnet
  stacks: reactive contract funded, no debt, callback gas, subgraph up to date.
- [ ] Refund-path escrow locked with a short deadline. The demo CRON interval is fixed when the reactive contract is
  deployed (`REACTIVE_CRON`, runbook loop step 3; `cronTopic()` is immutable): 100 blocks, about 2 minutes, in the
  current deployment (`reactiveCron` of `deployments/testnet.json`).
- [ ] Cockpit started with `VITE_SUBGRAPH_URL`: **Real run** available; each step shows a clickable hash to the
  explorer.
- [ ] Rehearsal in Simulate (one click) timed under 01:30.

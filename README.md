# Reactive Omni-Escrow

**Lock a budget once. A validated proof of delivery pays out on its own; no proof by the deadline, and the money comes
back on its own, as long as its Reactive relay is funded. Nobody presses pay, no server to keep running.**

**Videos:** [main demo (2:56)](https://youtu.be/zZdmzXBV6yY) · [Signed plan add-on (1:12)](https://youtu.be/dVxXch6JdhY), recorded after the main demo.

- **The problem.** You pay for work that you validate yourself, step by step, over months. Either you pay up front and
  hope, or the Trade waits for you to send the money, and a step that is never delivered means chasing a refund. An
  escrow contract holds the money but never acts alone: a person, a bot or a server must call it at the right time.
- **The solution.** The Homeowner locks the budget once, one escrow per step. A signature from Who approves pays the
  Trade; a deadline that passes with no approval sends the money back to the Homeowner. A reactive contract on Reactive
  Lasna watches Ethereum Sepolia and makes both calls: no keeper, no server.
- **Delivered and proven on testnet** (Ethereum Sepolia + Reactive Lasna, contracts v3, test USDC). Three ways to pay,
  each played for real: *Pay per task* (Pool project, escrows #40 to #45), *Continuous payment* (kit project, streams
  #1 to #3) and *Signed plan* (two recorded cases, escrows #91 to #96 and #97 to #99). Plus eleven "what if" scenarios,
  six forged or late approvals rejected on-chain, nine review findings fixed and redeployed.
- **Check it in three clicks, no wallet.** In the [Proofs](#proofs-live-on-testnet) table: (1) the `submitProof()`
  transaction on Etherscan, which emits `MilestoneVerified`; (2) the Reactive transaction on Reactscan, the reaction on
  Lasna; (3) the `releaseFunds()` callback on Etherscan, which emits `FundsReleased`: the Trade is paid, nobody pressed
  pay. Or run the cockpit locally and press "Check the proofs" on any card (see [Quick start](#quick-start)).
- **Not done yet, said up front.** The signed plan's signatures are verified by the cockpit, not by the contract;
  penalties move in steps; cross-chain settlement is not delivered. The short list is in
  [What is not done yet](#what-is-not-done-yet).

## For the judges (2-minute read)

Three loops on testnet, in order, with block times (UTC, 20 Nov 2026, contracts v3). After the lock, the only human
act is the approval itself (or, in loop 3, the Homeowner's decision to stop); the payment, the refund and the pause
are never pressed by anyone. The Sepolia block times were read back from the chain. The transactions of loops 1 and 2 are in [Proofs](#proofs-live-on-testnet) below.

1. **Approval → payment** (escrow #54, 5 test USDC)
   - 22:30:48 — budget locked on Ethereum Sepolia
   - 22:31:12 — the signed approval is submitted (`submitProof`, emits `MilestoneVerified`)
   - 22:31:12 — Reactive Lasna reacts and requests the callback
   - 22:31:36 — `releaseFunds()` pays the Trade on Sepolia, 24 s after the approval
2. **Deadline → refund** (escrow #55, 5 test USDC, never approved)
   - 22:31:00 — budget locked
   - 22:36:40 — after the deadline, a Reactive CRON tick: the relay requests the refund
   - 22:36:48 — `refundExpired()` sends the 5 test USDC back to the Homeowner
3. **Silence → pause** (kit project P4, landscaper stream #2; check-in window 60 s on testnet)
   - 22:11:12 — stream opened
   - 22:12:24 — last check-in by the landscaper
   - 22:13:48 — no check-in: Reactive pauses the stream
   - 22:14:00 — the Homeowner stops it: 0.066 test USDC paid for the time that flowed, 0.034 back

Measured on 21 Nov 2026 over the two main stacks (v2 and v3), `node scripts/loop-metrics.mjs`: 101 releases, 12 s median
after the approval, and 219 CRON refunds, 149 s median after the deadline. The script reads the public subgraph, so a
re-run today counts the runs made since (the medians hold).

## Three ways to pay

The home page of the cockpit shows three cards, one per way to pay. All three run on the same Reactive loop.

| | **Pay per task** | **Continuous payment** | **Signed plan** |
|---|---|---|---|
| Card title | "I pay each trade when its step is done" | "I buy the kit and hire the trades" | "I lock my money, we agree on penalties, then each step is paid on time" |
| Rule | One escrow per step. Released when Who approves signs; refunded by the Reactive CRON if the deadline passes. | A Trade is paid by the second, up to a cap. Reactive pauses the stream when the Trade stops checking in. | Homeowner, Trade and Who approves sign one plan before any money is locked. A late part of a step goes back to the Homeowner by Reactive. |
| Contract | `DAOEscrow` | StreamEscrow and StreamReactiveRelay | `DAOEscrow` (same deployed contract) |
| Played on testnet | Pool project, escrows #40 to #45 | Kit project (P4): streams #1 to #3, escrows #46 to #51 | Two cases: escrows #91 to #96 and #97 to #99 |
| Card buttons | See the plan · Watch in 3D · Check the proofs | See the plan · Watch in 3D · Check the proofs | How it works · Check the proofs · Plan your own |

"See the plan" opens the plan view and "Watch in 3D" the 3D replay, both on the separate page `apps/web/pool-3d.html`
(three.js served from a local copy in `apps/web/vendor/three/`, license in `apps/web/licenses/`; no CDN). "Check the
proofs" opens the recorded run with every transaction linked to its explorer; on the Signed plan card it opens a menu of
the two recorded cases.

### Pay per task: the Pool project

A Homeowner has a pool built and plans the building schedule once: five escrows locked together, one per step, each
paid to its Trade when Who approves signs the finished step.

| Step | Share of the budget | Trade |
|---|---|---|
| Deposit | 30 % | Pool builder |
| Excavation | 20 % | Excavation crew |
| Pool shell & liner | 25 % | Pool builder |
| Filtration, pump & heating | 15 % | Heating installer |
| Handover | 10 % | Pool builder |

Played on testnet on 20 November: escrows #40 to #45, a 1.00 test USDC budget. Five Trades were approved and paid by the
reactive loop. The first heating installer never delivered: at the deadline, the Reactive CRON refunded that step (#43)
with nobody stepping in, and the Homeowner locked the same 0.15 again for a new heating installer (#45), who was
approved and paid. After the lock, the Homeowner's only actions were five approvals and one re-lock. Every transaction
hash is in `deployments/testnet.json` (key `liveScenarios.P1R`); the other scenarios of the cockpit are "What if…?"
variants of the same rule.

### Continuous payment: the kit project

Some work has no clean deliverable to approve: digging through rock, landscaping. The Trade is paid by the second while
the work goes on; the budget is a cap, not a countdown, and what has streamed belongs to the Trade. Played on testnet on
20 November (P4, "I buy the kit and hire the trades"): a 1.00 test USDC budget, eight steps and seven Trades. The
Homeowner buys the kit and the materials directly (eight purchases, 0.45), five Trades are paid per task (0.35) and two
by the second (0.20). The landscaper checked in on day 1, then stopped: Reactive paused the stream on its own, the
Homeowner stopped it (0.066 kept by the landscaper, 0.034 back), and a second landscaper finished. Specification:
[docs/STREAM-SPEC.md](docs/STREAM-SPEC.md). In the cockpit, P4 is replayed from its recorded run, not yet played with
your own wallet.

### Signed plan

"Plan your own" on the Signed plan card opens a page in five stages (Plan, Wallets, Sign, Lock, Follow). It starts from
the last recorded plan, with the next project name; the Homeowner is the connected wallet, the Trade and Who approves
are left empty. The Homeowner drafts the steps,
the amounts, a planned date and a final date per step, a late penalty and Who approves. The Trade accepts the plan or
proposes a change; every version has its own fingerprint, so a change needs every signature again. Three different
wallets sign the same plan with EIP-712 (Homeowner, Trade, Who approves), then the Homeowner locks the budget. Signing is
a message, not a transaction. It needs a wallet, three accounts and test money only.

Why this plan: the Homeowner locks the whole budget up front, with no certainty that the work will be done, or done on
time, and in return both sides negotiate penalties for lateness. The Trade gets the certainty of being paid, because the
money is already locked. A third party signs off each step; it holds no money and sets no penalty. The plan does not
remove the risk, it prices it: the penalty is capped at half a step.

The penalty is a ladder, on the contracts already deployed: each step is locked as one main escrow plus a few small
parts, each with its own deadline (the planned date, then one more every interval). Approved before the planned date,
the Trade is paid in full. Every part whose deadline passes goes back to the Homeowner through the Reactive CRON, and
past the final date everything left comes back. At most half of a step can be lost. In both recorded cases a step is
0.27 in the main escrow plus two parts of 0.015 (5 % each), with deadlines counted in minutes from the lock.

Played on Ethereum Sepolia on 3 December, in two cases that the "Check the proofs" menu opens (registry keys
`liveScenarios.SP1` and `SP2` in `deployments/testnet.json`):

| Case | Escrows | What happened |
|---|---|---|
| A · Slight delay (Bathroom, two steps) | #91 to #96 | Step 1 approved on time. Step 2 approved after its first part expired: five escrows paid, that part (#95) refunded. |
| B · Very late (Kitchen, one step) | #97 to #99 | Approved very late: the main escrow paid, both late parts refunded to the Homeowner. |

Both cases were sent in two stages because the public RPC refused a transaction mid-run; every transaction is on the
chain, and the deadlines are those of the plan. Each approval carries the fingerprint of the signed plan on the chain.
This card was added after the demo video was recorded.

### Quick test, one wallet

Under "Your projects", "Quick test (one wallet)" is the older form: it builds your own plan (steps, amounts, Trades,
deadlines) and locks every step with your wallet, with no signed plan: one confirmation when the wallet can batch calls,
otherwise one per call. By default you approve each finished step yourself. To keep the test simple, one wallet plays both
the Homeowner who orders the work and the Trade who does it. The contract refuses an approval from the wallet that pays,
so a key created in your browser tab signs the approval and your wallet sends it (keep the tab open until you approve: a
reload erases that key). Optionally, a trusted third party (an architect, a site manager) approves from their own
wallet. The tracking page says, one step at a time, what to do now and which account to connect.

Played on testnet on 2 December: escrow #90 approved from the tab and paid by Reactive 24 s later (default mode); #89
approved by a third party and paid 36 s later; #86 to #88 never approved and refunded by the Reactive CRON at their
deadline. These five escrows are read from the public subgraph (see `subgraph.queryUrl` in `deployments/testnet.json`),
not listed in the registry file. Your projects are kept in your browser for 30 days and can be downloaded as JSON for
audit.

## The problem

You pay for a delivery that you validate yourself: a grant milestone, a freelance job, a building step, a pull request
on your own repository. The rule is simple: if the work is validated, pay; if nothing is validated by the deadline, take
the money back.

Enforcing that rule usually means staying online. Someone has to notice the validation and send the payment, or notice
the deadline and claw the budget back. On-chain, the funds wait in a contract, but a contract never acts on its own: a
person, a keeper bot or a server still has to call it at the right time, and across chains you need a relayer
too. If that person or that server is not there, the money is stuck.

## The solution

- You (the buyer: the Homeowner in the pool story, a DAO in the first demo) lock the budget in `DAOEscrow` with `lock()`.
  In the same call you designate the key that will validate the delivery and set a deadline. Nobody else, not even the
  contract owner, can change that key.
- The designated key signs the validation (EIP-712); anyone submits it to `ProofVerifier` with `submitProof()`. The
  signature is checked on-chain and `MilestoneVerified` is emitted. The key can be yours, a co-signer's or a multisig:
  Omni-Escrow only checks a signature.
- A reactive contract on Lasna, `EscrowReactiveRelay`, picks up that event and calls `releaseFunds()` back on the
  escrow: the payment follows the validation and nobody presses pay.
- Once the deadline has passed with no validation, the reactive contract's CRON calls `refundExpired()`: you, and only
  you, get the budget back.
- Only the Reactive callback proxy can release or refund. An escrow has exactly two outcomes: once refunded it can never
  be released, once released it can never be refunded.

Escrow states: LOCKED, VERIFIED, RELEASED, REFUNDED.

## How it works: the reactive loop

Release path (validation delivered) and deadline path (no validation):

```
lock → proof → MilestoneVerified → Lasna → releaseFunds
deadline → CRON → refundExpired
```

```
 Ethereum Sepolia                          Reactive Lasna                         Ethereum Sepolia
 ────────────────                          ──────────────                         ────────────────
 buyer ── lock() ──► DAOEscrow (LOCKED)
 designated key ── submitProof() ──► ProofVerifier
                                │ MilestoneVerified (origin event)
                                └──────────────► EscrowReactiveRelay ── callback ──► DAOEscrow.releaseFunds()
                                                  │                                   FundsReleased (RELEASED)
                                                  │ CRON tick (deadline passed)
                                                  └────────────── callback ──────────► DAOEscrow.refundExpired()
                                                                                      FundsRefunded (REFUNDED)
```

1. **Origin event on Sepolia.** `ProofVerifier` emits `MilestoneVerified` once the signature of the designated key
   checks out.
2. **Reaction on Lasna.** `EscrowReactiveRelay` is subscribed to that event. It reacts by requesting a callback to the
   escrow. It also keeps a registry of open deadlines and subscribes to the Reactive CRON only while at least one escrow
   is open, so an idle escrow costs nothing.
3. **Callback on Sepolia.** The Reactive callback proxy calls `releaseFunds()` (or `refundExpired()` after a CRON tick
   past the deadline) on `DAOEscrow`, which emits `FundsReleased` (or `FundsRefunded`).

If Reactive goes silent, nothing stays stuck: anyone can record the verification (`recordVerification()`), the
beneficiary then claims the funds after a delay (`claimFallback()`), you can still `refund()` after the deadline, and a
late callback is skipped (`CallbackSkipped`).

The loop is automatic while the relay is funded. If it runs dry it misses events; on the second version, after a
top-up a party called `resyncTerms` once per missed escrow (run E4); the third version, deployed on 20 November, does
it on its own. Measured on our testnet runs (main stacks v2 and v3, `node scripts/loop-metrics.mjs`, 21 November): a
release follows the approval in 12 s (median), 24 s (p90), 48 s at worst, over 101 releases; a CRON refund lands 149 s
after the deadline (median), 317 s (p90), 425 s at worst, over 219 refunds. While a relay was dry (E4 stack), a refund
waited up to 85 minutes.

The Graph indexes every step (`FundsLocked`, `MilestoneVerified`, `FundsReleased`, `FundsRefunded`…) and the XYFlow
cockpit shows it.

## What ships today (v1, then v2 on testnet)

- **Reactive core.** Lock with a deadline and a validation key designated by the buyer. EIP-712 signed validation.
  Reactive release `releaseFunds()` and automatic CRON refund `refundExpired()`. Deadline extension `extendDeadline()`
  by the buyer.
- **Safety nets.** Fallback when Reactive is silent (`recordVerification()` then `claimFallback()`), manual `refund()`
  after the deadline, late callbacks skipped (`CallbackSkipped`). Callback gas management (`coverDebt()`, alert
  threshold).
- **Three ways to pay.** Pay per task, Continuous payment and Signed plan, described [above](#three-ways-to-pay).
- **Security reviews.** Reports in `docs/security/`; what the November review changed, now deployed, is listed in
  [Fixed after the November review](#fixed-after-the-november-review).
- **Eleven scenarios played on testnet** (Sepolia ↔ Lasna), each replayed in order and shuffled
  (`scripts/replay-campaign.mjs`), with no key in the repository:

  | Group | Scenarios |
  |---|---|
  | The agreement is kept | S1 happy path · S2 automatic refund · S4 deadline extension · S5 manual refund · E3 extension saves the grant |
  | Someone cheats | S3 forged proof · E2 race against the deadline (late proof rejected on-chain) · E6 fraud, then a valid proof |
  | The infrastructure fails | E1 Reactive outage and recovery · E4 reactive contract runs dry · E5 deadline avalanche (25 refunds) |

- **"Paid on merge".** A GitHub Actions workflow signs the merge commit SHA of a pull request and submits it as the
  proof: lock a budget for work on your own repository and get paid when the PR is merged. It ships disabled; you enable
  it on your repository (see [docs/RUNBOOK.md](docs/RUNBOOK.md)).
- **Operations.**
  - The Graph subgraph: `packages/subgraph`.
  - XYFlow cockpit. Each scenario screen has three modes: Simulate (expected result, offline), Real run (our own
    testnet run, replayed read-only, at the measured pace given above) and Your wallet (play the scenario with your own
    Sepolia wallet, a little Sepolia ETH and 1 test USDC that comes back to you): [apps/web/README.md](apps/web/README.md).
  - Notifications: browser notifications in the cockpit; `packages/notifier` (Push protocol) ships and is tested in
    simulation.
- **Simulation first.** Everything runs in a local simulation first, with no network and no key. Moving to the real
  network is described in [docs/RUNBOOK.md](docs/RUNBOOK.md).

The full module specification is in [docs/ESCROW-SPEC.md](docs/ESCROW-SPEC.md); the 90-second demo script is in
[docs/DEMO.md](docs/DEMO.md); the Reactive bridge is described in [docs/REACTIVE-BRIDGE.md](docs/REACTIVE-BRIDGE.md) and
the architecture boards in [docs/architecture/](docs/architecture/01-overview.md).

## Proofs (live on testnet)

The values below are filled in by `scripts/readme-proofs.mjs` from `deployments/testnet.json` (v3, latest proof run on 2026-11-20, escrows 54 and 55).
Each transaction was verified on-chain before entering the allowlist of the secret scanner.
A value that was not recorded is never made up.
Copies of these explorer pages, in case an explorer is down: [docs/captures](docs/captures/README.md).
Every contract stack deployed since the start (v1 to v3, with the dedicated E1 and E4 stacks): [docs/CONTRACTS.md](docs/CONTRACTS.md).

| Slot | Description | Value |
|---|---|---|
| `SEPOLIA_DAO_ESCROW_ADDRESS` | DAOEscrow address on Ethereum Sepolia | [`0x4625d07fD20c4325D80E54A8d38E4De93915c6De`](https://sepolia.etherscan.io/address/0x4625d07fD20c4325D80E54A8d38E4De93915c6De) |
| `SEPOLIA_PROOF_VERIFIER_ADDRESS` | ProofVerifier address on Ethereum Sepolia | [`0x6F3ABfa7ca696b09ab6437B7e43C2Ea816fC64a5`](https://sepolia.etherscan.io/address/0x6F3ABfa7ca696b09ab6437B7e43C2Ea816fC64a5) |
| `LASNA_REACTIVE_CONTRACT_ADDRESS` | Reactive contract address on Reactive Lasna | [`0xb4B2Fe9dDd0232284FACcb1FA17Fe38D233dC0e9`](https://lasna.reactscan.net/address/0xb4B2Fe9dDd0232284FACcb1FA17Fe38D233dC0e9) |
| `TX_SOURCE_MILESTONE_VERIFIED` | Origin transaction: `submitProof()` emitting `MilestoneVerified` (Sepolia) | [`0x88f0898809970b37ba721588eeba9a84910b31e6706e44e7d74fba5583f5e11c`](https://sepolia.etherscan.io/tx/0x88f0898809970b37ba721588eeba9a84910b31e6706e44e7d74fba5583f5e11c) |
| `TX_REACTIVE_LASNA` | Reactive transaction on Lasna | [`0xa4121258784f5e1a731bea8abb93bba8a40e4b702a259e3a13054f738e320680`](https://lasna.reactscan.net/tx/0xa4121258784f5e1a731bea8abb93bba8a40e4b702a259e3a13054f738e320680) |
| `TX_CALLBACK_RELEASE_FUNDS` | Callback `releaseFunds()` emitting `FundsReleased` (Sepolia) | [`0x270ee895764f43fe02a6e39b4c166c3ee9024610943f8f2ce95ad09fb8eb76ea`](https://sepolia.etherscan.io/tx/0x270ee895764f43fe02a6e39b4c166c3ee9024610943f8f2ce95ad09fb8eb76ea) |
| `TX_CRON_REFUND_EXPIRED` | CRON refund `refundExpired()` emitting `FundsRefunded` (Sepolia) | [`0xa6fffb37ffe2f7f5461620958cde39f80197cce0b5433644582e99dfdd017cc7`](https://sepolia.etherscan.io/tx/0xa6fffb37ffe2f7f5461620958cde39f80197cce0b5433644582e99dfdd017cc7) |
| `DEMO_VIDEO_URL` | Demo video (2:56) | https://youtu.be/zZdmzXBV6yY |

Every other run (Pool project, kit project, signed plan, fraud attempts, the eleven scenarios) is recorded with its
transaction hashes in `deployments/testnet.json` (keys `liveScenarios.*`). The demo video predates the Signed plan.

## What is not done yet

Said plainly, so that nothing in this repository is read as more than it is.

- **Signatures are not checked by the contract.** In the Signed plan, the three EIP-712 signatures are verified by the
  cockpit page only; the deployed contracts do not check them.
- **Penalties move in steps, not day by day.** Each late part has its own deadline; there is no continuous clock.
- **Lateness is measured at the approval.** It is the moment Who approves signs off, not the moment the Trade says the
  work is done.
- **The plan's fingerprint reaches the chain at the first approval.** Nothing about the plan is on the chain when the
  money is locked, and a part refunded for lateness never carries it.
- **One Trade per plan.**
- **Cross-chain settlement is not delivered.** Proof and funds are on the same chain (Ethereum Sepolia); only the reaction
  runs on Lasna.
- **No dispute path.** Who approves is a key the buyer designates, and nothing on-chain stops it from being a wallet the
  Homeowner controls (`lock()` only refuses the paying wallet itself). A dispute window with simple arbitration is on the
  roadmap.
- **The relay must stay funded.** It is what removes the server; while it is dry, `refund()` and `claimFallback()` stay
  open.
- **Continuous payment is replayed, not played with your wallet.** One recorded run (P4) proves it.
- **Test money only.** Test USDC on Sepolia; the story speaks in shares of the budget, not real prices. The home-works
  case comes from feedback from a potential user, not a customer: there is no user study.

The accepted limits of the contracts are in the second table of
[Fixed after the November review](#fixed-after-the-november-review).

## Quick start

### Simulation mode (no network, no key)

Prerequisites:
- Node.js 20 or newer;
- git;
- Foundry (`forge`).

The repository uses Foundry only for the contracts. One-time setup at the root of a clone:

```bash
forge install foundry-rs/forge-std --no-git
forge install Reactive-Network/reactive-lib-omni --no-git
grep -qs '^@reactive/' remappings.txt || echo '@reactive/=lib/reactive-lib-omni/' >> remappings.txt
npm install --no-save --no-package-lock --no-audit --no-fund @graphprotocol/graph-cli@0.98.1 @graphprotocol/graph-ts@0.38.2 react@19.3.1 react-dom@19.3.1 @xyflow/react@12.12.1 @noble/curves@2.4.0 @noble/hashes@2.4.0 vite@8.3.8 @vitejs/plugin-react@6.3.0 @pushprotocol/restapi@1.7.32 ethers@5.8.0
```

Then start the cockpit; its home page shows the three cards:

```bash
cd apps/web
../../node_modules/.bin/vite
```

The cockpit is served at `index.html` and the 3D replay at `pool-3d.html`. The production build
(`vite build` in `apps/web`) produces both pages in `apps/web/dist`; `node scripts/opsec/build-pages-check.mjs` checks
that they load no remote resource (scripts, styles, fonts and three.js are all local).

A clean-clone install can be checked offline with `npm run opsec:clean-clone`: it clones the repository into a
temporary folder, links the already installed `lib/` and `node_modules/`, runs the test command, then cleans up.

### Testnet mode (Sepolia + Reactive Lasna)

Keys stay outside the repository, in `~/.config/omni-escrow/testnet.env` (or the file named by
`OMNI_ESCROW_ENV_FILE`); the variable names are listed in [docs/CHECKLIST_KEYS.md](docs/CHECKLIST_KEYS.md). Each
transaction asks for your confirmation:

```bash
scripts/deploy-testnet.sh --dry-run   # full simulation against the real networks: no key, no transaction
scripts/deploy-testnet.sh             # deploys ProofVerifier, DAOEscrow and the reactive contract
scripts/proof-run.sh                  # one release through Reactive and one automatic CRON refund
```

The step-by-step procedure, the manual commands and the checks are in [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Reproduce the local simulation

One command, at the root, with no network and no key, once the setup above is done:

```bash
forge test -vv && node --test
```

It replays the full loop in simulation. The Reactive system contract and the Callback Proxy are replaced by mocks. The
tests cover the release, the CRON refund, the fallback claim, the simulated subgraph, the cockpit and the notifier. The
full test command adds `graph codegen`, `graph build` and the cockpit build: see `package.json` and
[docs/RUNBOOK.md](docs/RUNBOOK.md), "LOCAL_SIM mode" section.

## Repository layout

| Path | Content |
|---|---|
| `packages/contracts` | Foundry project: `DAOEscrow`, `ProofVerifier`, the reactive contract `EscrowReactiveRelay`, the stream contracts, deployment scripts, tests (unit, fuzz, invariants, security) |
| `packages/subgraph` | The Graph subgraph and a local GraphQL mock |
| `packages/notifier` | Notification builder (Push protocol), simulated by default |
| `packages/reactive` | Notes on the reactive contract, which lives in `packages/contracts` |
| `apps/web` | XYFlow cockpit (Vite + React): the home page with its three cards, the scenario screens (Simulate, Real run, Your wallet), the Signed plan pages; `pool-3d.html`, the 3D page |
| `deployments` | Public addresses and transactions of the testnet deployments; the full list of stacks is in [docs/CONTRACTS.md](docs/CONTRACTS.md) |
| `config` | Variable names (`sponsors.json`, `env.example`), scenario lists |
| `scripts` | Deployment, proof runs, replay campaigns, repository checks |
| `docs` | Specification, runbook, demo script, Reactive bridge, architecture boards, security reviews |
| `tests` | Node test suite (`node --test`) |

## Security

- No secret in the repository: values go through named environment variables
  ([docs/CHECKLIST_KEYS.md](docs/CHECKLIST_KEYS.md)).
- Security review of the contracts, with threat model, fuzzing and invariants:
  [docs/security/SECURITY-REVIEW.md](docs/security/SECURITY-REVIEW.md), and a second review of the resync mechanism:
  [docs/security/RESYNC-REVIEW.md](docs/security/RESYNC-REVIEW.md). The medium findings of those two reviews that
  affect the same-chain deployment were fixed and deployed in v2; one medium item (N-6) only applies to the future
  cross-chain version. Later findings are fixed and deployed in v3 (20 November):
  [Fixed after the November review](#fixed-after-the-november-review).
- A pre-publication check (`npm run opsec:airlock`) scans the whole history and the exported tree (keys, tokens,
  `.env` files, local paths, e-mail addresses), runs a lexical audit and checks this README and the license.

## Fixed after the November review

The contracts live on testnet are the third version (`deployments/testnet.json`), redeployed on 20 November. A review
in November found the weaknesses below. Those in the first table are fixed in this version, with tests; the second
version (`deployments/archive/testnet-v2.json`, still used by the E1 and E4 stacks) has them. Those in the second
table are accepted: the third version does not remove them.

| Fixed in the third version | Second version | Third version (deployed) |
|---|---|---|
| A paused stream, or one under a long warranty, keeps the stream relay's CRON billed | present | paused streams leave the list; long warranties are parked |
| A Homeowner pause can freeze the holdback the Trade has earned | present | pauses share a 30-day budget, then the Trade can end the stream |
| Tiny escrows can drain the shared callback reserve | present (0.001 USDC minimum) | 0.01 USDC minimum and a callback fee paid at `lock()` |
| The owner can withdraw the callback reserve and change the fallback delay of approved steps | present | delay frozen at lock; a reserve kept per open escrow |
| A missed approval leads to endless refund requests | present | requests bounded; a refund that finds the proof verified becomes a release |
| After a dry spell, a top-up alone does not bring missed escrows back | present: one `resyncTerms` per escrow (run E4) | the relay revives them after a top-up |
| A token that refuses the recipient locks the funds | present | the payment is credited and withdrawable to another address |
| Deadline extensions are not limited | present | cooldown and cap on `extendDeadline` |
| Who approves can be the Homeowner's own wallet | present | `lock()` refuses a signer equal to the payer |

| Accepted limit | Why |
|---|---|
| The relay must stay funded in lREACT | it is what removes the server; while it is dry, `refund()` and `claimFallback()` stay open |
| Who approves can still be a wallet the Homeowner controls; the Trade has no dispute path | the contract checks a signature, not a person; a dispute window is on the roadmap |
| The warranty holdback is a deferred payment, never clawed back by the Homeowner | on the deployed contracts it is held pro rata of what has streamed, also when the Homeowner stops the stream |
| Proof and escrow on the same chain | cross-chain settlement is on the roadmap |
| Fee-on-transfer tokens are not supported | the escrow pays out the recorded amount; it is deployed with test USDC (EURC next), which charges no transfer fee |
| A stream opened while the stream relay is dry, or before it subscribed, is never watched | the Homeowner can still stop the stream and the Trade can still claim; keep the relay funded before opening streams |

## Roadmap

Done: v2 (EIP-712 validation, safety nets, security review, eleven scenarios on testnet), then v3 (review fixes
redeployed on 20 November), pay by the second and the signed plan. Next:

- **Signed plan, on the contract.** A contract that checks the three signatures, anchors the plan at the lock and counts
  the days; several Trades per plan.
- **Cross-chain settlement.** The same rule settles an agreement across chains: the validation on one chain, the funds
  on another.
- **Product.**
  - Several milestones per escrow.
  - Replacement of the validation key by the buyer while the milestone is locked.
  - Disputes within a bounded window, with simple arbitration.
- **Standard.** Become the last step of automated delivery workflows between parties: deliver, validate, get paid.
  Generalized "paid on merge", Safe-based governance.

Each increment keeps the reactive loop green. Nothing that is shipped gets broken later (see
[docs/ESCROW-SPEC.md](docs/ESCROW-SPEC.md), sections 11 and 12).

## Timeline

Built during the Reactive Omni Buildathon, from November 11, 2026 ("Set It and Forget It" track). The on-chain
deployment records in `deployments/` are timestamped evidence: each one carries its `deployedAt` time and the hashes of
its funding transactions (`callbackDeposit.tx`, `setFallbackDelayTx`), which can be checked on the explorers.

| Date (2026) | Milestone | Evidence |
|---|---|---|
| Nov 11 | Repository scaffold: monorepo, Foundry project, secret scanning, key checklist | — |
| Nov 12 | Escrow contracts and the Reactive bridge; first testnet deployment (v1) at 19:03 UTC and first release + CRON refund proofs | `deployments/archive/testnet-20261113T234027Z.json` |
| Nov 12–13 | Subgraph, notifier and cockpit | `packages/subgraph`, `packages/notifier`, `apps/web` |
| Nov 13 | Redeployment v1.5 at 23:45 UTC: the reactive contract subscribes to the CRON only while an escrow is open | `deployments/archive/testnet-20261114T103814Z.json` |
| Nov 14 | Dedicated stacks for the outage (E1) and dry-reserve (E4) scenarios, 08:24–08:27 UTC | `deployments/archive/testnet-outage-v1.json`, `deployments/archive/testnet-dry-v1.json` |
| Nov 14 | Security review fixes and redeployment v2 at 10:38 UTC (dedicated stacks at 10:40 UTC) | `deployments/archive/testnet-v2.json`, `deployments/testnet-outage.json`, `deployments/testnet-dry.json` |
| Nov 14 | Three replay campaigns of the eleven scenarios on testnet, in order and shuffled; each pass also replays the release and CRON refund proof, recorded with its escrow ids and transactions | `proofsHistory`, `proofs` and `liveScenarios` in `deployments/archive/testnet-v2.json` |
| Nov 15 | First demo video, replaced by the Dec 2 video; the Pool project: five steps locked at once, one escrow per step | — |
| Nov 16 | Pool project played on testnet: the heating is never delivered, refunded by the CRON, then locked again for a new installer; 3D replay of the run | `pool-3d.html` |
| Nov 17 | Paying by the second: the stream contract and its reactive relay, which pauses a stream when the Trade stops checking in; reviewed before deployment | `docs/STREAM-SPEC.md`, `docs/security/STREAM-SECURITY-REVIEW.md` |
| Nov 18 | The kit project (P4) played on testnet, and the Pool project replayed with one wallet per role (the approvals never come from the Homeowner) | `liveScenarios.P1R`, `liveScenarios.P4R` in `deployments/archive/testnet-v2.json` |
| Nov 18–19 | Cross review of contracts, scripts and cockpit; findings fixed or answered | `docs/security/CROSS-REVIEW-NOVEMBER.md` |
| Nov 20 | Third version deployed at 19:13 UTC with the review fixes (main stack and streams); proofs, scenarios, Pool project and kit project replayed on it; one subgraph version indexes the second and third versions | `deployments/testnet.json`, [Fixed after the November review](#fixed-after-the-november-review) |
| Nov 21 | Loop metrics measured over both main stacks | `apps/web/src/data/loop-metrics.json` |
| Dec 2 | Demo video (2:56): the Pool project and the kit project, real testnet runs on the third version, replayed in the cockpit and in 3D. Quick test with one wallet played from the cockpit (escrows #86 to #90) | `DEMO_VIDEO_URL` above; public subgraph |
| Dec 3 | Signed plan played in two cases on the third version (escrows #91 to #99) | `liveScenarios.SP1`, `liveScenarios.SP2` in `deployments/testnet.json` |

## License

[MIT](LICENSE).

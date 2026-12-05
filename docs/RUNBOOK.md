# Reactive Omni-Escrow deployment runbook

How the maintainer deploys, funds, runs and watches the loop. The cockpit, the tests and the scripts never send a
transaction on their own: every command that does is run, and confirmed, by the maintainer.

| To do | Go to |
|---|---|
| Deploy everything in one go | "One-command testnet deployment" |
| Deploy step by step, or understand each step | "Live loop" (loop steps 1 to 6) and the numbered sections 1 to 6 |
| Keep the callback gas and the lREACT reserve funded | "Callback gas in v3", "Keeping the public deployment stable" |
| Prove a refund or the fallback | "Automatic refund and fallback claim" |
| Index with The Graph, run the cockpit | "The Graph indexing", "Cockpit Live" |
| Turn the proof-on-merge workflow on | "Enabling paid-on-merge" |

Words: the Homeowner is the locking DAO (`dao`), the Trade is the `beneficiary`, Who approves is the designated
`signer`. Contract names and calls keep the contract's words.

Values go into a local `.env`, ignored by git. No key is ever stored in the repository.

Signing goes through forge and cast, either:
- `--account <name>`, with a keystore created by `cast wallet import`;
- `--private-key "$DEPLOYER_PRIVATE_KEY"`.

Every transaction requires an explicit human confirmation. No automated tool runs these commands for you.

DAOEscrow, on Sepolia, must know the address of the reactive contract on Lasna from its constructor. That contract does not exist yet at that point, so its address is predicted.

## One-command testnet deployment (recommended)

`scripts/deploy-testnet.sh` chains loop steps 1 to 4 and refund step 1, with a confirmation before each transaction. It
reads the keys from a file outside the repository (`OMNI_ESCROW_ENV_FILE`, default `~/.config/omni-escrow/testnet.env`)
without ever printing them, and writes the public addresses to `deployments/testnet.json`.

```bash
scripts/deploy-testnet.sh --dry-run   # full simulation against the real networks: no key, no transaction
scripts/deploy-testnet.sh             # real deployment
```

If the lREACT balance is short, the script offers the official Reactive faucet on Sepolia
(`0x9b9BB25f1A81078C544C829c5EB7822d747Cf434`, `request(address)`, 1 ETH → 100 lREACT, never more than 5 ETH per
transaction; the address is `faucet.address` of `config/reactive-lasna.json`, and `scripts/common.sh` checks the chain and
that the address has code before any ETH is sent). Defaults of the script: `REACTIVE_CRON` 100 (the demo
interval), `REACTIVE_FUNDING_WEI` 1 lREACT, `CALLBACK_DEPOSIT` 0.02 ETH (paid with `depositGas()`), `FALLBACK_DELAY` 300 s,
`FAUCET_ETH` 0.03 ETH. The deployer therefore needs about 0.06 Sepolia ETH (0.02 deposit, 0.03 faucet conversion, gas).

Sepolia gas schedule observed on 2026-11-12, for the first version of the contracts and not measured again since:
creating code costs ~1,700 gas per byte. DAOEscrow needed ~22 M gas (forge estimate ~29 M), above the 16.7 M cap on
regular gas, but a simulation validated by the node (`eth_simulateV1`) confirmed the transaction goes through: state gas
is counted separately. Cost in ETH is negligible.

## LOCAL_SIM mode

No network, no key: `forge test -vv && node --test` at the repository root.
- The Reactive system contract is simulated by `packages/contracts/test/mocks/MockSystemContract.sol`, placed at `0x8888888888888888888888888888888888888888` with `vm.etch`.
- The lock → proof → react → releaseFunds loop is replayed in `packages/contracts/test/ReactiveBridge.t.sol`.
- `coverDebt()` of the reactive contract is exercised in `packages/contracts/test/ReactiveCoverDebt.t.sol`.
- The Callback Proxy is simulated by `packages/contracts/test/mocks/MockCallbackProxy.sol` and by the relay of `ReactiveBridge.t.sol`.

Production code contains no workaround.

## 1. Read the deployer nonce on Lasna

```bash
cast nonce <LASNA_DEPLOYER_ADDRESS> --rpc-url "$REACTIVE_RPC_URL"
```

## 2. Predict the reactive contract address

```bash
cast compute-address <LASNA_DEPLOYER_ADDRESS> --nonce <NONCE_READ_IN_STEP_1>
```

Copy the resulting address into the `REACTIVE_CONTRACT` variable of `.env` (a file ignored by git, never copied into the repository), or export it in the shell with `export REACTIVE_CONTRACT=<ADDRESS_PREDICTED_IN_STEP_2>` (the value stays outside the repository).

From then on, no transaction may leave this account on Lasna before step 5. Any transaction would consume the predicted nonce.

## 3. Deploy on Sepolia

Variables read by the script:

| Variable | Status | Behavior |
|---|---|---|
| `REACTIVE_CONTRACT` | required | Reverts with `MissingReactiveContract` if it is missing, empty or zero. |
| `USDC_ADDRESS` | required | — |
| `CALLBACK_PROXY_ADDR` | optional | Empty or missing, it defaults to 0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4. |
| `GAS_FUNDING_WEI` | optional | Defaults to 0. |

```bash
source .env
forge script packages/contracts/script/Deploy.s.sol:Deploy --rpc-url "$ORIGIN_RPC_URL" --account <name> --broadcast
```

The script performs these operations, in order:
1. deploys `ProofVerifier`, with the predicted address of `DAOEscrow`;
2. deploys `DAOEscrow(verifier, usdc, callbackProxy, reactiveContract)`;
3. checks that the addresses match.

## 4. Fund the gas

Callback gas is paid in Sepolia ETH. The Callback Proxy calls `pay(uint256)` on the escrow after each callback. If the balance is too low, the escrow goes into debt (`debt(address)` on the proxy) and, as Reactive documents it, the proxy stops delivering callbacks to it until the debt is covered. The proxy is not part of this repository.

Fund it before the first callback, in one of these ways:
- at deployment, with `GAS_FUNDING_WEI`;
- **v3, preferred:** with `depositGas()` on the escrow (see "Callback gas in v3" below): it covers a proxy debt
  first and tells the relay to watch again the escrows whose attempts ran out;
- with a deposit to the proxy (see loop step 4);
- with a plain ETH transfer (adds gas but emits nothing, so the relay revives nothing):

```bash
cast send <DAOESCROW> --value 0.05ether --rpc-url "$ORIGIN_RPC_URL" --account <name>
```

## 5. Deploy the reactive contract on Lasna

See the live loop section below (loop step 3). The deployment uses the account and nonce from step 1, with no intermediate transaction from that account.

## 6. Check the predicted address

```bash
cast call <DAOESCROW> "reactiveRvmId()(address)" --rpc-url "$ORIGIN_RPC_URL"
```

Compare this value with the address obtained in step 5. If they differ:
1. redo the prediction (steps 1 and 2);
2. redeploy `DAOEscrow` and `ProofVerifier` (step 3);
3. recover the ETH of the old escrow with `withdrawGas`, restricted to the owner.

## If the escrow is in debt

Read the debt reported by the proxy:

```bash
cast call <CALLBACK_PROXY> "debt(address)(uint256)" <DAOESCROW> --rpc-url "$ORIGIN_RPC_URL"
```

If the escrow holds less ETH than the debt, fund it first (step 4). Then call `coverDebt`:

```bash
cast send <DAOESCROW> "coverDebt()" --rpc-url "$ORIGIN_RPC_URL" --account <name>
```

`withdrawGas(to, amount)`, restricted to the owner, only withdraws ETH. Escrowed tokens are never touched.

## Callback gas in v3: callbackFee, depositGas and relay revival

Three v3 mechanisms keep the loop running without anyone watching it ("Set It and Forget It").

**`callbackFee`, paid at `lock` (DAOEscrow, audit M4).** `lock()` is payable: `msg.value` must equal `callbackFee()`,
otherwise it reverts with `CallbackFeeMismatch(expected, sent)`. The fee is `DEFAULT_CALLBACK_FEE` = 0.0005 ETH by
default; the owner can change it with `setCallbackFee(uint256)` between 0 and `MAX_CALLBACK_FEE` = 0.01 ETH
(`CallbackFeeOutOfRange` above, event `CallbackFeeSet(old, new)`); a change only applies to later locks. The fee joins
the escrow's gas reserve: whoever opens an escrow pays for the callbacks it may cost. Always read the fee just before a
lock (the scripts do it with `callback_fee` in `scripts/common.sh`):

```bash
FEE=$(cast call <DAOESCROW> "callbackFee()(uint256)" --rpc-url "$ORIGIN_RPC_URL" | awk '{print $1}')
cast send <DAOESCROW> "lock(address,uint256,address,uint64)" <TRADE> <AMOUNT> <WHO_APPROVES> <DEADLINE> \
  --value "$FEE" --rpc-url "$ORIGIN_RPC_URL" --account <name>
```

`withdrawGas` cannot take the balance below `openEscrows × GAS_RESERVE_PER_OPEN_ESCROW` (0.001 ETH per open escrow).
StreamEscrow has no callback fee: its gas comes from `depositGas` only.

**`depositGas()` (DAOEscrow and StreamEscrow, audit M9).** Anyone can call it with at least `MIN_GAS_DEPOSIT` = 0.001 ETH
(`InvalidAmount` for zero, `GasDepositTooSmall(amount, minimum)` below the minimum, audit M3). If the proxy reports a
debt and the new balance covers it, the debt is settled first (`coverDebt`), then the event fires:

| Contract | Event | Relay that follows it |
|---|---|---|
| DAOEscrow | `EscrowGasToppedUp(address indexed from, uint256 amount, uint256 balance)` | EscrowReactiveRelay |
| StreamEscrow | `GasToppedUp(address indexed from, uint256 amount, uint256 balance)` | StreamReactiveRelay |

```bash
cast send <DAOESCROW> "depositGas()" --value 0.02ether --rpc-url "$ORIGIN_RPC_URL" --account <name>
cast send <STREAMESCROW> "depositGas()" --value 0.05ether --rpc-url "$ORIGIN_RPC_URL" --account <name>
```

`scripts/deploy-testnet.sh` (step 6), `scripts/stream-deploy-testnet.sh` (step 6) and `scripts/reactive-topup.sh`
(targets `daoEscrow` and `streams.streamEscrow`) all go through `depositGas`. A plain transfer or a `depositTo` on the
Callback Proxy adds gas too, but emits neither event: the relays then revive nothing.

**Relay revival (both relays, audit M9).** An entry whose requests ran out (`MAX_ATTEMPTS` = 3 without effect, usually
because the escrow was in debt, each request given `RETRY_BLOCKS` to take effect: 1,000 Lasna blocks for
`EscrowReactiveRelay`, 100 for `StreamReactiveRelay`) leaves the watch list (`EntryUnlisted`) and waits in a separate
list; when no entry is listed, the relay switches its CRON off. On `EscrowGasToppedUp` / `GasToppedUp`, the relay gives
those entries fresh attempts and lists them again, emitting `EntryRevived(id)` for each, at most `maxPerTick` per event;
the rest are revived on the next CRON ticks while `revivePending()` is true. Listing an entry switches the CRON back
on. A top-up below `MIN_GAS_DEPOSIT`, or with no exhausted entry, changes nothing (`GasTopUpIgnored`).

```bash
cast call <RELAY> "exhaustedCount()(uint256)" --rpc-url "$LASNA_RPC_URL"   # entries waiting for a top-up
cast call <RELAY> "revivePending()(bool)" --rpc-url "$LASNA_RPC_URL"       # revival still in progress
cast call <RELAY> "listedCount()(uint256)" --rpc-url "$LASNA_RPC_URL"      # entries watched again
```

After a top-up, check on Reactscan that `EntryRevived` appeared for each id and that `exhaustedCount()` went back to 0.
The relay itself must still hold lREACT on Lasna (`scripts/reactive-topup.sh`, `depositTo` on the system contract):
reviving entries on a relay in debt achieves nothing.

## Live demo

Run by the maintainer only (script and shot list: `docs/DEMO.md`). The Real run of the tour stays read-only; every
transaction below is signed by the maintainer with their own account.

Prerequisites: live loop in place (live loop section below), subgraph published (The Graph section), `VITE_SUBGRAPH_URL`
set in the root `.env` ("Cockpit Live" section).

1. Success path: lock the demo escrow from the Homeowner account, with Who approves = the address of the key that will
   be `PROOF_SIGNER_PRIVATE_KEY` ("Enabling paid-on-merge" section; never the locking account) and a deadline several
   days away (a proof after the deadline is refused: `ProofAfterDeadline`). Copy the escrow number into the GitHub
   variable `ESCROW_ID`.
2. Refund path: lock a second escrow with a short deadline (a few minutes) and submit no proof. The demo CRON interval
   is not set here: it is fixed when the reactive contract is deployed (`REACTIVE_CRON`, loop step 3), and
   `cast call "$REACTIVE_CONTRACT" "cronTopic()(uint256)" --rpc-url "$LASNA_RPC_URL"` shows the topic in force.
3. Start the cockpit (`cd apps/web` then `../../node_modules/.bin/vite`), pick **Real run** and click **Play** when the
   escrow is locked. Merge the demo PR into main: the "paid on merge" workflow submits the proof.
4. If a step takes more than 15 s, the cockpit falls back to simulation on its own (or click **Switch to Simulate**):
   the demo ends in simulation. **Simulate** replays the whole demo offline in one click.

Checks:

- [ ] Each live step of the feed (lock, proof, release, short lock, refund) shows a hash
  and a link to `sepolia.etherscan.io`.
- [ ] The simulated notification toast appears on release ("Trade Paid") and on refund ("Homeowner Refunded").
- [ ] The tour timer stays under 01:30; in simulation, the full demo fits in 62 s of steps (`apps/web/src/logic/demo-script.js`).

## Enabling paid-on-merge

Run by the maintainer only. The workflow `.github/workflows/paid-on-merge.yml` ships **disabled**: it only runs
when a PR is merged into main **and** the repository variable `PAID_ON_MERGE_ENABLED` is `true`.
It computes `proofHash = keccak256` of the UTF-8 bytes of the merge commit SHA, signs the ProofVerifier EIP-712 digest and
calls `submitProof` (`scripts/paid-on-merge/submit-proof.mjs --live`). The key that signs is Who approves, the signer
designated at the lock of the escrow `ESCROW_ID`.

Security design (audit fixes M11 and M14, checked by `tests/paid-on-merge-workflow.test.mjs`):

- Trigger `pull_request_target` (types `closed`) and job condition `github.event.pull_request.merged == true`.
  The job runs in the base repository context and holds the signer key, so it never runs code the PR could have
  changed. It checks out the **base commit** of the PR (`github.event.pull_request.base.sha`, the state before the
  merge), never the merged commit, the PR head or `refs/pull/*`: `scripts/paid-on-merge/` runs exactly as it was
  before the PR. The merge commit SHA is only hashed, passed through `env`, never interpolated into a `run:` line.
- Guard (M14): the first step lists the files of the PR through the API and refuses the run (the job fails before the
  checkout, and the signer key is only passed to the last step) if the PR touches `scripts/paid-on-merge/` (its lockfile included) or
  `.github/`. Such a change must be reviewed and merged on its own, then takes effect for the next PR.
- Forks: GitHub does not pass secrets to `pull_request` runs from a fork, but it does pass them under
  `pull_request_target`; a merged fork PR therefore gets the secrets only after the maintainer's merge and the
  environment approval, and only ever with the base commit scripts, thanks to the two points above.
- Protected environment `paid-on-merge`: the job only gets the signer key after a human approval.
- Least privilege: `permissions: {}` at workflow level, `contents: read` and `pull-requests: read` for the job,
  `persist-credentials: false` on the checkout.
- Dependencies installed with `npm ci --ignore-scripts` in `scripts/paid-on-merge` from its `package-lock.json`.

GitHub actions pinned by commit SHA (in both `paid-on-merge.yml` and `cockpit-pages.yml`), read from the
actions' repositories (`git ls-remote`) on 2026-11-17, when the `v4` tag pointed to `v4.4.0`:

| Action | Tag | Commit |
|---|---|---|
| actions/checkout | v4.4.0 | `11d5960a326750d5838078e36cf38b85af677262` |
| actions/setup-node | v4.4.0 | `49933ea5288caeca8642d1e84afbd3f7d6820020` |
| actions/upload-pages-artifact | v3.0.1 | `56afc609e74202658d3ffba0e8f6dda462b719fa` (`cockpit-pages.yml` only, read on 2026-11-19) |
| actions/configure-pages | v5.0.0 | `983d7736d9b0ae728b81ab479565c72886d7745b` (`cockpit-pages.yml` only, read on 2026-11-19) |
| actions/deploy-pages | v4.0.5 | `d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e` (`cockpit-pages.yml` only, read on 2026-11-19) |

To upgrade, read the new tag's commit (`git ls-remote https://github.com/actions/checkout refs/tags/<tag>`) and
update both workflows together.

Cockpit Pages build (`cockpit-pages.yml`): dependencies locked by `scripts/cockpit-pages/package-lock.json` (exact
versions of `apps/web/package.json`, plus `ethers` for the tests) and installed with `npm ci --ignore-scripts`, then
exposed at the root through a `node_modules` symlink; the build job only has `contents: read`, and only the deploy
job gets `pages: write` and `id-token: write`. Regenerate that lockfile the same way after any cockpit dependency
change.

Lockfile: `scripts/paid-on-merge/package-lock.json` is committed (generated with
`npm install --package-lock-only --ignore-scripts`); regenerate it the same way after any dependency change.
Known advisory: `npm audit` reports GHSA-848j-6mx2-7j84 on `elliptic`, a dependency of ethers v5 with no v5 fix;
the only fix is a migration of the script to ethers v6 (a separate decision).

Protected environment (Settings → Environments → New environment): name `paid-on-merge`, **Required reviewers** = the
maintainer (and nobody who can push unreviewed to main), deployment branches = `main` only. Store the signer key as an
**environment** secret of `paid-on-merge`, not as a repository secret.

GitHub secret and variables to create (names only; no value in the repository):

| Name | Type | Expected value |
|---|---|---|
| `PROOF_SIGNER_PRIVATE_KEY` | environment secret (`paid-on-merge`) | key of the signer designated by the DAO for escrow `ESCROW_ID` (dedicated test account) |
| `RPC_URL` | variable | RPC endpoint of the ProofVerifier chain (same value as `SEPOLIA_RPC_URL`) |
| `PROOF_VERIFIER_ADDRESS` | variable | ProofVerifier address (same value as `PROOF_VERIFIER_ADDR`) |
| `ESCROW_ID` | variable | number of the demo escrow |
| `PAID_ON_MERGE_ENABLED` | variable | `true` to enable, any other value to disable |

Commands (the `gh` CLI prompts for the secret value interactively: it appears neither in the command nor in the
shell history):

```bash
gh secret set PROOF_SIGNER_PRIVATE_KEY --env paid-on-merge
gh variable set RPC_URL
gh variable set PROOF_VERIFIER_ADDRESS
gh variable set ESCROW_ID
gh variable set PAID_ON_MERGE_ENABLED --body true
```

Offline check before enabling (the script reads `PROOF_VERIFIER_ADDRESS`, `ESCROW_ID`, `MERGE_COMMIT_SHA` and, optionally, `PROOF_SIGNER_PRIVATE_KEY` from the shell environment; no network connection):

```bash
node scripts/paid-on-merge/submit-proof.mjs --dry-run --chain-id <PROOF_VERIFIER_CHAIN_ID>
```

Checks after a merge:

- [ ] The "paid-on-merge" run in the Actions tab shows `proofHash`, `digest` and the hash of the `submitProof`
  transaction.
- [ ] ProofVerifier: `isVerified(ESCROW_ID)` is true and `proofHashOf(ESCROW_ID)` equals the displayed `proofHash`.
- [ ] The reactive contract triggers the release: `FundsReleased` appears for the escrow (Live cockpit or
  explorer).
- [ ] Disabling: `gh variable set PAID_ON_MERGE_ENABLED --body false`.

## Keeping the public deployment stable

While the deployment is public, visitors open the links and replay the cockpit in Real run. Nothing should change
under their feet. Daily watch, no key needed: `scripts/watch-reactive.sh` (or `--json`); exit code 1 when an alert is
raised.

**(a) Do not redeploy the Studio subgraph.** A new `graph deploy` on `omni-escrow-sepolia` archives the current version
(`subgraph.versionLabel` of `deployments/testnet.json`: v0.5.0 at the time of writing), whose query URL (`subgraph.queryUrl` in `deployments/testnet.json`) is baked into the GitHub Pages build of the
cockpit (workflow `cockpit-pages`, which reads it at build time): Real run would fall back to "Not indexed". If a
redeployment is unavoidable: update `subgraph.queryUrl` (and `versionLabel`, `deploymentId`) in
`deployments/testnet.json`, commit, then rerun the `cockpit-pages` workflow and check S1 and S2 in Real run.

**(b) Studio quota: 3,000 queries per day** (headers `x-ratelimit-limit` / `x-ratelimit-remaining`, shown by
`scripts/watch-reactive.sh`). The cockpit queries the subgraph regularly (every 10 s by default in Real run, `DEFAULT_INTERVAL_MS` of
`apps/web/src/logic/sources/live-source.js`; 15 s for open runs): a handful of visitors is enough to exhaust it. Option: publish the subgraph on The Graph's decentralized network, which requires an
API key and GRT; the maintainer's decision and action only.

**(c) lREACT reserve and `openCount()`, every day.** The CRON only consumes while at least one escrow is open
(`cronActive()` true): about 9.6 lREACT per day with Cron100 (measured on 13 November). An escrow whose deadline is
more than `PARK_HORIZON` (1 day) away, for example one opened by a visitor of "Plan your own" who never finishes, is
parked: the regular CRON stays off and only the slow clock (Cron10000, about 8 ticks a day, `slowCronActive()`) runs
until that deadline comes within a day; from then on the regular CRON runs until the escrow closes. Read:

```bash
cast call 0x8888888888888888888888888888888888888888 "reserves(address)(uint256)" <reactiveContract> --rpc-url <LASNA_RPC_URL>
cast call <reactiveContract> "openCount()(uint256)" --rpc-url <LASNA_RPC_URL>
cast call <reactiveContract> "cronActive()(bool)" --rpc-url <LASNA_RPC_URL>
cast call <reactiveContract> "parkedCount()(uint256)" --rpc-url <LASNA_RPC_URL>
cast call <reactiveContract> "slowCronActive()(bool)" --rpc-url <LASNA_RPC_URL>
```

`scripts/watch-reactive.sh` alerts below 5 lREACT, or below (remaining CRON days × 9.6); `--strict` assumes the CRON
stays active until the end of the period (`WATCH_UNTIL`). Top up with `scripts/reactive-topup.sh --dry-run`, then
`scripts/reactive-topup.sh` (maintainer). A non-zero debt (`debts(address)` on the same system contract) blocks the
reactive contract: cover it by topping up.

**(d) "Stuck" escrow.** `EscrowReactiveRelay` sends at most `MAX_ATTEMPTS` = 3 requests per action and per escrow, one
every `RETRY_BLOCKS` = 1,000 Lasna blocks (about 18 min). A refund skipped because the deadline has not been reached yet
on Sepolia (`CallbackSkipped` with state LOCKED) gives its attempt back, at most `MAX_REFUND_SKIPS` = 3 times. Once the
3 requests are used and the last one had `RETRY_BLOCKS` to take effect, the next tick removes the escrow from the watch
list (`EntryUnlisted`) and keeps it in a waiting list (`exhaustedCount()`); with no listed escrow left, the CRON is
switched off (v3, audit M3), so an abandoned escrow no longer keeps it billed. Until that tick the escrow is still
listed with 3 attempts of 3: this is what `scripts/watch-reactive.sh` reports as "stuck" (for each listed escrow,
`openAt` then `entryOf(<id>)` → deadline, `refundAttempts`, `releaseAttempts`; it does not read `exhaustedCount()`).
Procedure:

1. Find the cause. The usual one is the callback gas (escrow in debt or reserve empty): `depositGas()` (see "Callback gas
   in v3") gives the waiting escrows fresh attempts (`EntryRevived`). `resyncTerms` by a party of the escrow does the same
   for one escrow and registers it again if the relay missed it.
2. Otherwise the Homeowner that locked calls `refund` on `DAOEscrow` itself, after the deadline:
   `cast send <daoEscrow> "refund(uint256)" <ESCROW_ID> --rpc-url <SEPOLIA_RPC_URL> --account <dao>`.
3. `FundsRefunded` is emitted; the relay receives it, marks the escrow closed (`EscrowClosed`) and drops it from the
   watch list and the waiting list, then switches the CRON off at the next tracked event or tick if none is left. Check
   `openCount()`, `exhaustedCount()` and `cronActive()`.
4. Only the locking Homeowner can call `refund`: a stuck escrow belonging to a third party (a visitor) can only be
   unblocked by their own `refund`, a gas top-up, or a `resyncTerms` from a party. Otherwise, plan for the consumption
   until its deadline (point c).

On the release side, a VERIFIED escrow whose 3 release requests had no effect is unblocked by the fallback
(refund step 3: `recordVerification` if needed, then `claimFallback` by the Trade after `fallbackDelayOf(escrowId)`).

## Live loop — Sepolia → Lasna → Sepolia

Run and signed by the maintainer only. All variables are declared in `config/sponsors.json` and listed, empty, in `config/env.example` (see `docs/CHECKLIST_KEYS.md`). Intermediate values (nonce, digest, signature, escrow id) are not stored in shell variables: copy them in place of the `<...>` markers.

Variables (names, public default values):

| Variable | Default / origin |
|---|---|
| `SEPOLIA_RPC_URL` | your Sepolia RPC provider |
| `LASNA_RPC_URL` | https://lasna-rpc.rnk.dev/ |
| `LASNA_EXPLORER` | https://lasna.reactscan.net/ |
| `CALLBACK_PROXY_ADDR` | 0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4 (Sepolia) |
| `LASNA_SYSTEM_CONTRACT` | 0x8888888888888888888888888888888888888888 |
| `LASNA_DEPLOYER_ADDR` | public address of the Lasna deployment account |
| `REACTIVE_CONTRACT` | predicted address (loop step 1) |
| `ESCROW_ADDR`, `PROOF_VERIFIER_ADDR` | addresses printed by the Sepolia deployment (loop step 2) |

Networks: origin and destination = Ethereum Sepolia (11155111), reactive contract on Reactive Lasna (5318007).

Default values applied only when the variable is empty in `.env`:

```bash
source .env
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
: "${LASNA_EXPLORER:=https://lasna.reactscan.net/}"
: "${LASNA_SYSTEM_CONTRACT:=0x8888888888888888888888888888888888888888}"
export LASNA_RPC_URL LASNA_EXPLORER LASNA_SYSTEM_CONTRACT
```

### Loop 1. Predict the reactive contract address

```bash
cast nonce "$LASNA_DEPLOYER_ADDR" --rpc-url "$LASNA_RPC_URL"
cast compute-address "$LASNA_DEPLOYER_ADDR" --nonce <NONCE_PRINTED_ABOVE>
export REACTIVE_CONTRACT=<ADDRESS_PREDICTED_ABOVE>
```

No transaction from `$LASNA_DEPLOYER_ADDR` on Lasna before loop step 3.

### Loop 2. Deploy Sepolia with REACTIVE_CONTRACT

```bash
forge script packages/contracts/script/Deploy.s.sol:Deploy --rpc-url "$SEPOLIA_RPC_URL" --account <name> --broadcast
export ESCROW_ADDR=<DAOEscrow_printed_by_the_script>
export PROOF_VERIFIER_ADDR=<ProofVerifier_printed_by_the_script>
cast call "$ESCROW_ADDR" "reactiveRvmId()(address)" --rpc-url "$SEPOLIA_RPC_URL"   # must equal $REACTIVE_CONTRACT
```

### Loop 3. Deploy the reactive contract on Lasna

Variables read by `DeployReactive.s.sol`:
- `ORIGIN_CHAIN_ID` and `DESTINATION_CHAIN_ID`, which default to 11155111;
- `PROOF_VERIFIER_ADDR` and `ESCROW_ADDR`;
- `CALLBACK_GAS_LIMIT`, which defaults to 1000000, with a minimum of 100000;
- `REACTIVE_FUNDING_WEI`, which defaults to 0 and pays lREACT in the same transaction, without consuming another nonce;
- `REACTIVE_CRON`, interval of the automatic refund in Lasna blocks (1, 10, 100, 1000 or 10000): 1000 by default (~18 min); **100 for the demo (~2 min)**. Each tick is billed in lREACT (~81 ticks/day with Cron1000, ~807 with Cron100);
- `REACTIVE_MAX_PER_TICK`, number of escrows examined per tick (1 to 50), 10 by default.

The script deploys `EscrowReactiveRelay`: release on a validated proof, deadline registry, automatic refund by CRON, bounded retries. The CRON interval is fixed at construction (`cronTopic` is immutable). `scripts/deploy-testnet.sh` sets `REACTIVE_CRON` to 100 and `REACTIVE_FUNDING_WEI` to 1 lREACT when they are empty; the script above defaults to 1000 and 0.

```bash
forge script packages/contracts/script/DeployReactive.s.sol:DeployReactive --rpc-url "$LASNA_RPC_URL" --account <lasna_name> --broadcast
```

The printed address must equal `$REACTIVE_CONTRACT`. Otherwise, stop: follow section "6. Check the predicted address" (earlier in this runbook) to redo the prediction, then
redeploy from Loop 1.

### Loop 4. Fund both sides

Sepolia, callback gas in ETH, deposited with the Callback Proxy for the escrow:

```bash
cast send "${CALLBACK_PROXY_ADDR:-0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4}" "depositTo(address)" "$ESCROW_ADDR" --value 0.01ether --rpc-url "$SEPOLIA_RPC_URL" --account <name>
```

Lasna, in lREACT, for the reactive contract. Two ways to do it:
- with a deposit to the system contract:

```bash
cast send "$LASNA_SYSTEM_CONTRACT" "depositTo(address)" "$REACTIVE_CONTRACT" --value 0.1ether --rpc-url "$LASNA_RPC_URL" --account <lasna_name>
```

- with a direct transfer, followed by paying off the debt with `coverDebt()`, exposed by the reactive contract:

```bash
cast send "$REACTIVE_CONTRACT" --value 0.1ether --rpc-url "$LASNA_RPC_URL" --account <lasna_name>
cast send "$REACTIVE_CONTRACT" "coverDebt()" --rpc-url "$LASNA_RPC_URL" --account <lasna_name>
```

A contract in debt no longer receives callbacks. From v3 on, `depositGas()` on the escrow is the preferred way to fund the Sepolia side (see "Callback gas in v3").

### Loop 5. Trigger a proof

Automated by `scripts/proof-run.sh` (simulation: `--dry-run`), started from the interactive runner or the terminal: approve, "success" lock and short-deadline "refund" lock, digest, signature, `submitProof`, wait for RELEASED then REFUNDED, record in `deployments/testnet.json` (`proofs` section). lREACT top-up of the reactive contract: `scripts/reactive-topup.sh`. The commands below remain the manual reference.

`lock` is payable since v3: `--value` must equal `callbackFee()`. Who approves (`<SIGNER>`) must be another account than the one that locks (`SignerIsPayer`), and the proof must be submitted before the deadline (`ProofAfterDeadline`).

```bash
cast send "$USDC_ADDRESS" "approve(address,uint256)" "$ESCROW_ADDR" <AMOUNT> --rpc-url "$SEPOLIA_RPC_URL" --account <dao>
cast call "$ESCROW_ADDR" "callbackFee()(uint256)" --rpc-url "$SEPOLIA_RPC_URL"
cast send "$ESCROW_ADDR" "lock(address,uint256,address,uint64)" <BENEFICIARY> <AMOUNT> <SIGNER> <DEADLINE_UNIX> --value <CALLBACK_FEE_WEI> --rpc-url "$SEPOLIA_RPC_URL" --account <dao>
cast call "$ESCROW_ADDR" "escrowCount()(uint256)" --rpc-url "$SEPOLIA_RPC_URL"
cast call "$PROOF_VERIFIER_ADDR" "digest(uint256,bytes32)(bytes32)" <ESCROW_ID> <PROOF_HASH> --rpc-url "$SEPOLIA_RPC_URL"
cast wallet sign --no-hash <DIGEST_PRINTED_ABOVE> --account <signer>
cast send "$PROOF_VERIFIER_ADDR" "submitProof(uint256,bytes32,bytes)" <ESCROW_ID> <PROOF_HASH> <SIGNATURE_PRINTED_ABOVE> --rpc-url "$SEPOLIA_RPC_URL" --account <beneficiary>
```

`--no-hash` signs the raw digest, which is what `ProofVerifier` expects (no `personal_sign` prefix). `submitProof` is open to any account: here the Trade sends it, but Who approves or a bot can.

### Loop 6. Record the 3 hashes

- [ ] Origin tx (Sepolia): hash of `submitProof`, output of loop step 5, which emits `MilestoneVerified`.
- [ ] Reactive tx (Lasna): transaction of `$REACTIVE_CONTRACT`, visible on `$LASNA_EXPLORER` (`${LASNA_EXPLORER}address/$REACTIVE_CONTRACT`).
- [ ] Callback tx (Sepolia): transaction that emits `FundsReleased`.

```bash
cast logs --address "$ESCROW_ADDR" "FundsReleased(uint256,address,uint256,bytes32)" --from-block <BLOCK_OF_LOOP_STEP_5> --rpc-url "$SEPOLIA_RPC_URL"
cast call "$ESCROW_ADDR" "getEscrow(uint256)(address,address,uint256,uint8)" <ESCROW_ID> --rpc-url "$SEPOLIA_RPC_URL"
```

## Automatic refund and fallback claim

### Refund 1. Demo settings (escrow owner, on Sepolia)

```bash
cast send "$ESCROW_ADDR" "setFallbackDelay(uint64)" 300 --rpc-url "$SEPOLIA_RPC_URL" --account <deployer>   # fallback claim after 5 min
cast call "$ESCROW_ADDR" "gasStatus()(uint256,uint256,uint256)" --rpc-url "$SEPOLIA_RPC_URL"                # balance, debt, threshold
```

### Refund 2. Show the automatic refund (no action from the DAO)

1. Lock an escrow with a short deadline (a few minutes): `lock(beneficiary, amount, signer, deadline)`.
2. Submit no proof. Wait for the deadline, then a CRON tick (≤ ~2 min with Cron100).
3. Record the hashes: the reactive transaction on `$LASNA_EXPLORER` (`RefundRequested` event of `$REACTIVE_CONTRACT`), then the Sepolia callback that emits `FundsRefunded`.

```bash
cast logs --address "$ESCROW_ADDR" "FundsRefunded(uint256,address,uint256)" --from-block <BLOCK_OF_THE_LOCK> --rpc-url "$SEPOLIA_RPC_URL"
cast call "$ESCROW_ADDR" "getEscrowTimeline(uint256)(uint64,uint64,uint64,uint64)" <ESCROW_ID> --rpc-url "$SEPOLIA_RPC_URL"
```

- [ ] Hash of the automatic (CRON) refund tx → `cronRefund` entry of the `proofs` record.

### Refund 3. Fallback (if Reactive does not deliver the release)

```bash
cast send "$ESCROW_ADDR" "recordVerification(uint256)" <ESCROW_ID> --rpc-url "$SEPOLIA_RPC_URL" --account <anyone>
cast call "$ESCROW_ADDR" "claimableAt(uint256)(uint64)" <ESCROW_ID> --rpc-url "$SEPOLIA_RPC_URL"
cast send "$ESCROW_ADDR" "claimFallback(uint256)" <ESCROW_ID> --rpc-url "$SEPOLIA_RPC_URL" --account <beneficiary>   # after claimableAt
```

### Refund 4. Extend a deadline (locking Homeowner)

```bash
cast send "$ESCROW_ADDR" "extendDeadline(uint256,uint64)" <ESCROW_ID> <NEW_DEADLINE> --rpc-url "$SEPOLIA_RPC_URL" --account <dao>
```

The new deadline must be later than the current one, in the future and at most 365 days away (`DeadlineNotExtended`, `DeadlineInPast`, `DeadlineTooFar`); at most one extension every 10 minutes and 5 per escrow (`ExtendCooldown`, `ExtendLimit`).

### Refund 5. CRON on demand (full redeployment)

The reactive contract no longer pays for an idle CRON: it subscribes when the first escrow opens and unsubscribes when
the last one closes (`docs/ESCROW-SPEC.md`, section 7, "Subscriptions"). The escrow only accepts callbacks from a single reactive
contract, fixed at creation (`_CALLBACK_SENDER`, immutable): switching to another reactive contract means **redeploying
all three contracts**, then replaying the proofs and republishing the subgraph.

1. `scripts/deploy-testnet.sh --dry-run`, then `scripts/deploy-testnet.sh` (the previous record moves to `deployments/archive/`).
2. Check on Lasna that the CRON is idle: `cast call <reactiveContract> "cronActive()(bool)" --rpc-url "$LASNA_RPC_URL"` → `false`.
3. `scripts/proof-run.sh`: on the first `lock` (its deadlines are within an hour, so nothing is parked), the contract emits
   `CronSwitched(true, 1)` and `cronActive()` turns `true`; once both proof escrows are closed, `CronSwitched(false, 0)` and
   `cronActive()` goes back to `false`. An escrow whose deadline is more than a day away is parked instead and only turns
   the slow clock on (`slowCronActive()`).
4. If `cronActive()` stays `false` while an escrow is open (`CronSwitchFailed(true)` event): call
   `cast send <reactiveContract> "syncCron()" --rpc-url "$LASNA_RPC_URL"` with the maintainer's Lasna account.
5. Republish the subgraph on the new addresses (subgraph steps 1 to 5), then check the cockpit in Real run ("Cockpit Live" section).

## The Graph indexing (Ethereum Sepolia)

Run by the maintainer only: `graph deploy` is never run automatically. The subgraph lives in `packages/subgraph` (manifest `subgraph.yaml`, schema `schema.graphql`, mappings `src/`). The ABIs come without a copy: the v2 sources read `packages/contracts/abi/`, the v3 sources read `deployments/abi/v3/` (`node scripts/abi-v3.mjs --check` verifies it against the forge artifacts). Tools: `@graphprotocol/graph-cli` 0.98.1 and `@graphprotocol/graph-ts` 0.38.2, installed at the root by the setup command.

Variables used, declared in `config/sponsors.json` and listed empty in `config/env.example`:

| Variable | Role |
|---|---|
| `ESCROW_ADDR`, `PROOF_VERIFIER_ADDR` | Sepolia addresses printed by the deployment (loop step 2); optional for the v2 main stack (see subgraph step 2) |
| `ESCROW_START_BLOCK`, `PROOF_VERIFIER_START_BLOCK` | Sepolia blocks of these deployments (`startBlock`); same |
| `GRAPH_STUDIO_SUBGRAPH_SLUG` | slug of the subgraph created in Subgraph Studio, generic |
| `GRAPH_DEPLOY_KEY` | Subgraph Studio deploy key (secret: only in `.env`, never in the repository) |
| `SUBGRAPH_MOCK_PORT` | port of the local mock, 8000 by default |

### Subgraph 1. Record the deployment blocks

The block of each contract is read from the receipt of its creation transaction (output of `forge script`, `broadcast/` folder):

```bash
cast receipt <CREATION_TX_HASH> blockNumber --rpc-url "$SEPOLIA_RPC_URL"
```

Copy these values into `.env` (`ESCROW_START_BLOCK`, `PROOF_VERIFIER_START_BLOCK`).

### Subgraph 2. Generate networks.json

```bash
set -a
source .env
set +a
node scripts/subgraph-networks.mjs
```

One subgraph version indexes several stacks on `sepolia`, each a data source of `subgraph.yaml`. The script writes
`packages/subgraph/networks.json` with: the v2 main stack (`DAOEscrow`, `ProofVerifier`: the four variables above when
all are set, otherwise the archived v2 registry `deployments/archive/testnet-v2.json`); the dedicated stacks
`DAOEscrowE1`/`ProofVerifierE1` and `DAOEscrowE4`/`ProofVerifierE4` (read from `deployments/testnet-outage.json` and
`deployments/testnet-dry.json`); and the v3 stack (`DAOEscrowV3`, `ProofVerifierV3`, `StreamEscrowV3`), read from
`deployments/testnet.json` once it says `"version": "v3"`. Until then the v3 sources are pending (zero address, a warning
on stderr); `--require-v3` turns that into an error. The script exits with an error naming the variable, the field or the
file when one is missing or invalid. The stacks share the index, so their escrow ids carry an offset: v2 main none,
E1 1,000,000, E4 2,000,000, v3 3,000,000 (`packages/subgraph/shared/stacks.mjs`): escrow #91 of the v3 contract is `3000091`
in the subgraph. Do not commit this filled-in file: the repository keeps the placeholder values; write with `--out`
outside the repository for a deployment, for example `node scripts/subgraph-networks.mjs --out <FILE> --require-v3`.

### Subgraph 3. graph codegen and graph build

```bash
cd packages/subgraph
../../node_modules/.bin/graph codegen
../../node_modules/.bin/graph build --network sepolia --network-file networks.json
```

`graph build --network sepolia` copies the addresses and `startBlock` of `networks.json` into `subgraph.yaml`. The repository only keeps placeholder values: do not commit these two files after the deployment (`git checkout -- subgraph.yaml networks.json`).

### Subgraph 4. graph deploy to Subgraph Studio

First create the subgraph in Subgraph Studio (slug = `GRAPH_STUDIO_SUBGRAPH_SLUG`, network Ethereum Sepolia). Then, from `packages/subgraph`:

```bash
../../node_modules/.bin/graph deploy "$GRAPH_STUDIO_SUBGRAPH_SLUG" --deploy-key "$GRAPH_DEPLOY_KEY" --network sepolia --network-file networks.json --version-label <vX.Y.Z>
```

Options taken from the installed code of graph-cli 0.98.1 (`--deploy-key`, `--network`, `--network-file`, `--version-label`); reconfirm with `../../node_modules/.bin/graph deploy --help` before running. Without `--node`, graph-cli targets Subgraph Studio.

### Subgraph 5. Checks after deployment

- [ ] Studio shows the subgraph synced on Ethereum Sepolia, with no indexing error (Logs tab: only "transition … rejected" warnings are tolerated).
- [ ] The following query, sent to the query URL shown by Studio, returns the escrows of loop step 5 with their status and hashes (ids of the v3 stack start at 3000000, see subgraph step 2):

```bash
curl -s -X POST -H 'content-type: application/json' --data '{"query":"{ escrows(first: 10, orderBy: updatedAtBlock, orderDirection: desc) { id status dao beneficiary amount lockTxHash proofTxHash releaseTxHash refundTxHash } }"}' <QUERY_URL_SHOWN_BY_STUDIO>
```

- [ ] `releaseTxHash` of a `RELEASED` escrow = hash of the callback tx recorded in loop step 6; `refundTxHash` of a `REFUNDED` escrow = hash recorded in refund step 2.

### Subgraph 6. Simulation mode (no network, no key)

Simulated GraphQL endpoint, typed by the same `schema.graphql`, fed by `packages/subgraph/mock/fixtures/local-sim.json` (LOCAL_SIM scenario of the live loop). It listens on 127.0.0.1 only, port `SUBGRAPH_MOCK_PORT` or 8000:

```bash
node packages/subgraph/mock/server.mjs
curl -s -X POST -H 'content-type: application/json' --data '{"query":"{ escrows(where: { status: REFUNDED }) { id status refundTxHash } }"}' http://127.0.0.1:8000/graphql
```

### Subgraph 7. Redeployment with the v1 fields (EscrowVerified, DeadlineExtended, FallbackClaimed, CallbackSkipped)

Run by the maintainer only. The subgraph additionally indexes the four v1 events of `DAOEscrow` (frozen ABI `packages/contracts/abi/DAOEscrow.json`), the v2 `EscrowResynced` and, on the v3 sources, `EscrowPaymentCredited`, `EscrowCreditWithdrawn`, `EscrowGasToppedUp` and `CallbackFeeSet`; it exposes `verifyTxHash`, `claimableAt`, `releasePath` (`REACTIVE` or `FALLBACK`), `releasedAmount`, `callbackSkippedCount`, `deadlineExtensionCount`, as well as the `deadlineExtensions` and `callbackSkips` logs. Addresses and `startBlock` do not change (same `networks.json`, subgraph step 2); if `DAOEscrow` was redeployed in v1, first regenerate `networks.json` with the new values of `ESCROW_ADDR` and `ESCROW_START_BLOCK`.

1. Compile (no network required):

```bash
cd packages/subgraph
../../node_modules/.bin/graph codegen
../../node_modules/.bin/graph build --network sepolia --network-file networks.json
```

2. Deploy to Subgraph Studio with a new version label (higher than the previous one, for example the label of subgraph step 4 incremented). `GRAPH_DEPLOY_KEY` is read from the environment (loaded from `.env` as in subgraph step 2), never written in a command or in the repository:

```bash
../../node_modules/.bin/graph deploy "$GRAPH_STUDIO_SUBGRAPH_SLUG" --deploy-key "$GRAPH_DEPLOY_KEY" --network sepolia --network-file networks.json --version-label <NEW_LABEL>
```

3. Checks after deployment (witness queries, on the query URL shown by Studio):

```bash
curl -s -X POST -H 'content-type: application/json' --data '{"query":"{ escrows(first: 10, orderBy: updatedAtBlock, orderDirection: desc) { id status proofHash verifiedAt claimableAt releasePath lockTxHash verifyTxHash releaseTxHash refundTxHash callbackSkippedCount deadlineExtensions { oldDeadline newDeadline txHash } callbackSkips { action stateCode txHash } } }"}' <QUERY_URL_SHOWN_BY_STUDIO>
```

- [ ] Studio: new version synced on Ethereum Sepolia, with no indexing error ("transition … rejected" warnings tolerated).
- [ ] Escrow released by the Reactive callback: `status` `RELEASED`, `releasePath` `REACTIVE`, `releaseTxHash` = hash of the callback tx.
- [ ] Escrow verified by `recordVerification`: `verifyTxHash` = hash of that tx, `claimableAt` = value returned by `cast call "$ESCROW_ADDR" "claimableAt(uint256)(uint64)" <ID> --rpc-url "$SEPOLIA_RPC_URL"` before the release (0 on the contract side after closing: the subgraph keeps the value read at the `EscrowVerified` block).
- [ ] Fallback claim: `releasePath` `FALLBACK`, `releaseTxHash` = hash of the `claimFallback` tx.
- [ ] `extendDeadline`: `deadline` = latest new deadline, one entry per extension in `deadlineExtensions`.
- [ ] Skipped callback: `callbackSkippedCount` = number of entries in `callbackSkips`; `action` = `releaseFunds` or `refundExpired` selector.

Rollback: in Studio, republish the previous version (label of subgraph step 4); the code of the previous subgraph stays in the git history.

Simulation mode: the mock (subgraph step 6) also replays these v1 scenarios (escrows 5 to 8 of `local-sim.json`, simulated data) with the same query.

## Cockpit Live

Run by the maintainer. The cockpit `apps/web` (Vite, React, XYFlow) is a static page: it deploys nothing, holds no funds and sends nothing on its own. **Real run** and the replays only read. The wallet modes (the "Your wallet" scenarios, **Plan your own**, the signed plan) sign and send from the visitor's own wallet, on a click, on Ethereum Sepolia only (the app checks `eth_chainId` first and refuses another network); the only key the page ever creates is the in-tab approval key of "You approve", kept in memory. The simulation (**Simulate** button) runs without any variable; Live mode needs a single variable, declared in `config/sponsors.json` and empty in `config/env.example`:

| Variable | Role |
|---|---|
| `VITE_SUBGRAPH_URL` | GraphQL query URL of the subgraph published in subgraph step 4 or 7 (shown by Subgraph Studio); without it, Live mode stays disabled |

1. Set `VITE_SUBGRAPH_URL` in the `.env` at the repository root (never in the code or in a versioned file). Vite reads this file (`envDir` = root) and only exposes variables prefixed with `VITE_` to the browser.
2. Start the cockpit from `apps/web`:

```bash
cd apps/web
../../node_modules/.bin/vite
```

3. Checks:

- [ ] The **Real run** mode is enabled (otherwise: `VITE_SUBGRAPH_URL` missing from `.env`).
- [ ] In Live, **Real run** follows the demo steps ("Live demo" section) and the feed shows the events of the latest escrow of the subgraph (`FundsLocked`, `MilestoneVerified`, `EscrowVerified`, `FundsReleased` or `FundsRefunded`, `FallbackClaimed`, `DeadlineExtended`) and animates the matching edges; a newly locked escrow appears less than 3 s after it is indexed.
- [ ] Each hash in the feed opens the transaction on `sepolia.etherscan.io`; the hash of the callback tx (loop step 6) matches the `FundsReleased` line.
- [ ] The reactive transaction recorded in loop step 6 opens on `lasna.reactscan.net` at path `/tx/<hash>` (the format of the links of `docs/captures/README.md`): report it if it differs.
- [ ] The DAOEscrow padlock opens at `RELEASED` or `REFUNDED`; the animation stays smooth (browser Performance tool: ~60 frames/s during an animation).

Production build (output `apps/web/dist/`, ignored by git): `../../node_modules/.bin/vite build` from `apps/web`. Nothing is published automatically.

### Token decimals (on-chain check, maintainer)

The cockpit formats escrow amounts with the symbol and decimals of `config/token.json` (e.g. 850000 → "0.85 USDC"). `deployments/testnet.json` records the token address (`usdc`) but not `decimals()`. The value in `config/token.json` is the one declared by the scripts that produced the deployment (`scripts/proof-run.sh`, `scripts/live-scenarios.sh`: "USDC base units (6 decimals)") and recorded by them (`proofs.success.amountUsdc`, `liveScenarios.P1.budget`); `tests/cockpit-token-amount.test.mjs` checks it against those sources. Confirm it on chain (read-only call, no key):

```bash
cast call "$USDC_ADDRESS" "decimals()(uint8)" --rpc-url "$SEPOLIA_RPC_URL"
cast call "$USDC_ADDRESS" "symbol()(string)" --rpc-url "$SEPOLIA_RPC_URL"
```

- [x] (confirmed 19/11/2026: `decimals()` = 6, `symbol()` = "USDC") `decimals()` returns the `decimals` of `config/token.json` and `symbol()` its `symbol`; then set `onChainCheck.status` to `"confirmed"` with the date in `config/token.json`. If it differs, correct `config/token.json` (the test then fails until the scripts' declarations are corrected too).

## Push notifications (live)

> **Update, Nov 14:** the Push notification product was found discontinued (documentation returning 404, staging and dev backends unreachable, only the old prod backend answering; observed on that date, not re-checked since). Notifications are now **real browser notifications** (Web Notifications API): "Enable browser notifications" button on the wallet-mode screen (`#/try`, scenario S1 in "Your wallet" mode) and in Real run, notification on release or refund. The procedure below is kept for reference but is no longer used.

Run by the maintainer only. By default (`PUSH_LIVE_ENABLED` not set to `validated`), notifications are simulated toasts in the cockpit (phone frame at the bottom right), with no network and no key; their content is built by `packages/notifier/src/message.mjs`, exactly what Push would receive. Notified events: `FundsReleased` ("Trade Paid", to the Trade), `FallbackClaimed` (fallback path, to the Trade), `FundsRefunded` ("Homeowner Refunded", to the Homeowner), `EscrowVerified` and `DeadlineExtended` (Trade and Homeowner), and "deadline in 24 h" computed from the subgraph (Trade and Homeowner).

Official SDK: `@pushprotocol/restapi` 1.7.32 with `ethers` 5.8.0, installed at the root by the setup (`PushAPI.initialize(signer, { env })` then `user.channel.send(recipients, { notification, payload })`).

Variables (declared in `config/sponsors.json`, empty in `config/env.example`, set only in the `.env` outside the repository):

| Variable | Role |
|---|---|
| `PUSH_CHANNEL_PRIVATE_KEY` | key of the wallet that owns the Push channel; never in a command or a versioned file |
| `PUSH_ENV` | `staging` (default) or `prod` (`CONSTANTS.ENV.STAGING` / `CONSTANTS.ENV.PROD` of the installed SDK) |
| `PUSH_LIVE_ENABLED` | live switch: the maintainer sets it to `validated` once the channel is created; any other value keeps the simulated mode |
| `SUBGRAPH_URL` | GraphQL query URL of the subgraph (subgraph step 4 or 7) |
| `EXPLORER_BASE_URL` | base URL of the explorer of the `DAOEscrow` chain (`/tx/<hash>` link in notifications); empty = notification without a link |

### Push 1. Prerequisite: channel created on the target environment

- [ ] The "Omni-Escrow" channel is created on the target Push environment (`PUSH_ENV`), with the wallet whose key is `PUSH_CHANNEL_PRIVATE_KEY` (created by the maintainer, following the current Push docs).
- [ ] The test recipient wallet (Trade or Homeowner of an escrow of the live loop) is subscribed to the channel.
- [ ] The maintainer turns the live switch on: `PUSH_LIVE_ENABLED` set to `validated` in `.env`. Without it, the script refuses to run.

### Push 2. Run the notifier once

```bash
set -a
source .env
set +a
node packages/notifier/scripts/notify-live.mjs
```

The script queries `SUBGRAPH_URL`, builds one notification per indexed event (release, fallback, refund, verification, extension, deadline in 24 h) and sends it to the relevant addresses. Sent notifications are remembered in `packages/notifier/.notify-live-state.json` (ignored by git) so they are not sent again on the next run. If the Push send fails, the notification is printed as a "simulated toast" on standard output (fallback) and retried on the next run.

### Push 3. Reception check

- [ ] The output shows `live · FundsReleased:<id>:<hash> → <address>` for the escrow released in loop step 5.
- [ ] The recipient wallet receives the notification "Trade Paid — escrow #<id>" (Push app or extension, on the `PUSH_ENV` environment) with the amount, the escrow number and the explorer link.
- [ ] The link opens the release transaction (`releaseTxHash` of the subgraph); the content is identical to the cockpit toast for the same escrow.
- [ ] A second run sends nothing new (deduplication).

### Push 4. Back to simulated mode

Clear `PUSH_LIVE_ENABLED` (or `PUSH_CHANNEL_PRIVATE_KEY`) in `.env`: the script then refuses live mode, and the cockpit keeps showing simulated toasts. No other action is needed.

## Continuous payment on testnet and the real run of P4

Run by the maintainer only: nothing in the repository deploys, signs or sends a transaction on its own. The local simulation of the whole run is `packages/contracts/test/StreamP4Sim.t.sol` (run by `forge test`); the record format is checked by `scripts/p4r-validate.mjs`.

### Stream 1. Prerequisites

- The milestone escrow is deployed and recorded in `deployments/testnet.json` (`usdc`, `daoEscrow`, `proofVerifier`, `callbackProxy`).
- A key file outside the repository, named by `OMNI_ESCROW_ENV_FILE`, holds `DEPLOYER_PRIVATE_KEY` (homeowner: payer), `TRADE_PRIVATE_KEY` (trades paid by the day, who check in) and optionally `TRADE2_PRIVATE_KEY` (second Landscaper; defaults to `TRADE_PRIVATE_KEY`). "Who approves" always signs with `ROLE_APPROVER_KEY` from the role key file of `scripts/role-wallets.sh` (`ROLES_ENV_FILE`), never with the homeowner's key: `DAOEscrow.lock` refuses a signer equal to the payer (`SignerIsPayer`), and `live-p4.sh`, `live-scenarios.sh`, `proof-run.sh` and `live-extended.sh` stop before any send if both keys give the same address. Their values are never printed.
- `SEPOLIA_RPC_URL` and `LASNA_RPC_URL` point to Ethereum Sepolia and Reactive Lasna.
- The homeowner account holds about 1.00 test USDC plus Sepolia ETH for gas; the trade accounts hold a little Sepolia ETH for their check-ins.

### Stream 2. Deploy StreamEscrow and StreamReactiveRelay

```bash
scripts/stream-deploy-testnet.sh --dry   # plan only, no network, no key
scripts/stream-deploy-testnet.sh         # asks before each broadcast
```

Optional variables: `USDC_ADDRESS` and `CALLBACK_PROXY_ADDR` (default: the record), `STREAM_RETENTION_FALLBACK_DELAY` (60 to 2592000 s), `REACTIVE_CRON` (1, 10, 100, 1000 or 10000 blocks), `REACTIVE_MAX_PER_TICK`, `CALLBACK_GAS_LIMIT`, `REACTIVE_FUNDING_WEI`. The script predicts the relay address from the deployer nonce on Lasna, deploys StreamEscrow on Sepolia trusting that address, then deploys the relay on Lasna, and writes addresses and hashes under `streams` in `deployments/testnet.json`.

Checks: `cast codesize` of both contracts is not 0; `cast call <streamEscrow> "reactiveRvmId()(address)"` returns the relay; the relay reserve is funded (`scripts/reactive-topup.sh`).

Resume after a partial failure: rerun the same command. A contract already recorded with code on-chain is kept and never redeployed; only the missing steps run. If the relay address differs from the prediction (another Lasna transaction went out in between), StreamEscrow must be redeployed: remove `streams` from the record first.

### Stream 3. Real run of P4

```bash
scripts/live-p4.sh --dry   # table, incident and totals, no network, no key
scripts/live-p4.sh         # about 30 minutes, 1 day = 1 minute
```

Optional variables: `SUPPLIER_ADDRESS` (receiver of the 8 direct purchases), `P4_DAY_S` (default 60), `P4_WARRANTY_S` (default 120), `P4_TASK_DEADLINE_S` (default 1800), `P4_WAIT_S` (longest wait for a Reactive callback, default 900). Transactions go out strictly one at a time; the script retries only on `nonce too low`, `in-flight`, `replacement transaction underpriced` and `gapped-nonce`.

Checks: the Landscaper stream reaches state 1 (paused) without any homeowner action, with a `StreamPaused` log of reason 2; after `stop`, it is state 2; the second Landscaper and the Excavation crew end in state 4 (settled). At the end the script validates the record with `validateP4R` and writes it under `liveScenarios.P4R`.

Resume after a partial failure: do not restart from scratch. Read the state on-chain (`state(uint256)` of each stream, `getEscrow(uint256)` of each task escrow) and finish the remaining steps by hand with the same calls; nothing already paid is lost.

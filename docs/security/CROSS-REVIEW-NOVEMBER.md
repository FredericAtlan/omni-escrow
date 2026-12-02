# Cross-review of 18 November: findings, decisions, tests

On 18 November the whole repository went through an independent cross-review: contracts, scripts, cockpit and
docs. Two reviewers worked separately and an arbiter compared their findings line by line.

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 16 |
| Low | 48 |
| Cosmetic | 32 |
| Rejected after checking | 4 |

The review ran against the contracts deployed on testnet. The fixes below are in the contract code and covered by
tests. They went on-chain with the third version, deployed on 20 November (addresses in `deployments/testnet.json`). Every item follows the same form:
**finding → decision → test**. Test files are under `packages/contracts/test/` unless stated otherwise.

Earlier reviews are still valid for what they cover: [SECURITY-REVIEW.md](SECURITY-REVIEW.md),
[RESYNC-REVIEW.md](RESYNC-REVIEW.md), [STREAM-SECURITY-REVIEW.md](STREAM-SECURITY-REVIEW.md).

## Money and control

### M1. Paused streams kept the CRON running

- **Finding.** A stream paused by the Homeowner, or under a warranty of up to 730 days, stayed on the stream relay's
  list. As long as the list was not empty, every CRON tick was billed to the relay.
- **Decision.** A paused stream leaves the list and comes back on resume or check-in. A long warranty is parked on a
  slow clock instead of the per-tick loop.
- **Test.** `StreamRelayParking.t.sol` (payer pause, absence pause, long warranty parked then settled, short warranty
  listed directly).

### M2. The Homeowner could freeze what the Trade had already earned

- **Finding.** A pause right before the cap, never lifted, blocked the holdback the Trade had earned. An `extend()`
  once the cap was reached also reset the tacit-acceptance clock.
- **Decision.** Payer pauses share a budget of 30 days (`MAX_PAYER_PAUSE`). Once it is used up, the Trade can end the
  stream and keeps the holdback. `extend()` no longer resets the tacit-acceptance clock.
- **Test.** `StreamPayerPause.t.sol` (cumulative budget, Trade stops after the maximum, holdback paid after the
  warranty, extension keeps the clock).

### M3. The warranty holdback is a deferred payment

- **Finding.** The docs called the holdback a guarantee for the Homeowner, but no path returns it to them: it always
  reaches the Trade.
- **Decision.** Keep the behavior and say it plainly: the holdback is a deferred payment. Code comments and specs
  now say so; the cockpit and the 3D page show the holdback released to the Trade by Reactive, never back to the
  Homeowner. A claim window for defects is on the roadmap.
- **Test.** `StreamPayerPause.t.sol`, `test_M3_RetentionIsDeferredPayment_NoPayerPath`.

### M4. Tiny escrows could drain the shared callback reserve

- **Finding.** With a 0.001 USDC minimum, about a thousand tiny escrows expiring together would each trigger a
  refund callback paid from the escrow contract's single ETH reserve. No funds would be lost, but releases would
  wait until the debt was covered.
- **Decision.** The minimum goes up to 0.01 USDC, the same as the stream minimum. Each `lock()` also pays a callback
  fee (0.0005 ETH by default) into the reserve, so every escrow funds its own callback.
- **Test.** `CallbackFee.t.sol` (fee charged and kept as gas, wrong value rejected, many escrows fund the reserve),
  `EscrowOwnerLevers.t.sol` (floor).

### M5. The owner kept two levers over payments

- **Finding.** The owner could raise the fallback delay after an approval, which pushed the Trade's fallback further
  away, and could withdraw the whole callback reserve, which stopped every callback.
- **Decision.** The fallback delay is frozen per escrow at lock. A withdrawal must leave a reserve for each open
  escrow.
- **Test.** `EscrowOwnerLevers.t.sol` (delay frozen at lock, withdrawal keeps the reserve per open escrow, open
  escrows counted correctly).

### M6. Endless refund requests

- **Finding.** When the relay missed an approval, the escrow stayed LOCKED and each skipped refund gave the relay
  another attempt, so requests repeated without limit.
- **Decision.** Skips are counted with a cap. A refund callback that finds the proof verified turns into a release.
- **Test.** `EscrowReactiveRelay.t.sol` (skips bounded, refund turns into release).

### M7. The Homeowner chooses Who approves

- **Finding.** Nothing stops the Homeowner from naming themselves as Who approves. The Trade then cannot dispute a
  missing approval, and the deadline refund goes to the Homeowner.
- **Decision.** Fixed in the third version: `lock` refuses a Who approves equal to the Homeowner who locks
  (`SignerIsPayer`). The contract cannot tell whether another address is still controlled by the Homeowner, so a
  Trade checks Who approves before starting the work (`getEscrowTerms`, event `EscrowTermsSet`). A dispute window
  with simple arbitration is on the roadmap.
- **Test.** `DistinctApprover.t.sol`; the scripts stop before sending anything when both addresses are equal
  (`tests/distinct-approver-scripts.test.mjs`).

### M9. A dry relay needed an operator

- **Finding.** After three unanswered attempts the relay dropped an escrow from its list. Once topped up, it
  followed it again only after a manual `resyncTerms` per escrow (run E4).
- **Decision.** A top-up through `depositGas` revives exhausted entries on its own, in bounded batches, with fresh
  attempts. Closed escrows are never revived. `resyncTerms` stays as a safety net.
- **Test.** `CallbackFee.t.sol` (top-up revives exhausted entries, batches, nothing revived when closed),
  `StreamRelayRevival.t.sol` (same for streams).

### M10. A token that refuses the recipient locked the funds

- **Finding.** If the token blacklisted the Trade after approval, release and fallback reverted, and refund was no
  longer possible: the funds stayed locked.
- **Decision.** Every payment is pushed first. If the token refuses it, the amount is credited to the recipient, who
  can withdraw it later to the same address or to another one. A new on-chain counter, `totalOwed`, lets anyone
  check that the contract holds at least what it owes.
- **Test.** `EscrowOwnerLevers.t.sol` (beneficiary blacklisted: credited then withdrawn elsewhere, refund credited,
  fallback credited), `Conservation.t.sol` (`totalOwed` follows lock, release, refund, credit and withdrawal; a
  payment is refused if the balance is below `totalOwed`).

## Build and publication

### M11. The Pages pipeline trusted too much

- **Finding.** Dependencies were installed without a lockfile, install scripts ran, and the build job held write
  permissions.
- **Decision.** Install from a lockfile with install scripts disabled. Write permissions belong to the deploy job
  only.
- **Test.** The workflow itself, and `tests/opsec-build-pages.test.mjs`.

## Docs and cockpit

M8 (proof tables that did not match the registry): the tables are now generated from `deployments/testnet.json`.
M12 to M16 (the stream run's audit links, the subgraph blocked by the page's content policy, a graph unreachable by
screen readers, a dead end for single-wallet visitors, a lost batch receipt after a timeout) are handled on the
cockpit side: M12 `tests/run-audit.test.mjs`, M13 `tests/cockpit-csp-meta.test.mjs` (the built page allows the
subgraph and the Lasna RPC, nothing else), M14 `tests/graph-a11y-group.test.mjs`, M15 and M16
`tests/plan-builder-self-test-batch-timeout.test.mjs` and `tests/plan-sequential-timeout.test.mjs`.

## Low findings worth naming

- **The stream relay knows the cap.** It no longer asks to pause a stream that has already reached its cap.
- **One clock.** Deadlines are compared on the origin chain's clock, not on the reactive chain's.
- **A verified escrow without its proof hash** leaves the list instead of staying there forever.
- **A zero holdback is settled at acceptance**, with no warranty callback that moves nothing.
- **The work per CRON tick** is checked at deployment (1 to 50).

These are covered by `StreamLowFixes.t.sol` and the relay test files. Every other low and cosmetic finding is
either fixed or kept with a written reason in our review notes. None is dropped silently.

## Rejected

Four findings were rejected after checking: the behavior described could not happen in the code as written.

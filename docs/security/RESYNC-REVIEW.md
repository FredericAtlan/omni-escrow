# Security review — v2 re-announcement (`resyncTerms`)

> Local simulation only: no on-chain call, no key, no secret.
> Tests: `packages/contracts/test/security/ResyncAttacks.t.sol` (run by the project's test command).
> The review found five defects (F1–F5). F1 to F4 were fixed before the v2 deployment. F5 was accepted when this review
> was written and was fixed afterwards, in the third version (deployed on 20 November). Their status is given in each
> finding sheet.
>
> The contract vocabulary is used here: the DAO is the Homeowner who locks, the beneficiary is the Trade, the signer is
> Who approves.

## 1. Scope

| Element | Source read | Role |
|---|---|---|
| `DAOEscrow.resyncTerms(uint256)` | `packages/contracts/src/DAOEscrow.sol` | re-announcement of an open escrow (LOCKED or VERIFIED) by the DAO, the beneficiary or the signer, at most once per `RESYNC_COOLDOWN` (10 min) per escrow, and at most `MAX_RESYNCS` times over the escrow's lifetime |
| `event EscrowResynced(uint256 indexed escrowId, address indexed by, uint8 status, uint64 deadline, bytes32 proofHash)` | same | announces the state, the deadline and the proofHash (non-zero only if VERIFIED) |
| `lastResyncAt(uint256)`, `RESYNC_COOLDOWN()`, `resyncCount(uint256)`, `MAX_RESYNCS()` | same | cooldown and lifetime cap |
| `EscrowReactiveRelay._onResynced(...)` | `packages/contracts/src/reactive/EscrowReactiveRelay.sol` | re-registration, deadline brought up to date, attempts reset, immediate release if VERIFIED, never reopens a terminal entry; since the third version a deadline more than a day away is parked rather than watched (`docs/ESCROW-SPEC.md` section 7) |
| `DeadlineExtended` → `_list` | same | an extension re-registers an escrow whose `EscrowTermsSet` was missed |

The review covers the sources in this repository. Reference specification: `docs/ESCROW-SPEC.md` §4.1
(resyncTerms), §5 (invariant 10), §6 (the two threat rows "reactive contract out of lREACT" and "reactive gas
drain"), §7 (subscriptions, duplicates and event ordering).

## 2. Threat model of the re-announcement

| Actor | Capability | Hostile goal |
|---|---|---|
| Any third party (EOA or contract) | call `resyncTerms` on any escrow | make the relay pay for reactions (lREACT) |
| Party to an escrow (DAO, beneficiary, signer) | re-announce its escrow | drain the gas of the relay or of the escrow, reopen a closed escrow, obtain a release or a refund outside the rules |
| Sybil account | open many minimal-amount escrows while being every party (in the third version the signer must be a second address, each lock pays the callback fee and locks at least the minimum amount) | multiply the billed reactions |
| Disordered network | deliver logs late, twice or out of order (EscrowResynced before EscrowTermsSet) | cause an inconsistent registration or a double outcome |
| Log forger | present a LogRecord from another emitter or another chain | reopen an entry, inject a proofHash |

Trust assumption: only the Reactive system contract calls `react` (`onlySystem` from the library). "Forged" logs
are therefore authentic logs from another contract or another chain, not direct calls.

## 3. Method

- Full local stack: DAOEscrow, ProofVerifier, EscrowReactiveRelay (CRON batch = 5) and the existing mocks
  (`MockSystemContract` placed with `vm.etch`, `MockCallbackProxy`, `MockUSDC`). Logs are passed to the relay as
  `IReactive.LogRecord` (library `reactive-lib-omni` through `@reactive/`). Topics are taken from `.selector` on the
  shipped contracts. Callback requests are delivered by the simulated proxy, with the relay's rvmId.
- `test_Defense_*`: the defense is proven. `test_Finding_*`: the test passes by observing the vulnerable behavior;
  the assertion of the fixed behavior is left as a comment.
- Fuzzing at 1000 runs through inline configuration (`forge-config: default.fuzz.runs = 1000`). Invariants at
  64 runs with depth 40, also through inline configuration. `foundry.toml` is unchanged.

## 4. Attacks → test → verdict

| # | Attack | Test(s) in ResyncAttacks.t.sol | Verdict |
|---|---|---|---|
| A1 | Reactive gas drain: repeated re-announcements of one escrow | `test_Defense_GasDrain_RepeatedResyncSameEscrow`, `test_Defense_GasDrain_PartiesShareCooldown` | defense proven (cooldown plus `MAX_RESYNCS` lifetime cap, `gasStatus()` unchanged) |
| A2 | Reactive gas drain: many escrows | `test_Defense_GasDrain_SybilEscrowsBounded` | **finding F1** (medium), fixed |
| A3 | Reactive gas drain: several parties and third parties | `test_Defense_GasDrain_PartiesShareCooldown`, `test_Defense_GasDrain_ThirdPartiesRejected` | defense proven (cooldown shared by the parties, third parties rejected) |
| A3b | Drain by re-arming release requests (VERIFIED) | `test_Defense_GasDrain_VerifiedResyncRearmBounded` | **finding F2** (low), fixed |
| A4 | Reopening a closed escrow with a forged or replayed log (RELEASED) | `test_Defense_ReleasedNotReopened` | defense proven |
| A5 | Reopening a closed escrow with a forged or replayed log (REFUNDED) | `test_Defense_RefundedNotReopened` | defense proven |
| A5b | Closed escrow whose outcome the relay missed | `test_Defense_MissedTerminalEvent_EntryClosedBySkip` | **finding F3** (medium), fixed |
| A6 | Race between re-announcement, proof, refund and claimFallback | `testFuzz_RaceResyncProofRefundFallback` (1000 runs), `invariant_ResyncSingleOutcome` | defense proven |
| A7 | Re-announcement of a VERIFIED escrow with a proofHash different from the verifier's | `test_Defense_VerifiedResyncWrongProofHash` | defense proven (`ProofHashMismatch(id)`, forged log rejected) |
| A8 | Double release | `test_Defense_DoubleRelease`, `testFuzz_RaceResyncProofRefundFallback` | defense proven (see I3 on "reverts") |
| A9 | Reversed event order (EscrowResynced before EscrowTermsSet) | `test_Defense_ResyncBeforeTermsSet_ReleasePath`, `test_Defense_ResyncBeforeTermsSet_RefundOnlyAfterDeadline` | defense proven |
| A10 | Round-robin cursor overflow after re-registration | `test_Defense_CursorAfterReinscription` | defense proven |
| A11 | Cooldown at the exact boundary | `test_Defense_CooldownExactBoundary`, `testFuzz_CooldownBoundary` (1000 runs) | defense proven (`nextAt - 1`: `ResyncCooldown(nextAt)`; `nextAt`: accepted) |
| A12 | Caller = the escrow itself | `test_Defense_IllegitimateCaller_EscrowItselfAndInfra` | defense proven (`NotEscrowParty`); see F4 |
| A13 | Caller = a contract | `test_Defense_IllegitimateCaller_ThirdPartyContractAndAccount`, `test_Defense_ContractParty_BatchInSameTxBounded` | defense proven |
| — | Relay topics consistent with delivered events | `test_Defense_TopicsAlignedWithDeliveredEvents` | compliant |
| — | Refund loop (found during the review) | `test_Finding_VerifiedAtVerifierMissed_RefundRetriesUnbounded` | **finding F5** (low), accepted at the time, fixed in the third version |

Details of the proven defenses:
- **A4/A5.** After the outcome, a re-announcement by each party reverts with `EscrowNotOpen(id)`. The EscrowResynced
  log captured while the escrow was open, replayed as is, is ignored (`DuplicateLogIgnored(key)`). The same content
  delivered again in a new transaction (out of order) does not reopen the terminal entry. Forged logs are rejected:
  `ReactiveWrongContract(forger)` (other emitter), `ReactiveWrongChain(999)` (other chain) and `ReactiveWrongTopic`
  (escrow topic presented at the verifier's address). A fingerprint (state, balances of the escrow, the DAO and the
  beneficiary, `openCount`, `cursor`, `callbackCount`, `cronActive`, relay entry) is identical before and after.
- **A9.** A single re-registration, exact deadline, no callback before the deadline or without a proof. No refund at
  the exact deadline (`block.timestamp > deadline` required): a single one afterwards, to the locking DAO.
- **A10.** 13 escrows, of which 3 re-registered by DeadlineExtended and 3 by re-announcement, and 2 closed along the
  way. A full rotation requests exactly one refund per expired escrow. Extra ticks request none. A tick with an
  empty registry and a stale cursor does not panic. Second phase, 12 escrows closed in the middle of the rotation:
  none is skipped, none is processed twice.

## 5. Finding sheets

### F1 — Reactive gas drain through many escrows (per-escrow cooldown, no minimum amount)

- **Severity**: medium
- **Contract · function**: `DAOEscrow.resyncTerms` / `DAOEscrow.lock` → `EscrowReactiveRelay.react` (`_onResynced`)
- **Step-by-step scenario** (before the fix):
  1. A single account opens N escrows of 1 token unit. It is their DAO, beneficiary and signer, and sets a distant
     deadline (365 days). (Today `lock` refuses a signer equal to the DAO, takes the callback fee and a minimum amount
     of 0.01 token, so the account needs a second address as signer; the test uses one.)
  2. Every `RESYNC_COOLDOWN` period, it re-announces the N escrows. Each re-announcement is accepted: the cooldown
     is counted per escrow, not per account.
  3. The relay pays N reactions per period (billed in lREACT), forever. The attacker only pays the gas of the
     transactions on the funds chain, and only locks N minimal units.
  4. With 20 escrows over one hour, 20 × 6 = 120 reactions were observed, with the escrow's `gasStatus()`
     unchanged: the cost is borne by the relay.
- **Fix options considered**: a per-caller cooldown in addition to the per-escrow one; a minimum lock amount set
  by the owner; a relay-side budget of re-announcements per block window; restricting re-announcement to the DAO,
  the only party that locked funds.
- **Status**: **fixed before the v2 deployment**: at most `MAX_RESYNCS` (3) re-announcements per escrow over its
  lifetime, in addition to the cooldown (`ResyncLimit(uint256)`, view `resyncCount`). The cost for the relay is
  bounded per open escrow, like the registration itself. Test: `test_Defense_GasDrain_SybilEscrowsBounded`.

### F2 — A re-announcement of a VERIFIED escrow re-arms MAX_ATTEMPTS release requests

- **Severity**: low
- **Contract · function**: `EscrowReactiveRelay._onResynced` (`releaseAttempts = 0`, then `_onVerified`)
- **Step-by-step scenario** (before the fix):
  1. The escrow is VERIFIED, but callbacks are no longer delivered to it (escrow in debt, proxy down).
  2. The relay emits 3 requests, the v1 bound (`MAX_ATTEMPTS`), then stops.
  3. A party re-announces. The counter is reset: 1 immediate request, then 2 re-emissions by the CRON.
  4. Every 10 minutes, 3 new billed requests: 3 × (k + 1) were observed for k = 4 re-announcements. If the release
     fails instead of being undelivered, each delivered callback is also billed to the escrow's shared gas.
- **Fix options considered**: do not reset `releaseAttempts` in `_onResynced` when the entry is already verified, or
  cap a cumulative total per escrow. The fallback claim remains the beneficiary's remedy, and the test checks it.
- **Status**: **fixed with F1**: re-arming stays possible (it is the purpose of the re-announcement when callbacks
  were missed), but `MAX_RESYNCS` bounds the total to `MAX_ATTEMPTS × (1 + MAX_RESYNCS)` requests over the escrow's
  lifetime; the beneficiary keeps `claimFallback`. Test: `test_Defense_GasDrain_VerifiedResyncRearmBounded`.

### F3 — Closed escrow whose outcome the relay missed: entry never closed, CRON billed forever

- **Severity**: medium
- **Contract · function**: `EscrowReactiveRelay._onSkipped` (RELEASED/REFUNDED states ignored) and
  `DAOEscrow.resyncTerms` (`EscrowNotOpen` for a closed escrow)
- **Step-by-step scenario** (before the fix):
  1. The relay is out of funds when the escrow is refunded by the DAO (or released): `FundsRefunded` /
     `FundsReleased` is missed.
  2. The CRON requests `refundExpired`. The escrow answers `CallbackSkipped(id, refundExpired, 3)`, which the relay
     ignores. After `MAX_ATTEMPTS`, no more requests, but the entry stays in the registry.
  3. `resyncTerms` refuses a closed escrow (`EscrowNotOpen`), and `syncCron()` only follows the registry.
  4. `openCount() == 1` and `cronActive == true` forever: every tick is billed (about 807 per day on Cron100, an
     *inferred* estimate from spec §8). This is precisely the case v2 was meant to repair ("after a missed event").
- **Fix options considered**: in `_onSkipped`, treat a `CallbackSkipped` whose state is RELEASED (2) or REFUNDED (3)
  as an outcome, for any action; or let `resyncTerms` also emit for a closed escrow and have `_onResynced` close the
  entry.
- **Status**: **fixed before the v2 deployment**: `_onSkipped` closes the entry (`terminal`, `_unlist`,
  `EscrowClosed`) as soon as a `CallbackSkipped` carries the RELEASED or REFUNDED state, whatever the action. Test:
  `test_Defense_MissedTerminalEvent_EntryClosedBySkip` (a single request, empty registry, CRON unsubscribed).

### F4 — `lock` accepted `beneficiary == address(escrow)`: funds released to the escrow and stuck

- **Severity**: low
- **Contract · function**: `DAOEscrow.lock`
- **Step-by-step scenario** (before the fix):
  1. A DAO locks with the escrow's address as beneficiary (input error).
  2. The escrow becomes a "party" by name: a re-announcement under its identity passes under `vm.prank`, although
     no real call path exists.
  3. The proof is validated and the release transfers the tokens from the escrow to itself. The escrow is RELEASED,
     but the balance stays in the contract, outside any open escrow. `withdrawGas` only moves ETH: the funds are
     permanently stuck, and the balance exceeds the LOCKED+VERIFIED sum.
- **Fix options considered**: reject `beneficiary == address(this)` in `lock` with a dedicated error.
- **Status**: **fixed before the v2 deployment**: `lock` reverts with `InvalidBeneficiary()`. Test:
  `test_Defense_EscrowAsBeneficiary_Refused`.

### F5 — Proof validated at the verifier but MilestoneVerified missed: refunds requested without bound

- **Severity**: low
- **Contract · function**: `EscrowReactiveRelay._onSkipped` (decrement of `refundAttempts` on LOCKED state) and
  `_onResynced` (re-announcing a LOCKED escrow does not carry the "proof validated at the verifier" information)
- **Step-by-step scenario** (before the fix):
  1. The proof is validated, but the relay misses `MilestoneVerified`, and nobody calls `recordVerification`.
  2. The deadline passes and the CRON requests `refundExpired`. The escrow skips it (proof validated) with the
     LOCKED state, and the relay decrements `refundAttempts`.
  3. A new request goes out every `RETRY_BLOCKS`, without bound: 6 were observed for `MAX_ATTEMPTS = 3`. Each
     delivered callback is billed to the escrow's gas. Re-announcing does not change this.
  4. Remedy open to anyone: `recordVerification`, which emits EscrowVerified and triggers the release. The test
     checks it.
- **Test**: `test_Finding_VerifiedAtVerifierMissed_RefundRetriesUnbounded` (the name is kept; since the fix it asserts
  that refund requests stay within `MAX_ATTEMPTS` and that the relay releases the escrow, once).
- **Fix options considered** (when the review was written): in `_onSkipped`, only decrement if the deadline seen by the
  relay is after `block.timestamp` (the real clock-skew case). Other options: have `CallbackSkipped` carry the reason for
  the skip, or have `resyncTerms` announce the verifier's status (`isVerified`, `proofHashOf`) for a LOCKED escrow.
- **Status**: accepted for the submission cut when this review was written (rationale: the beneficiary has every reason
  to call `recordVerification`, or a third party does, which stops the loop; the rate was bounded to 1 request per
  `RETRY_BLOCKS`; the defect predates v2, status *inferred*). **Fixed in the third version** (control audit M6), by two
  changes: `DAOEscrow.refundExpired` on a LOCKED escrow whose proof the verifier has already validated records VERIFIED
  (`EscrowVerified` carries the proofHash) and answers `CallbackSkipped` with state VERIFIED, so the relay requests the
  release and stops asking for a refund; and a refund skipped on a LOCKED escrow (clock skew) gives its attempt back at
  most `MAX_REFUND_SKIPS` (3) times per escrow, so a refund is requested at most `MAX_ATTEMPTS + MAX_REFUND_SKIPS`
  times between two deadline changes.

## 6. Low and info findings

| ID | Severity | Subject | Reference |
|---|---|---|---|
| F2 | low | re-arming MAX_ATTEMPTS through re-announcement | sheet §F2 |
| F4 | low | beneficiary = escrow | sheet §F4 |
| F5 | low | refund loop on a validated but missed proof (fixed in the third version) | sheet §F5 |
| I1 | info | The frozen v1 ABI list does not include `resyncTerms`, `EscrowResynced`, `lastResyncAt` or `RESYNC_COOLDOWN`; `packages/contracts/abi/DAOEscrow.json` contains them, as does the node ABI test. They are the documented v2 ABI additions (version labels at the top of `docs/ESCROW-SPEC.md`). The third-version additions (`callbackFee`, `depositGas`, `totalOwed`, `withdrawCredit`…) are in `deployments/abi/v3/DAOEscrow.json`, not in that file. | — |
| I2 | info | Exact cooldown boundary. Spec §4.1 says `ResyncCooldown(uint64)` "gives the next possible time"; the code accepts at `nextAt` and rejects at `nextAt - 1`. Compliant, proven. | `test_Defense_CooldownExactBoundary`, `testFuzz_CooldownBoundary` |
| I3 | info | "A second release reverts." `claimFallback` does revert (`NotVerified`), but a second `releaseFunds` callback is skipped without reverting (`CallbackSkipped`), as spec §4.1 and §5 invariant 8 require. No second transfer in either case. | `test_Defense_DoubleRelease` |
| I4 | info | `FallbackClaimed` is always emitted together with `FundsReleased` (spec §4.1). The "single outcome" invariant is therefore expressed as FundsReleased + FundsRefunded ≤ 1 and FallbackClaimed ≤ FundsReleased. | `invariant_ResyncSingleOutcome` |
| I5 | info | A contract that is legitimately the DAO (multisig) can re-announce, but not twice in the same transaction: the whole transaction is reverted. | `test_Defense_ContractParty_BatchInSameTxBounded` |

## 7. Invariants and fuzzing

| Property | Test | Status at the last run |
|---|---|---|
| Conservation of funds: escrow token balance = Σ LOCKED+VERIFIED amounts = locked − released − refunded | `invariant_ResyncFundsConservation` | green |
| A single outcome per deposit, no transition out of RELEASED/REFUNDED, re-announcement without effect on state and funds, third parties rejected | `invariant_ResyncSingleOutcome` | green |
| The relay never reopens a closed escrow (registry = LOCKED or VERIFIED escrows) | `invariant_RelayNeverReopensTerminal` | green |
| Cooldown boundary (1000 runs) | `testFuzz_CooldownBoundary` | green, no counterexample |
| Races between re-announcement/proof/refund/refundExpired/claimFallback/releaseFunds/CRON (1000 runs × 12 steps) | `testFuzz_RaceResyncProofRefundFallback` | green, no counterexample |

The `ResyncHandler`, specific to this file, drives the following actions: lock, submitProof, recordVerification,
releaseFunds (valid or wrong hash), refundExpired, refund, claimFallback, extendDeadline, **resyncTerms** (DAO,
beneficiary, signer or third party, with double weight), replay and out-of-order redelivery of the last
EscrowResynced, CRON tick with callback delivery, and time jumps. Each event is passed to the relay.

## 8. Static analysis

Not run: no static analyzer was available in the review environment, so no result is reported here. To run if the
tool is installed (for example `slither . --foundry-out-directory out`), then report the results here without
interpretation.

## 9. Outcome

F1, F2, F3 and F4 are fixed in the code before the v2 redeployment of the three stacks; their observation tests were
replaced by defense tests (`test_Defense_*`). F5 was accepted when this review was written (`recordVerification`, open
to anyone, stops the loop) and was fixed in the third version: its test was rewritten to assert the fixed behavior but
keeps its original name.

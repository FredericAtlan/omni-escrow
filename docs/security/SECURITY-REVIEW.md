# Contract security review

Scope: `packages/contracts/src/ProofVerifier.sol`, `packages/contracts/src/DAOEscrow.sol`,
`packages/contracts/src/reactive/EscrowReactiveRelay.sol` (and its parent `OmniEscrowReactive.sol` for `react`).
The review itself changes no source, frozen ABI or `foundry.toml`: each defect is documented and proven by a GREEN
forge test that asserts the observed behavior. Such a test is inverted when the defect is fixed.

Assumption (status `inferred`): the current sources are assumed identical to the deployment referenced in
`deployments/testnet.json` (third version, deployed on 20 November). The bytecode/source match is not checked here (no
network access).

The contract vocabulary is used in this report: the locking DAO is the Homeowner who pays, the beneficiary is the Trade,
the designated signer is Who approves. `StreamEscrow` and its relay have their own review
(`docs/security/STREAM-SECURITY-REVIEW.md`) and are out of scope here.

The first sections describe the reviewed state, finding by finding. What the third version changed since is summarized
in "Changes since this review (third version)", followed by a section on the signed plan, both placed before the
follow-up review.

## Threat model

| Actor | Capabilities | Trust |
| --- | --- | --- |
| Locking DAO | `lock` (payable: pays the callback fee), `extendDeadline` (cooldown and cap), `refund`, `resyncTerms` on its own escrows; designates signer and deadline; the signer must be another address than the DAO (`SignerIsPayer`) | trusted for its own escrow, hostile to others |
| Beneficiary | `claimFallback`, `resyncTerms`; can submit a signed proof | wants to be paid as early as possible, even after the deadline |
| Designated signer | signs `(escrowId, proofHash)` with EIP-712; may call `resyncTerms` | semi-trusted (chosen by the DAO, never the DAO's own address) |
| Any third party | `submitProof`, `recordVerification`, `coverDebt`, `depositGas`, sending ETH | hostile |
| Escrow owner (deployer) | `withdrawGas` (leaves a reserve per open escrow), `setFallbackDelay` (later escrows only), `setGasAlertThreshold`, `setMinLockAmount` and `setCallbackFee` (within hard bounds) | administrator, must not touch escrowed funds |
| Reactive Callback Proxy | `releaseFunds`, `refundExpired`, `pay` | trusted for delivery, not for ordering or timing |
| Reactive contract (relay) | requests the callbacks, `rvmId` rewritten by the network | trusted, may deliver late or twice |
| Token issuer | can enable transfer fees (fee-on-transfer token) or refuse a recipient (blacklist) | outside the project's control |

The 7 threats in scope: proof replay, third-party signature, deadline/proof race, double payment
(late callback + fallback), Reactive debt, NotEscrowDAO, fee-on-transfer tokens.

Target invariants: conservation of funds and a single outcome per deposit.

## Method

1. Reading of the installed sources: actual errors (`NotEscrowDAO`, `OnlyEscrow`, `InvalidSignature`…),
   `CallbackSkipped` paths, state transitions (codes 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED).
2. Unit attack tests, one per threat (`packages/contracts/test/security/ThreatProof.t.sol`,
   `ThreatLifecycle.t.sol`, `FeeOnTransfer.t.sol`). Naming: `test_<ID>_…` for a finding (ID without its dash,
   e.g. `test_M1_…`), a descriptive name for a threat covered without defect. Each finding carries
   `/// @custom:finding <ID>`.
3. Invariants with a multi-actor handler (`EscrowHandler.sol`, `EscrowInvariants.t.sol`): 2 DAOs,
   2 beneficiaries, 2 signers, callbacks delivered by `MockCallbackProxy`, free time jumps and jumps right around
   the deadlines (deadline − 2 s … deadline + 2 s). Inline setting:
   `invariant.runs = 64`, `invariant.depth = 60` (bounded test time).
4. Fuzzing at 1000 runs (`/// forge-config: default.fuzz.runs = 1000`):
   `testFuzz_LockAmountAndDeadline`, `testFuzz_ProofDeadlineFallbackOrder`,
   `testFuzz_RandomSignatureRejected`, `testFuzz_ForeignKeySignatureRejected`.
5. Follow-up review of the deadline-bound proof fix and of the automatic CRON (dedicated section at the end of this
   report): `SecurityFixes.t.sol` (fuzzing of the deadline bound `testFuzz_M1_ProofBoundByCurrentDeadline`),
   `ProofVerifierExternalCall.t.sol` (external call in `submitProof`, mock `mocks/ReentrantEscrowTerms.sol`),
   `RelayCron.t.sol` (automatic CRON of the relay, mock `mocks/RevertingSystemContract.sol`). The invariant handler
   also explores proofs right around the current deadline (`submitProofAroundDeadline`) and extensions after the
   deadline; new invariant `invariant_proofBoundByCurrentDeadline`. These findings carry the tag
   `@custom:finding-review N-<k>`.

## Static analysis

Slither (or another analyzer): not run — tool not available. Only the project's test command was run and nothing was
installed; no static analysis result is therefore reported here. To run if you wish (`slither .` at the root, with the
existing Foundry configuration).

## Findings

Severity threshold of this review: medium. Low and info observations are in the appendix.

| ID | Severity | Contract | Title | Proof test | Status | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| M-1 | medium | ProofVerifier / DAOEscrow | A proof submitted after the deadline, before any refund, permanently blocked the refund and released the funds | `test_M1_ProofAfterDeadline_IsRejected_RefundStillWorks` | fixed — packages/contracts/test/security/ThreatLifecycle.t.sol::test_M1_ProofAfterDeadline_IsRejected_RefundStillWorks ; packages/contracts/test/security/ThreatLifecycle.t.sol::test_M1_ProofAtDeadline_Accepted_ExtensionReopensWindow | Applied: `submitProof` reads the current deadline from `DAOEscrow.getEscrowTerms` and reverts with `ProofAfterDeadline` if `block.timestamp > deadline` (same bound as `refund` / `refundExpired`). Side effect cross-chain: see N-6. |

M-1 details (before the fix): `ProofVerifier.submitProof` did not know the deadline. After `deadline`, as long as
neither the DAO (`refund`) nor the CRON (`refundExpired`) had acted, the signer could still validate; `refund` then
reverted with `MilestoneAlreadyVerified` and `releaseFunds` paid the beneficiary, against the rule "once this delay
has passed without a verified proof, the DAO gets its funds back".

Fix verified: the proof is bounded by the CURRENT deadline (extensions included). Proofs:
- `test_M1_ProofAfterDeadline_IsRejected_RefundStillWorks` (ThreatLifecycle.t.sol): proof at deadline + 3 days
  rejected (`ProofAfterDeadline`), then refund of the exact amount to the DAO, beneficiary never credited;
- `test_M1_ProofAtDeadline_Accepted_ExtensionReopensWindow` (ThreatLifecycle.t.sol): proof at the exact deadline
  accepted; after the deadline, `extendDeadline` by the DAO reopens the window;
- `testFuzz_M1_ProofBoundByCurrentDeadline` (SecurityFixes.t.sol, 1000 runs): `submitProof` succeeds if and only if
  `block.timestamp <=` current deadline and the escrow is LOCKED, with or without an extension, with or without a
  prior refund;
- `invariant_proofBoundByCurrentDeadline` (EscrowInvariants.t.sol, 64 × 60 calls): same property under random
  sequences, including proofs submitted right around the current deadline.

## Threats covered without defect

| Threat | Observed behavior | Proof test |
| --- | --- | --- |
| Proof replay | Resubmission on the same escrowId rejected (`AlreadyVerified`) | `test_ProofReplaySameEscrow` |
| Proof replay | Signature of one escrow rejected on another escrowId and on another deployment (EIP-712 domain) | `test_ProofReplayOtherEscrow` |
| Third-party signature | Signer of another DAO or the beneficiary rejected (`InvalidSignature`) | `test_ThirdPartySignatureRejected` |
| Third-party signature | Any key other than the designated signer's rejected (fuzz 1000) | `testFuzz_ForeignKeySignatureRejected` |
| Third-party signature | Random signature bytes rejected (fuzz 1000) | `testFuzz_RandomSignatureRejected` |
| Third-party signature | Malleable signature (high s, flipped v), v outside {27,28}, 64-byte form, zero signature rejected | `test_MalleableHighSRejected` |
| Third-party signature | No third party (owner included) designates or changes a signer (`OnlyEscrow`, `MilestoneAlreadyRegistered`) | `test_SignerCannotBeChangedByThirdParty` |
| Third-party signature | The paying DAO cannot designate its own address as signer (`SignerIsPayer`, third version); a distinct address that the DAO controls cannot be detected on-chain | `test_Lock_SignerEqualsPayer_Reverts_NothingMoves`, `testFuzz_Lock_AnySignerButPayer` (DistinctApprover.t.sol) |
| Deadline/proof race | Proof just before the deadline then `refundExpired`: refund skipped (`CallbackSkipped`), release | `test_RaceProofBeforeDeadlineThenRefundExpired` |
| Deadline/proof race | `refundExpired` then proof: release skipped (`CallbackSkipped` state 3), beneficiary not credited | `test_RaceRefundExpiredThenProof` |
| Deadline/proof race | VERIFIED → REFUNDED impossible (`NotLocked`, `CallbackSkipped` state 4) | `test_VerifiedCannotBeRefunded` |
| Deadline/proof race | Random order of proof / deadline / refund / fallback / callback: a single outcome (fuzz 1000) | `testFuzz_ProofDeadlineFallbackOrder` |
| Double payment | `claimFallback` then late `releaseFunds`: `CallbackSkipped` state 2, a single credit | `test_FallbackThenLateCallbackPaysOnce` |
| Double payment | `releaseFunds` then `claimFallback`: `NotVerified`, a single credit | `test_CallbackThenFallbackPaysOnce` |
| Double payment | `refundExpired` / `refund` after a release skipped or rejected | `test_RefundAfterReleaseSkipped` |
| Double payment | Double refund rejected (`AlreadyRefunded`, `CallbackSkipped` state 3) | `test_DoubleRefundRejected` |
| Double payment | Invariant: at most one outcome per deposit, terminal state frozen | `invariant_singleOutcomePerEscrow` |
| Double payment | Invariant: balance == Σ open escrows, credits == amounts | `invariant_fundsConservation` |
| Reactive debt | `pay` by the proxy within the balance, revert beyond, tokens intact | `test_PayWithinAndBeyondBalance` |
| Reactive debt | Debt above the balance: `coverDebt` reverts, debt unchanged (`gasStatus`), paid off after funding | `test_DebtAboveBalance` |
| Reactive debt | `withdrawGas` owner only, bounded by the ETH balance and by the reserve kept for open escrows (`gasReserve()`), escrowed tokens intact | `test_WithdrawGasIsolatedFromEscrowedTokens` |
| Reactive debt | Without gas, the fallback paths (`recordVerification` + `claimFallback`, `refund`) stay open | `test_NoGasFallbackPaths` |
| Reactive debt | `pay`, `withdrawGas`, `setFallbackDelay`, `setGasAlertThreshold` rejected for unauthorized callers | `test_AdminAndGasAccessControl` |
| NotEscrowDAO | `refund` and `extendDeadline` by another DAO, the beneficiary, the owner, the proxy: `NotEscrowDAO` | `test_NotEscrowDAO` |
| NotEscrowDAO | `releaseFunds` / `refundExpired` outside the proxy or with an `rvmId` other than `reactiveRvmId`: revert | `test_CallbacksRejectUnauthorizedCallers` |
| NotEscrowDAO | Legitimate proxy with a `proofHash` different from the validated proof: `ProofHashMismatch` | `test_ReleaseRejectsWrongProofHash` |
| NotEscrowDAO | `EscrowReactiveRelay.react` rejected outside the system service; the constructor (code of the official library) does subscribe with the simulated system contract at the `LASNA_SYSTEM_CONTRACT` address | `test_RelayReactOnlySystem` |
| Fee-on-transfer tokens | Fees active at lock time: `lock` reverts (`TokenTransferFailed`), no under-collateralized escrow | `test_FeeTokenLockRejected` |
| Deadline/proof race | Fuzzing of the `lock` amount (from the current minimum) and deadline: past deadline rejected (`DeadlineInPast`), deadline beyond 365 days rejected (`DeadlineTooFar`), exact terms and balance (fuzz 1000) | `testFuzz_LockAmountAndDeadline` |

## Appendix — below the threshold

| ID | Severity | Contract | Title | Proof test | Status | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| L-1 | low | DAOEscrow | Fees enabled after `lock` (taken from the recipient): the beneficiary or the DAO receives less than the amount announced by `FundsReleased` / `FundsRefunded`; solvency preserved | `test_L1_FeeAfterLockRecipientReceivesLess` | accepted | Only accept tokens without fees (USDC); document the list of allowed tokens at deployment. |
| L-2 | low | DAOEscrow | Fees enabled after `lock` and paid by the sender: the last escrow becomes insolvent, its release reverts (`TokenTransferFailed`). Third version: the shortfall is readable on-chain (`totalOwed()` against the token balance) and a payment never goes out of a contract whose balance is below `totalOwed()`, so one escrow is never paid with another's funds | `test_L2_SenderPaysFeeLastEscrowInsolvent` | documented — fix deferred | Measure the balance before/after on the way out, or account per escrow for the balance actually held. |
| L-3 | low | ProofVerifier | Proof accepted on an already REFUNDED escrow: `MilestoneVerified` emitted with no effect (misleading signal for the indexer and the notifications) | `test_L3_ProofOnRefundedEscrow_IsRejected` | fixed — packages/contracts/test/security/ThreatLifecycle.t.sol::test_L3_ProofOnRefundedEscrow_IsRejected | Applied with the M-1 fix: a REFUNDED escrow is necessarily expired (`refund` requires `block.timestamp > deadline`, `extendDeadline` requires LOCKED), so `submitProof` reverts with `ProofAfterDeadline` and no longer emits `MilestoneVerified`. |
| L-4 | low | DAOEscrow | Retroactive `setFallbackDelay`: the owner could delay by up to 30 days the fallback claim of escrows that were already VERIFIED. Fixed in the third version: `lock` freezes the current delay in each escrow (`fallbackDelayOf`) and `setFallbackDelay` only affects later escrows. The test name is kept; it now asserts that an existing escrow keeps its frozen delay | `test_L4_FallbackDelayRetroactive` | fixed — packages/contracts/test/security/ThreatLifecycle.t.sol::test_L4_FallbackDelayRetroactive | Applied (the delay is frozen at lock, which is earlier than the `recordVerification` point first proposed). |
| I-1 | info | DAOEscrow | `claimFallback` emits `FundsReleased` then `FallbackClaimed` for a single payment | `test_I1_FallbackEmitsReleasedAndClaimed` | accepted | Do not add up both events on the indexer side. |
| I-2 | info | DAOEscrow | `coverDebt` callable by any account; it only pays the announced debt, to the proxy, with no gain for the caller | `test_I2_CoverDebtPermissionless` | accepted | None. |
| I-3 | info | DAOEscrow | `releaseFunds` accepts an escrow still LOCKED if the verifier validated the proof: direct LOCKED → RELEASED transition without the VERIFIED state (`verifiedAt` stays 0); without a validated proof, `ProofNotVerified` | `test_I3_ReleaseDirectFromLockedWithoutRecord` | accepted | Consumers (indexer, cockpit, notifications) accept LOCKED → RELEASED; otherwise, call `recordVerification` in `releaseFunds` before `_release`. The invariant only accepts this transition if the proof was validated before the call. |
| I-4 | info | DAOEscrow | `recordVerification` callable by any account; it requires the proof validated by the verifier (`ProofNotVerified` otherwise) and a LOCKED escrow (`NotLocked`), moves no funds and only starts the fallback claim delay | `test_I4_RecordVerificationPermissionless` | accepted | None (intended: the beneficiary does not depend on Reactive). |

Limit: deployed bytecode / source match not checked here (offline); the contracts are verified on the explorers
(`scripts/verify-contracts.sh`).

## Changes since this review (third version)

The third version (`deployments/testnet.json`, 20 November) changed the escrow and the relay after the findings above.
Each change has its own forge tests; this report does not re-audit them line by line, it lists them so that the sections
above are not read as the current surface.

| Change | Where | Tests |
| --- | --- | --- |
| Who approves is never the payer: `lock` refuses a signer equal to `msg.sender` (`SignerIsPayer`) | `DAOEscrow.lock` | `DistinctApprover.t.sol` |
| Callback fee paid at `lock` (`callbackFee`, default 0.0005 ETH, owner-set up to 0.01 ETH, kept in the gas reserve); `depositGas` has a minimum (0.001 ETH) | `DAOEscrow` | `CallbackFee.t.sol`, `EscrowAuditV3.t.sol` |
| Lock minimum (`minLockAmount`, floor 10,000 base units, that is 0.01 token with 6 decimals) and a deadline at most 365 days ahead | `DAOEscrow.lock`, `extendDeadline` | `AntiSpam.t.sol` |
| Owner levers bounded: fallback delay frozen at lock (L-4), gas reserve of 0.001 ETH kept per open escrow | `DAOEscrow.setFallbackDelay`, `withdrawGas` | `EscrowOwnerLevers.t.sol` |
| Deadline extensions bounded: one per 10 minutes, at most 5 per escrow | `DAOEscrow.extendDeadline` | `EscrowExtendBounds.t.sol` |
| A payment the token refuses is credited and withdrawn later (`withdrawCredit`, `withdrawCreditTo`); `totalOwed()` makes conservation readable on-chain | `DAOEscrow` | `EscrowOwnerLevers.t.sol`, `Conservation.t.sol` |
| A refund that finds the proof already validated records VERIFIED and lets the relay release instead (see F5 in `RESYNC-REVIEW.md`); a gas top-up revives escrows whose attempts ran out; far deadlines are parked behind a slow clock | `DAOEscrow.refundExpired`, `EscrowReactiveRelay` | `ResyncAttacks.t.sol`, `CallbackFee.t.sol`, `EscrowAuditV3.t.sol` |

## Signed plan: what the contracts guarantee and what the application checks

The signed plan (README, "Signed plan") adds no contract and no contract function. It is a way of using the escrow that
is deployed: the application turns an agreement between the Homeowner, the Trade and Who approves into ordinary
escrows. This section says which guarantees come from the contracts and which come from the application, so that
nothing is read as on-chain when it is not.

What the contracts guarantee, escrow by escrow:

- **One escrow per part, each with its own deadline.** A step is locked as one main escrow plus up to three penalty
  parts (the ladder). Every part is a separate `lock`, with its own amount and its own deadline: the part `j` falls due
  at the planned date plus `j - 1` intervals, the main escrow at the final date. For the contracts they are unrelated
  escrows; nothing on-chain links them.
- **A proof after its escrow's deadline is refused.** `ProofVerifier.submitProof` reads the current deadline of that
  escrow and reverts with `ProofAfterDeadline` when `block.timestamp` is later (finding M-1; fuzzed in
  `testFuzz_M1_ProofBoundByCurrentDeadline`). A late part therefore cannot be approved, and the Reactive CRON refunds
  it to the Homeowner through `refundExpired` (or the Homeowner calls `refund`), without an arbiter. Approving a later
  part does not revive an earlier one: each escrow is judged alone.
- **Who approves is checked on-chain, for each approval.** The approval is the EIP-712 signature of the designated
  signer over `(escrowId, proofHash)`, checked by `ProofVerifier`; the signer cannot be the Homeowner's own address
  (`SignerIsPayer`).
- **One outcome per escrow, and conservation.** A released escrow can never be refunded and the reverse (invariants
  `invariant_singleOutcomePerEscrow` and `invariant_fundsConservation`); the release goes to the Trade named at lock,
  the refund to the Homeowner who locked.

What the contracts do not check (the application does):

- **The three plan signatures.** The Homeowner, the Trade and Who approves each sign the plan with EIP-712 (domain
  `Omni-Escrow Signed Plan`, a different name and verifying contract from the proof domain of `ProofVerifier`) before
  any money is locked. No contract receives or verifies these signatures: they are checked by the application and by
  the audit file, not by the contract. A new version of the plan has a new fingerprint and needs the three signatures
  again.
- **That the escrows match the plan.** The contracts do not know the plan, its amounts, its dates, the penalty cap of
  half a step, or that every part was locked. The application builds the ladder from the plan (parts rounded
  down, the main escrow keeping the rest) and locks it; the Trade, who is not the caller of `lock`, should compare the
  escrows on-chain (`FundsLocked`, `EscrowTermsSet`, `getEscrowTerms`) with the plan it signed before starting the work.
- **The plan fingerprint in the proof hash.** At each approval the application submits
  `keccak256(abi.encode(planHash, escrowId))` as the `proofHash`. `ProofVerifier` accepts any non-zero hash that Who
  approves has signed, so the link to the plan is a convention checked by recomputing the hash from the signed plan, not
  a rule of the contract. It appears in `MilestoneVerified` and in `FundsReleased` only for the parts that were approved:
  a part refunded for lateness never carries it, so the plan reaches the chain with the first approval.
- **When the work was done.** Lateness is measured when the approval is submitted, not when the Trade says the work is
  finished.

What was played: two runs on Ethereum Sepolia on 3 December, recorded in `deployments/testnet.json` under
`liveScenarios.SP1` and `liveScenarios.SP2`. In the first (escrows #91 to #96) five escrows were released and one
penalty part (#95) was refunded; in the second (escrows #97 to #99) the main escrow (#97) was released and both penalty
parts (#98 and #99) were refunded. No forge test models the ladder as a whole, since it is a set of ordinary escrows: the per-escrow
guarantees above are covered by the tests cited in this report, and the ladder arithmetic, the fingerprint and the
signature checks by the application tests (`tests/signed-plan-ladder.test.mjs`, `tests/signed-plan-sign.test.mjs`).

## Follow-up review: deadline-bound proofs and automatic CRON

Scope: the M-1 fix (proof bounded by the current deadline read from `DAOEscrow.getEscrowTerms`) and the automatic CRON
of `EscrowReactiveRelay` (v1.5: `cronActive`, `CronSwitched`, `CronSwitchFailed`, `syncCron` open to anyone). The
current state of `packages/contracts/src/ProofVerifier.sol` and `packages/contracts/src/reactive/EscrowReactiveRelay.sol`
was read in full. Each finding is proven by a GREEN forge test that asserts the current behavior; a test that proves a
defect states that it must be inverted once the proposed fix N-<k> is applied.

### Changes reviewed

| Change | Subject | Review |
| --- | --- | --- |
| M-1 fix in `ProofVerifier` | Proof bounded by the current deadline (`getEscrowTerms`) | complete (N-4, N-5, N-6, N-7; M-1 and L-3 move to "fixed") |
| `EscrowReactiveRelay` v1.5 | Automatic CRON, `cronActive`, `CronSwitched`, `CronSwitchFailed`, `syncCron` | complete (N-1, N-2, N-3) |

### Follow-up findings

| ID | Severity | Component | Description | Proof | Status | Proposed fix |
| --- | --- | --- | --- | --- | --- | --- |
| N-1 | low | EscrowReactiveRelay (automatic CRON) | `syncCron` open to anyone: idempotent when the subscription agrees with the registry (no call to the system contract, no event, `cronActive` unchanged, never switched off while an escrow is open). During a subscription outage, each call retries and emits `CronSwitchFailed(true)` again: abuse is limited to event noise paid by the caller. The cost the network may bill the reactive contract for a subscription attempt is an unverified assumption (no Reactive pricing claimed). | packages/contracts/test/security/RelayCron.t.sol::test_N1_SyncCron_AnyCaller_IdempotentAndCheap ; packages/contracts/test/security/RelayCron.t.sol::test_N1_SyncCron_DuringOutage_RepeatsFailedAttempt | accepted — permissionless repair is intended, no state effect beyond agreement with the registry | Optional: only emit `CronSwitchFailed` on the first consecutive failure (flag), or limit `syncCron` to one call per block. |
| N-2 | low | EscrowReactiveRelay (automatic CRON) | CRON subscription failure on the first escrow: `CronSwitchFailed(true)`, `cronActive` stays `false`; before the fix, no new automatic attempt (the automatic refund did not happen). | packages/contracts/test/security/RelayCron.t.sol::test_N2_SubscribeFailure_RetriedOnNextTrackedEvent | fixed — the subscription is brought back in line with the registry after each tracked event (`_syncCron` at the end of `react`) | None (applied). |
| N-3 | low | EscrowReactiveRelay (automatic CRON) | Unsubscription failure when the last escrow closes: `CronSwitchFailed(false)`, `cronActive` stays `true`; before the fix, the CRON kept running until a manual `syncCron`. | packages/contracts/test/security/RelayCron.t.sol::test_N3_UnsubscribeFailure_RetriedOnNextTick | fixed — each tick with no open escrow retries the unsubscription | None (applied). |
| N-4 | info | ProofVerifier (M-1 fix) | External call `getEscrowTerms` placed after the checks and before the writes (non-strict CEI order). Reentrancy is impossible because the `IEscrowTermsReader` interface is `view`: the call is a STATICCALL and any reentrant write fails; a reentrant escrow gets neither two `MilestoneVerified` nor a second `proofHash`. | packages/contracts/test/security/ProofVerifierExternalCall.t.sol::test_N4_ReentrantEscrow_CannotVerifyTwice ; packages/contracts/test/security/ProofVerifierExternalCall.t.sol::test_N4_TermsCallIsStatic_WriteAttemptReverts | accepted — STATICCALL and trusted immutable escrow | Keep `view` on `IEscrowTermsReader.getEscrowTerms` (removing it would reopen reentrancy); optional: read the deadline before `_recover` or mark `_verified` before the call. |
| N-5 | info | ProofVerifier (M-1 fix) | A `getEscrowTerms` that reverts makes `submitProof` fail with no state change and no event. The signer returned by the escrow is ignored (only the signer registered at lock time counts); the returned deadline is trusted as is (0 closes, max opens the window). The bound therefore depends on the escrow fixed in the constructor; no account (owner included) can replace it or change the signer of another DAO. | packages/contracts/test/security/ProofVerifierExternalCall.t.sol::test_N5_TermsRevert_SubmitProofRevertsWithoutStateChange ; packages/contracts/test/security/ProofVerifierExternalCall.t.sol::test_N5_HostileTerms_SignerIgnored_DeadlineTrusted | accepted — immutable escrow deployed at the address predicted by the script, not substitutable (test_EscrowAddressNotSubstitutable, test_ForeignDaoCannotChangeSignerOrWindow, testFuzz_RegisterMilestoneOnlyEscrow) | None; at deployment, check `ProofVerifier.escrow() == ESCROW_ADDR` (runbook). |
| N-6 | medium | ProofVerifier (M-1 fix) | The bound reads the deadline from `escrow` on the verifier's chain. Cross-chain (roadmap: verifier on the origin chain, escrow on the destination chain), there is no code at that address: every valid proof reverts and the verifier becomes unusable. No effect on the same-chain deployment. | packages/contracts/test/security/ProofVerifierExternalCall.t.sol::test_N6_RemoteEscrow_ProofAlwaysReverts | open — fix proposed, to apply with the cross-chain version | For cross-chain, store the deadline in the verifier: the remote milestone registration (`registerRemoteMilestone`, spec §9) carries `deadline`, and the reactive relay relays `DeadlineExtended` to the verifier; `submitProof` reads the local deadline cross-chain and `getEscrowTerms` on a single chain. ABI change: maintainer's decision. |
| N-7 | info | ProofVerifier (M-1 fix) / DAOEscrow | As long as the escrow is not refunded, the DAO (and only the DAO) can extend a deadline that has already passed, which reopens the proof window and postpones the refund. Matches the design (deadline set and managed by the DAO). Third version: the postponement is bounded (one extension per `EXTEND_COOLDOWN`, 10 minutes, at most `MAX_EXTENSIONS`, 5, per escrow, never beyond `MAX_LOCK_DURATION`, 365 days, from the time of the extension). | packages/contracts/test/security/SecurityFixes.t.sol::test_N7_DaoExtendsAfterExpiry_ReopensProofWindow | accepted — the DAO's choice, no other account reopens the window | None; document it in the spec and the cockpit (extending after the deadline is a DAO action). |

### Invariants and fuzzing after the M-1 fix

- `invariant_fundsConservation`: token balance of `DAOEscrow` = Σ LOCKED and VERIFIED amounts; for each closed
  escrow, released amount + refunded amount = locked amount (ghost accounting per escrow).
- `invariant_singleOutcomePerEscrow`: never both `FundsReleased`/`FallbackClaimed` and `FundsRefunded` for the same
  escrow; RELEASED and REFUNDED terminal.
- `invariant_proofBoundByCurrentDeadline`: no proof accepted outside the window, none rejected inside it.
- Inline setting: 64 runs × 60 calls (3,840 calls per invariant), actions `extendDeadline` (including after the
  deadline), `submitProof`, `submitProofAroundDeadline`, `refund`, `refundExpiredViaProxy`.
- Fuzzing at 1000 runs: `testFuzz_M1_ProofBoundByCurrentDeadline`, `testFuzz_RegisterMilestoneOnlyEscrow`.

### Open questions (not asserted)

- `inferred`: on Reactive Network, is a subscription requested from `react()` actually taken into account (the
  automatic CRON depends on it)? The local tests simulate the system contract. Confirmed on the real loop on Lasna by
  reading `cronActive()` after the first lock (see `docs/RUNBOOK.md`, "Refund 5. Automatic CRON").
- `inferred`: actual cost billed to the reactive contract for a failed subscription attempt or an idle tick: not
  measured (offline).

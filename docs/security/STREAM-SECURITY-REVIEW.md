# StreamEscrow security review

Scope: `packages/contracts/src/StreamEscrow.sol`, `packages/contracts/src/StreamTypes.sol`,
`packages/contracts/src/interfaces/IStreamEscrow.sol` and `packages/contracts/src/reactive/StreamReactiveRelay.sol`
(pay by the second). `DAOEscrow` and its relay are covered by `SECURITY-REVIEW.md` and
`RESYNC-REVIEW.md`; they are not changed by this module.

Status of the code reviewed: after the fixes listed below (commit `c856df3`, 17 November). `StreamEscrow` is **not
deployed**: no address, no transaction, every result below comes from `forge test`.

## Threat model

| Actor | Capabilities | Trust |
| --- | --- | --- |
| Payer (homeowner) | `open`, `pause`, `resume`, `stop`, `accept`, `extend` on their own streams | trusted for their own stream, hostile to others |
| Artisan (trade) | `withdraw`, `checkIn`, `claimRetention`, `withdrawCredit` | wants to be paid as much and as early as possible |
| Any third party | `open` streams of their own, `withdrawCredit` (own credit only), `coverDebt` | hostile |
| Owner (deployer) | `setRetentionFallbackDelay` only, between 1 minute and 30 days | administrator, must not touch escrowed funds |
| Reactive Callback Proxy | `pauseForAbsence`, `settleRetention` | trusted for delivery, not for ordering or timing |
| Relay (`StreamReactiveRelay`) | requests the callbacks, `rvmId` rewritten by the network | trusted, may deliver late, twice or never |
| Token issuer | can blacklist an address, return `false`, enable fees | outside the project's control |

Target invariants: conservation of funds (per stream and globally, credits included), the artisan never receives
more than `cap − retention` before settlement, a single settlement of the retention.

## Method

1. Reading of the sources at `c856df3`: state machine (`StreamTypes.canTransition`: Active 0, Paused 1, Stopped 2,
   Completed 3, Settled 4, CapReached 5), every path that moves tokens, access modifiers, rounding.
2. Unit attack tests per finding: `StreamSecurityFixes.t.sol` (S-1 to S-3) and `StreamWeakFixes.t.sol`
   (S-4 to S-6), with the mocks `mocks/BlacklistToken.sol` and `mocks/ReentrantStreamToken.sol`. A test proves the
   fixed behavior and fails on the code before the fix.
3. Invariants with a multi-actor handler (`security/StreamHandler.sol`, `security/StreamInvariants.t.sol`): each term
   (paid, refunded, credited, held) is measured on token balances and logged credits, then compared with the
   contract's own records, so the invariants are not tautological. Inline setting: `invariant.runs = 64`,
   `invariant.depth = 60`.
4. Fuzzing: `StreamEscrowFuzz.t.sol`, `testFuzz_C4_ConservationAnyPath`, `testFuzz_C2_ExtendMinimum`.
5. Relay: `StreamReactiveRelay.t.sol` and the P4 simulation `StreamP4Sim.t.sol`.

Result at `c856df3`: `forge test`, 34 suites, 327 tests passed, 0 failed.

## Static analysis

Slither (or another analyzer): not run — tool not available. Nothing was installed; no static analysis result is
reported here. To run if you wish (`slither .` at the root, with the existing Foundry configuration).

## Findings

| ID | Severity | Contract | Title | Proof test | Status | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| S-1 | medium | StreamEscrow | Time alone reaching the cap moved the stream to Completed: the warranty started and the retention could be settled to the artisan without the payer ever accepting the work | `test_C1_LateCheckIns_CapReached_ThenStop_RetentionBackToPayer` | fixed — packages/contracts/test/StreamSecurityFixes.t.sol::test_C1_LateCheckIns_CapReached_ThenStop_RetentionBackToPayer ; packages/contracts/test/StreamSecurityFixes.t.sol::test_C1_OnlyPayerAcceptCompletes_AndStartsWarranty | Applied: new state `CapReached` (appended to the enum); nothing flows, the warranty does not start. Only `accept` (payer) leads to Completed; `stop` in CapReached returns the retention to the payer. |
| S-2 | medium | StreamEscrow | The retention was released by the relay only: if Reactive stayed silent, the artisan's retention stayed locked with no recourse | `test_C3_SilentRelay_ClaimRetention_RefusedBeforeThenPaysOnce` | fixed — packages/contracts/test/StreamSecurityFixes.t.sol::test_C3_SilentRelay_ClaimRetention_RefusedBeforeThenPaysOnce ; packages/contracts/test/StreamSecurityFixes.t.sol::test_C3_SettleThenClaim_SecondMovesNothing | Applied: `claimRetention` by the artisan after warranty end + fallback delay (same logic as `DAOEscrow.claimFallback`); settles exactly once, whoever comes first. |

## Threats covered without defect

| Threat | Behavior checked | Proof test |
| --- | --- | --- |
| Third-party call | A stranger cannot stop, accept, extend or withdraw; each role is limited to its own functions | `test_StrangerCannotStopAcceptExtendWithdraw` |
| Third-party call | The artisan cannot pause, stop or accept; the payer cannot withdraw or check in | `test_ArtisanCannotStopOrAccept_PayerCannotWithdrawOrCheckIn` |
| Callback spoofing | `pauseForAbsence` / `settleRetention` refuse a direct caller and a wrong `rvmId` | `test_DirectCallerOnRelayFunctions_Reverts` |
| Callback spoofing | Relay callbacks accepted only from the proxy with the relay's `rvmId` | `test_C6_Callbacks_OnlyProxyWithRelayRvmId` |
| Reentrancy | Reentry during a transfer (withdraw, stop, relay callback, withdrawCredit) refused | `test_Reentrancy_WithdrawDuringTransfer_Blocked` |
| Reentrancy | Reentrant token on `withdrawCredit`: no double payment | `test_C6_ReentrantWithdrawCredit_Refused_NoDoublePayment` |
| Double settlement | Relay settles, then the artisan's claim moves nothing (and the reverse) | `test_C3_SettleThenClaim_SecondMovesNothing` |
| Double settlement | Duplicate logs ignored by the relay; one settle request per stream | `test_C5_DuplicateLogs_Ignored` |
| Conservation of funds | paid + refunded + credited + held = locked, per stream and against the real balance | `invariant_perStreamConservation` |
| Conservation of funds | Contract balance = sum held + sum of credits | `invariant_globalBalance` |
| Conservation of funds | Any sequence of actions | `testFuzz_C4_ConservationAnyPath` |
| Overpayment | The artisan never receives more than `cap − retention` before settlement; `owedNow` never decreases | `invariant_neverOverpaysBeforeSettlement` |
| Absence | Seconds past the check-in due time are never paid | `testFuzz_AbsenceNeverPaysPastDue` |
| Absence | The artisan's check-in cannot lift a pause decided by the payer | `test_C2_CheckInDuringPayerPause_Reverts` |
| Fee-on-transfer tokens | A token with fees is refused at `open` (exact balance variation) | `test_FeeOnTransferToken_Refused` |
| Owner | The owner can only set the fallback delay, inside fixed bounds; it never touches funds | `test_C3_FallbackDelay_OwnerBounded` |

## Appendix — below the threshold

| ID | Severity | Contract | Title | Proof test | Status | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| S-3 | low | StreamEscrow | After the cap was reached, the payer could not extend the stream (an amendment after the cap was impossible) | `test_C2_CapReached_Extend_ResumesAndPays` | fixed — packages/contracts/test/StreamSecurityFixes.t.sol::test_C2_CapReached_Extend_ResumesAndPays | Applied: `extend` allowed in CapReached; the stream goes back to Active and accrual and check-in restart now. |
| S-4 | low | StreamEscrow | Payments were pushed to the recipient: an artisan blocked by the token (blacklist, reverting or `false` transfer) blocked the payer's `stop` and `accept` | `test_C4_ArtisanBlocked_StopSucceeds_CreditThenWithdrawOnce` | fixed — packages/contracts/test/StreamWeakFixes.t.sol::test_C4_ArtisanBlocked_StopSucceeds_CreditThenWithdrawOnce ; packages/contracts/test/StreamWeakFixes.t.sol::test_C5_PayerBlocked_StopSucceeds_RetentionCreditedToPayer ; packages/contracts/test/StreamWeakFixes.t.sol::test_C5_FalseReturningToken_CountsAsFailure | Applied: push first, credit as fallback (`credits`, `PaymentCredited`); the recipient pulls with `withdrawCredit` (nonReentrant, checks-effects-interactions, reverts and keeps the credit if the transfer still fails). |
| S-5 | low | StreamEscrow | The owner could change the fallback delay after a stream was opened, delaying an artisan's retention claim | `test_C1_DelayRaisedAfterOpen_DoesNotDelayExistingStream` | fixed — packages/contracts/test/StreamWeakFixes.t.sol::test_C1_DelayRaisedAfterOpen_DoesNotDelayExistingStream ; packages/contracts/test/StreamWeakFixes.t.sol::test_C1_DelayFrozenAtOpen_ChangeOnlyAffectsLaterStreams | Applied: the delay is frozen per stream at `open` (`retentionDelayOf`); a change only applies to later streams. |
| S-6 | low | StreamEscrow | A dust `extend` (e.g. 1 wei) from CapReached restarted the stream and the check-in window for a negligible amount | `test_C2_ExtendBelowMinimum_Refused_AtMinimum_Accepted` | fixed — packages/contracts/test/StreamWeakFixes.t.sol::test_C2_ExtendBelowMinimum_Refused_AtMinimum_Accepted ; packages/contracts/test/StreamWeakFixes.t.sol::test_C2_ExtendAtMinimumFromCapReached_FlowsAgain | Applied: `addedCap` must be at least `ratePerSecond × MIN_EXTEND_SECONDS` (60 s), saturated, `ExtendTooSmall(minimum)`; a zero-rate stream still refuses 0. |
| S-7 | low | StreamReactiveRelay | Anyone can open tiny streams with a short check-in window: each costs the relay reserve up to one `pauseForAbsence` callback and slows the round-robin watch of real streams | `test_C5_AttemptCounter_CapsRetries` | accepted | Accepted: the attacker pays an `open` on Sepolia for each callback the relay pays; retries are capped (`MAX_ATTEMPTS` 3, `RETRY_BLOCKS` 100) and each tick examines at most `maxPerTick` streams. Before any deployment beyond testnet: a minimum cap per stream or an opening fee. |
| S-8 | info | StreamEscrow | `Withdrawn` is also emitted when the payment is credited instead of transferred (`PaymentCredited` follows) | `test_C4_ArtisanBlocked_StopSucceeds_CreditThenWithdrawOnce` | accepted | Accepted: the funds are owed to the artisan either way; an indexer must read `PaymentCredited` / `CreditWithdrawn` to know where they are. |
| S-9 | info | StreamEscrow | If the payer never accepts nor stops a stream in CapReached, the retention stays in the contract | `test_C1_LateCheckIns_CapReached_ThenStop_RetentionBackToPayer` | accepted | By design: acceptance is the reception of the work. Since the audit (M2, M3), the retention is documented as a deferred payment (always paid to the artisan after the warranty, never refunded to the payer), tacit acceptance bounds CapReached and `stopAfterPayerPause` bounds a payer pause. The artisan has already received `cap − retention`. |
| S-10 | info | StreamReactiveRelay | The relay does not see CapReached (no event): it may spend its absence attempts on a stream that no longer flows; the callback reverts and moves nothing | `StreamReactiveRelay.t.sol::test_S2_CapReachedOverdue_PauseRequestsRevertAndAreBounded` | accepted | Accepted: at most `MAX_ATTEMPTS` wasted callbacks per stream; no funds move. |
| S-11 | info | StreamReactiveRelay | At `StreamOpened` the relay takes the Lasna block time as the first check-in, slightly later than the Sepolia open | `test_C5_NoCheckInPastWindow_ExactlyOnePauseForAbsence` | accepted | Accepted: the offset only delays an absence pause (payer side unaffected: unpaid seconds are bounded on-chain by `StreamTypes.activeEnd`). |
| S-12 | info | StreamReactiveRelay | `processedLogs` grows with every log processed | `test_C5_DuplicateLogs_Ignored` | accepted | Accepted: storage on the reactive chain paid by the relay; required for idempotence. |
| S-13 | low | StreamReactiveRelay | A stream has no deadline. A dust stream (cap 1 unit, rate 0, no check-in window) stayed open until its payer stopped it and kept the relay's CRON subscribed: every tick was billed to the relay's lREACT reserve, indefinitely. No fund was at risk | `StreamReactiveRelay.t.sol::test_S13_DustStreamWithoutCheckIn_NeverTurnsCronOn` | fixed — packages/contracts/test/StreamReactiveRelay.t.sol::test_S13_DustStreamWithoutCheckIn_NeverTurnsCronOn ; packages/contracts/test/StreamReactiveRelay.t.sol::test_S13_NoCheckInStream_WatchedFromAcceptance_ThenSettledAndDropped | Applied: the relay watches a stream only while there is something to watch, a non-zero check-in window or a running warranty once accepted. A stream opened with a long check-in window is still watched: it costs at most `MAX_ATTEMPTS` absence requests per check-in cycle (S-7). |

## Note: deadline wait in the cockpit

The assumption "an approved (VERIFIED) step past its deadline waits for the CRON refund" is wrong for
`DAOEscrow`: a verified escrow is never refunded by the CRON; it waits for its release (or the beneficiary's
`claimFallback`). The cockpit code already follows the contract: `apps/web/src/logic/deadline-wait.js`
(`stepCronWait`) shows the CRON wait for LOCKED steps only. No code change; the assumption is corrected here.

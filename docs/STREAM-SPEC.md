# Continuous payment stream specification

`StreamEscrow` pays an artisan by the second. It is a generic module, separate from the milestone escrow (`DAOEscrow`), which it does not change. Source of the names: `packages/contracts/src/interfaces/IStreamEscrow.sol` (struct, events, errors, functions) and `packages/contracts/src/StreamTypes.sol` (states, transitions, formulas).

Statuses used: *confirmed* (implemented and tested by `forge test`), *inferred* (reading chosen where the request left room), *missing* (not built yet).

## 1. Model

A stream links a **payer** and an **artisan** through one ERC20 token (test USDC, 6 decimals), unique and immutable per deployment (`token()`).

- The payer opens the stream and transfers exactly the **cap** (the deposit is included in the cap). *confirmed*
- The **deposit** counts as earned at once; its withdrawable part (deposit minus its pro-rata retention) is paid to the artisan at `open`. *confirmed*
- Time then flows at **ratePerSecond** while the stream is Active: the **earned** amount grows up to the cap. Paused seconds do not count. *confirmed*
- **Pro-rata retention (audit fix M1).** Of everything earned, the artisan may withdraw `earned × (1 − retentionBps / 10000)` at any time; the rest of what is earned is **retained** until the end of the warranty. *confirmed*
- **The retention is a deferred payment, not a refundable guarantee (audit M3).** No function returns an earned retention to the payer: whatever the outcome (`accept`, tacit acceptance, `stop`, `stopAfterPayerPause`), it is paid to the artisan after the warranty (relay `settleRetention`, or artisan `claimRetention`). During the warranty the payer's only leverage is that the artisan waits; there is no on-chain dispute, withhold or arbitration path. A defect found during the warranty is handled off-chain. *confirmed*
- **No Who approves in a stream.** The payer pays by the second and accepts itself; there is no third-party approval to designate, so the milestone rule "the signer is never the payer" (`SignerIsPayer`, ESCROW-SPEC section 1) has no counterpart here. The artisan's recourse against a payer who never accepts is time-based: tacit acceptance after `TACIT_ACCEPTANCE_DELAY` in CapReached, `stopAfterPayerPause` after `MAX_PAYER_PAUSE`, and the earned retention held on any stop (audit v3 M7). *confirmed*
- Nothing runs per second: amounts are computed on each write (`withdraw`, `pause`, `stop`…) and on each read (`owedNow`, `earnedNow`, `state`). *confirmed*
- A **check-in window** bounds the paid time: without a check-in, time stops counting at `lastCheckInAt + checkInWindow`, even before the relay records the absence. `checkInWindow = 0` disables check-in. *inferred* (payer-side reading)

## 2. Parameters

| Parameter | Type | Rule |
|---|---|---|
| `artisan` | address | non-zero, different from the payer and from the contract |
| `deposit` | uint256 | `deposit <= cap` (`deposit == cap` opens directly in CapReached) |
| `ratePerSecond` | uint256 | token units per active second (0 allowed: deposit only) |
| `cap` | uint256 | `> 0` (`InvalidAmount`) and `>= MIN_CAP` (`CapTooSmall(cap, minCap)`); transferred by the payer at `open` |
| `retentionBps` | uint16 | `0..2000` (0 to 20 % of what is earned) |
| `warranty` | uint64 | seconds after completion (or stop) before the retention is released; `<= MAX_WARRANTY` (`WarrantyTooLong(warranty, maxWarranty)`) |
| `checkInWindow` | uint64 | seconds; 0 disables check-in; otherwise `>= MIN_CHECKIN_WINDOW` (`CheckInWindowTooShort(window, minWindow)`) |

Bounds (constants of `StreamEscrow`, read through `IStreamEscrow`): *confirmed*

| Constant | Value | Why |
|---|---|---|
| `MIN_CAP` | 10,000 base units (0.01 test USDC) | anti-spam (M7, raised by audit M4): no dust stream; below the smallest cap of the scenarios (P4: 0.10, the second landscaper ≈ 0.0345) |
| `callbackFee` | 0.0005 ETH by default (`DEFAULT_CALLBACK_FEE`), owner-set within [0, `MAX_CALLBACK_FEE` = 0.01 ETH] | audit v3 M4: `open` is payable and requires `msg.value == callbackFee` (`CallbackFeeMismatch(required, sent)`), same value and bounds as `DAOEscrow.lock`. The fee stays in the callback gas reserve and is never refunded: whoever opens a stream pays for the callbacks it may cost, so `MIN_CAP` is no longer the only anti-spam. `setCallbackFee` (owner only, `CallbackFeeOutOfRange`, event `CallbackFeeSet(oldFee, newFee)`) applies to later opens only |
| `MIN_GAS_DEPOSIT` | 0.001 ETH | audit v3 M3: smallest `depositGas` (two default callback fees) |
| `MIN_CHECKIN_WINDOW` | 60 seconds | anti-spam (M2): a 1-second window would make the relay request a pause on every tick; P4 uses 60 s (one accelerated day) |
| `MAX_WARRANTY` | 730 days (2 years) | M4: a retention cannot be locked for ever |
| `TACIT_ACCEPTANCE_DELAY` | 7 days | M1: bound on how long a payer can leave a stream in CapReached; counted from the first cap, not restarted by `extend` (audit M2) |
| `MAX_PAYER_PAUSE` | 30 days | audit M2: total payer pause time per stream; beyond it the artisan may end a payer-paused stream (`stopAfterPayerPause`) |

The values are an *inferred* choice of the post-audit fixes (no fact provided), documented here and in `CHANGES.md`.

Stored struct `Stream`: `payer`, `artisan`, `deposit`, `ratePerSecond`, `cap`, `retention`, `retentionBps`, `warranty`, `checkInWindow`, `startedAt`, `lastAccrualAt`, `accruedActive` (streamed amount, deposit excluded, up to `lastAccrualAt`), `lastCheckInAt`, `completedAt` (start of the warranty: set by `accept`, by tacit acceptance, or by a `stop` that keeps a retention), `withdrawn` (everything attributed to the artisan, deposit included), `refunded` (everything returned to the payer), `state`, `pauseReason`, `capReachedAt` (second at which time alone earned the whole cap; 0 otherwise).

## 3. Formulas

Retention rounding always favours the retention, never the withdrawal: the larger part is deferred until the end of the warranty (it is still paid to the artisan then).

```
retention     = ceil(cap * retentionBps / 10000)
activeSeconds = sum of Active intervals, each one ending at min(now, lastCheckInAt + checkInWindow) when checkInWindow > 0
earned        = min(deposit + ratePerSecond * activeSeconds, cap)
withdrawable  = floor(earned * (10000 - retentionBps) / 10000) - withdrawn
retained      = earned - floor(earned * (10000 - retentionBps) / 10000)
capReachedAt  = first second at which earned reaches cap (rounded up)
warrantyEnd   = completedAt + warranty
held          = cap - withdrawn - refunded
```

- `floor(earned * (10000 - retentionBps) / 10000)` is computed as `earned - ceil(earned * retentionBps / 10000)` (`StreamTypes.withdrawableOf`). At the cap it equals `cap - retention`: the retention of a full stream is unchanged.
- `retention` is rounded up. Example: cap 1,000,001 units at 5 % gives 50,001.
- `capReachedAt` is rounded up to the next whole second: tacit acceptance comes later, never earlier.
- `extend` recomputes `retention` on the new cap with the same `retentionBps`. `cap - retention` never shrinks when the cap grows.
- `extend` must fund at least `ratePerSecond * MIN_EXTEND_SECONDS` (60 s of flow), see section 4 (3B).
- `withdrawn` is what has been attributed to the artisan and `refunded` what has been attributed to the payer, whether the transfer was pushed or credited (section 4, 1C).

On `stop()` (M1): `refunded = cap - earned` (only the unearned part goes back to the payer), the artisan receives `floor(earned * (10000 - retentionBps) / 10000) - withdrawn`, and `retained` stays held for the warranty, counted from the stop. This also closes audit v3 M7 (the retention used to go back to the payer on stop, so stopping just before the cap was strictly better for the payer than accepting): `retained = retentionOf(earned, retentionBps)`, the same rate in bps as `accept` (which holds `retentionOf(cap, retentionBps)`), with the same guarantee (warranty from the stop, `retentionDelayOf` fallback, `settleRetention` / `claimRetention`, watched or parked by the relay like an accepted stream). Stopping one second before the cap gives the payer back one second of pay, nothing more; from CapReached, `stop` holds exactly the `accept` retention (and `resume` is refused there, so the payer cannot leave CapReached any other way than `accept`, `stop` or `extend`). Edge cases: a zero retention or nothing earned holds nothing (`StreamStopped` without `RetentionHeld`, no warranty, Stopped is final); a stop in the second of the open holds the deposit's retention. *confirmed* (`StreamStopRetention.t.sol`, `StreamStopRetentionRelay.t.sol`, `totalOwed` conservation fuzzed). On `accept()` or tacit acceptance the whole cap counts as earned: the artisan receives `cap - retention - withdrawn` and `retention` stays held. With a zero retention (`retentionBps = 0`) nothing is held: the stream goes to Settled in the same transaction (`StreamAccepted` then `RetentionSettled(streamId, artisan, 0)`), with no warranty to watch and no `settleRetention` callback moving 0 (audit L8).

## 4. States and transitions

Codes (`StreamState`): 0 Active, 1 Paused, 2 Stopped, 3 Completed, 4 Settled, 5 CapReached. Pause reasons (`PauseReason`): 0 None, 1 ByPayer, 2 ForAbsence. CapReached was appended last in B10: the existing codes did not change. *confirmed*

| From | To | Function |
|---|---|---|
| Active | Paused | `pause` (payer, ByPayer), `pauseForAbsence` (relay, ForAbsence) |
| Paused | Active | `resume` (payer, any reason), `checkIn` (artisan, ForAbsence only) |
| Active | Stopped | `stop` (payer) |
| Paused | Stopped | `stop` (payer) |
| Active | Completed | `accept` (payer) |
| Paused | Completed | `accept` (payer) |
| Active | CapReached | `_accrue` on any write, when time alone earns the whole cap |
| CapReached | Completed | `accept` (payer), or `completeByTacitAcceptance` (artisan, after `TACIT_ACCEPTANCE_DELAY`): the warranty starts |
| CapReached | Stopped | `stop` (payer): the whole cap was earned; the artisan keeps `cap - retention`, the retention stays held for the warranty |
| CapReached | Active | `extend` only (payer, amendment with the added cap transferred). `resume` requires Paused and `_transition` refuses this transition to every other caller (audit v3 control): a payer could otherwise resume a capped stream again and again and never let tacit acceptance become reachable |
| Completed | Settled | `settleRetention` (relay) or `claimRetention` (artisan fallback), after the warranty; at once, inside `accept` / tacit acceptance, when the retention is zero (L8) |
| Stopped | Settled | `settleRetention` (relay) or `claimRetention` (artisan fallback), after the warranty counted from the stop, when an earned retention is held |

Any other transition is refused (`StreamTypes.canTransition`), in particular any exit from Settled, Completed to Stopped, Paused to CapReached and CapReached to Settled. Settled is terminal; Stopped is terminal for the flow (nothing streams any more) and its only exit is the settlement of a held retention. A stream stopped with nothing retained (retention 0) has no warranty and stays Stopped.

**Cap reached is not a reception (B10 security fix).** When time alone earns the whole cap, the stream enters CapReached: nothing flows any more and the warranty does NOT start (`completedAt = 0`, `warrantyEndsAt = 0`). Only `accept()` by the payer, or the bounded tacit acceptance below, moves the stream to Completed and starts the warranty. Before that, the payer may still `stop()` (the artisan keeps `cap - retention`, the retention stays held for the warranty) or sign an amendment with `extend()`. *confirmed*

**Tacit acceptance (M1).** If the payer neither accepts nor stops a stream left in CapReached, the artisan calls `completeByTacitAcceptance(streamId)` once `capReachedAt + TACIT_ACCEPTANCE_DELAY` has passed (`tacitAcceptanceAt(streamId)`). Before, it reverts with `TacitAcceptanceNotReady(readyAt)`; outside CapReached with `InvalidStreamState`; for anyone but the artisan with `NotArtisan`. It has exactly the effects of `accept()` (Completed, warranty starts now) and emits `TacitlyAccepted` then `StreamAccepted`. The payer keeps `accept()` and `stop()` until the artisan triggers it. An `extend()` from CapReached resets `capReachedAt` but NOT the tacit-acceptance clock (audit M2): the delay stays counted from the first time the cap was reached, so `tacitAcceptanceAt = max(firstCapReachedAt + TACIT_ACCEPTANCE_DELAY, capReachedAt)` once amended; a payer can no longer push tacit acceptance back for ever with minimal amendments. *confirmed*

**CapReached never accepted (audit v3 M2).** The v3 review reported that a stream left in CapReached by a silent payer blocks the retention, since `claimRetention` requires a warranty under way. The recourse is the tacit acceptance above, kept as the chosen variant: after `TACIT_ACCEPTANCE_DELAY` (7 days) the artisan triggers `completeByTacitAcceptance`, the warranty starts, and the retention is then paid by the relay (`settleRetention`) or by the artisan (`claimRetention`). The other variant, a warranty starting by itself after the delay, was not taken: CapReached is not even written on-chain until a call materializes it, so it would need either a billed relay callback per stream or a warranty start date computed in every view and payment path, a larger change to frozen paths for the same outcome. The artisan-triggered path is one call, by the only party with an interest in it, with no new state. Both ends are covered by `StreamAuditV3.t.sol` (`test_M2_…`: relay settles, relay silent). The control audit found that `resume()` was accepted from CapReached: after a `withdraw` that writes CapReached, the payer could put the stream back to Active with its cap earned, again and again, so tacit acceptance never became reachable. `resume()` now requires Paused, and only `extend()` leaves CapReached for Active (`test_M2_ResumeFromCapReached_…`, `test_M2_CappedStream_OnlyExtendReopens`); `pause`, `checkIn` and `pauseForAbsence` already accrue first and refuse a capped stream. *confirmed*

**Amendment after the cap.** `extend()` is allowed in Active, Paused and CapReached. In CapReached it transfers the added cap, recomputes the retention, moves the stream back to Active and restarts accrual and the check-in window now (`StreamResumed` is emitted). Time spent idle at the cap is never paid. A zero-rate stream cannot be extended from CapReached (`ExtendTooSmall(type(uint256).max)`): it would never reach its new cap. *confirmed*

`state(streamId)` is derived: it reports CapReached as soon as time alone has earned the whole cap, before any write. `streamOf(streamId).state` is the stored state; the next write materializes CapReached (and records `capReachedAt` as the second the cap was actually reached). A completed (accepted) stream cannot be extended, paused or stopped.

**Pause and check-in.** `checkIn` is refused while the payer paused the stream (`PausedByPayer(streamId)`): only the payer lifts its own pause. A check-in lifts a pause for absence. `checkIn` is also refused in CapReached, Completed, Stopped and Settled. *confirmed*

**Bounded payer pause (audit M2).** The payer pauses of a stream add up (`payerPauseUsed(streamId)`; pause / resume / pause does not reset it; absence pauses do not count). Once they reach `MAX_PAYER_PAUSE` (30 days), the artisan may call `stopAfterPayerPause(streamId)` on a stream paused by its payer (`payerPauseExpiresAt(streamId)`; before: `PayerPauseNotExpired(expiresAt)`; not paused by the payer: `InvalidStreamState`). It emits `PayerPauseExpired(streamId, at)` and has exactly the effects of the payer's `stop()`: unearned part to the payer, withdrawable part to the artisan, earned retention held for the warranty (`RetentionHeld`) and then paid to the artisan. *confirmed*

`resume` and the check-in that lifts an absence restart the check-in window (`lastCheckInAt = now`). Seconds between a missed due time and the next check-in are never paid.

**Cost of an unattended window (control audit M5, documented, no code change).** A check-in is self-attested: `checkIn` proves that the artisan's key signed a transaction, not that the artisan is on site. The contract therefore pays every window that follows a check-in, whether or not work happens in it. Worst case for the payer: after each check-in, at most `ratePerSecond × checkInWindow` is paid for a window nobody worked (P4R: at 33,000 units per one-day window, one stream was paid 66,000 for a single check-in, the window that starts at `open` plus the one after the check-in, before Reactive paused it). Time stops counting at the due time on its own, even if the relay is late or out of funds: the relay's `pauseForAbsence` only records the absence, it never decides what is paid. The artisan alone can lift an absence pause with a new `checkIn` (by design: an artisan back on site must not wait for the payer), and the payer recovers the unearned part only by calling `stop()` (or `pause()` first, then `stop()`); nothing refunds it automatically after a long absence. Choosing the window is the payer's lever: the paid exposure to one unattended window is `ratePerSecond × checkInWindow`, so a short window (down to `MIN_CHECKIN_WINDOW`) bounds it, at the cost of more check-ins and more watched due times. Physical presence (geofencing, a co-signature by the payer or Who approves) is out of scope of this contract. *confirmed* (`StreamP4Sim.t.sol`, the absence incident of P4)

**Recourse on the retention.** If the relay does not settle, the artisan calls `claimRetention(streamId)` once `warrantyEnd + retentionFallbackDelay` has passed (`retentionClaimableAt(streamId)`), the same logic as `DAOEscrow.claimFallback`. It applies to a Completed stream and to a Stopped stream holding a retention. The delay defaults to 1 day and the owner (deployer) may set it between 1 minute and 30 days (`setRetentionFallbackDelay`), the bounds of DAOEscrow. Settlement happens once: whichever of `settleRetention` and `claimRetention` comes second reverts with `InvalidStreamState` and moves no funds. *confirmed*

**Retention delay frozen at open (2B).** `open` copies the current `retentionFallbackDelay` into the stream; `retentionDelayOf(streamId)` returns it. `claimRetention` and `retentionClaimableAt` use this frozen value (`warrantyEnd + retentionDelayOf(streamId)`), so `setRetentionFallbackDelay` only applies to streams opened afterwards: the owner can neither delay nor hasten the recourse of an existing stream. *confirmed*

**Minimum amendment (3B).** The constant `MIN_EXTEND_SECONDS` (60 seconds) sets the floor: `extend` refuses `addedCap < ratePerSecond * MIN_EXTEND_SECONDS` with `ExtendTooSmall(minimum)`. Sixty seconds is the minimum flowing time an amendment must fund, so a dust amendment cannot restart a CapReached stream for a few seconds. The minimum saturates at the largest `uint256` for a huge rate. A stream with a zero rate keeps the existing rule `addedCap > 0` (`InvalidAmount`). The state check comes first: extending a Completed, Stopped or Settled stream still reverts with `InvalidStreamState`. *confirmed*

**Push first, credit as fallback (1C).** Every outgoing payment (deposit at `open`, `withdraw`, `stop` to the artisan and to the payer, `accept`, tacit acceptance, `settleRetention`, `claimRetention`) is first pushed with a checked low-level `transfer` that never reverts: success means the call succeeded and returned nothing or `true`. A reverting call, a `false` return, malformed return data or a token without code is a failure: the amount is then added to `credits[recipient]` and `PaymentCredited(streamId, to, amount)` is emitted. The stream's accounting (`withdrawn`, `refunded`, state) is written before the push, exactly as on success, so `stop` and `accept` by the payer can never be blocked by the artisan or by the token (blacklist), and the relay's `settleRetention` no longer reverts because of the recipient. The recipient later calls `withdrawCredit()` (pull, reentrancy lock, checks-effects-interactions: the credit is zeroed before the transfer). It reverts with `NoCredit` when there is nothing to withdraw, and with `TokenTransferFailed` (credit kept) if the transfer still fails. Credits are counted per address, all streams together (one token per deployment); `PaymentCredited` carries the stream id for traceability. *confirmed*

Value of `owedNow(streamId)` (cumulative withdrawable amount, withdrawn part included) in each state; `earnedNow` gives the gross earned amount and `retainedNow` the retained part: *confirmed*

| State | `owedNow` |
|---|---|
| Active | `floor(earned * (10000 - retentionBps) / 10000)`, computed at the current second |
| Paused | frozen at the value reached when the pause started |
| CapReached | `cap - retention`; the artisan may withdraw it; nothing more flows |
| Completed (by `accept` or tacit acceptance) | `cap - retention`; the artisan has already received all of it, so `withdrawable = 0` |
| Stopped | frozen at the amount paid to the artisan by `stop` (`withdrawn`); the earned retention is held, the unearned part was refunded |
| Settled | `withdrawn`: everything earned has been paid (`cap` after an acceptance) |

## 5. Events

| Event | Emitted by |
|---|---|
| `StreamOpened(streamId, payer, artisan, cap, deposit, ratePerSecond, retention, warranty, checkInWindow)` | `open` |
| `CheckedIn(streamId, artisan, at)` | `checkIn` |
| `StreamPaused(streamId, reason, at)` | `pause` (reason 1), `pauseForAbsence` (reason 2) |
| `StreamResumed(streamId, at)` | `resume`, `checkIn` lifting an absence |
| `Withdrawn(streamId, artisan, amount)` | `open` (withdrawable part of the deposit), `withdraw` |
| `StreamStopped(streamId, paidToArtisan, refundedToPayer)` | `stop` |
| `RetentionHeld(streamId, amount, warrantyEndsAt)` | `stop`, just before `StreamStopped`, when an earned retention stays held |
| `StreamAccepted(streamId, paidToArtisan, warrantyEndsAt)` | `accept`, `completeByTacitAcceptance` |
| `TacitlyAccepted(streamId, acceptedAt)` | `completeByTacitAcceptance` (before `StreamAccepted`) |
| `StreamExtended(streamId, oldCap, newCap)` | `extend` (followed by `StreamResumed` when it leaves CapReached) |
| `RetentionSettled(streamId, to, amount)` | `settleRetention`, `claimRetention`; `accept` / `completeByTacitAcceptance` with amount 0 when the retention is zero (after `StreamAccepted`) |
| `RetentionClaimed(streamId, artisan, amount)` | `claimRetention` |
| `RetentionFallbackDelaySet(oldDelay, newDelay)` | `setRetentionFallbackDelay` |
| `PaymentCredited(streamId, to, amount)` | any outgoing payment the token refused (`open`, `withdraw`, `stop`, `accept`, `settleRetention`, `claimRetention`) |
| `CreditWithdrawn(to, amount)` | `withdrawCredit`, `withdrawCreditTo` |
| `GasToppedUp(from, amount, balance)` | `depositGas` (callback gas top-up; the relay then watches again the streams whose attempts ran out, audit M9, only if some are waiting and `amount >= MIN_GAS_DEPOSIT`, audit M3) |

Order inside `open` (audit F2): `StreamOpened` comes first, then the payment of the deposit share (`PaymentCredited` if the token refuses it) and `Withdrawn`, so an indexer always knows the stream before a payment event refers to it.

The exact signatures are in `IStreamEscrow.sol`. The ABI of `StreamEscrow` is not exported to `packages/contracts/abi/` yet: freezing it is a maintainer decision. *missing*

## 6. Roles and guards

| Function | Caller | Guard / error |
|---|---|---|
| `open` | payer (`msg.sender`), `msg.value == callbackFee` | `CallbackFeeMismatch`, `ZeroAddress`, `InvalidArtisan`, `RetentionTooHigh`, `InvalidAmount`, `CapTooSmall`, `ZeroRate` (rate 0 with deposit < cap: the stream could never reach its cap), `WarrantyTooLong`, `CheckInWindowTooShort`, `TokenTransferFailed` (fee-on-transfer token refused) |
| `depositGas` | any account (`msg.value >= MIN_GAS_DEPOSIT` = 0.001 ETH, audit M3) | `InvalidAmount` (0), `GasDepositTooSmall(amount, minimum)`; covers the Callback Proxy debt first when the balance allows it |
| `pause`, `resume`, `stop`, `accept`, `extend` | payer of the stream | `NotPayer`, `InvalidStreamState`, `InvalidAmount` / `ExtendTooSmall(minimum)` (extend) |
| `withdraw`, `checkIn` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `PausedByPayer` (checkIn) |
| `completeByTacitAcceptance` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `TacitAcceptanceNotReady(readyAt)` |
| `claimRetention` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `RetentionFallbackNotElapsed(claimableAt)` |
| `stopAfterPayerPause` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `PayerPauseNotExpired(expiresAt)` |
| `withdrawCredit`, `withdrawCreditTo(to)` | any address holding a credit (`to`: another recipient it chooses, e.g. when the token refuses its own address) | `NoCredit`, `ZeroAddress` (`to`), `TokenTransferFailed` (credit kept) |
| `credits(account)`, `retentionDelayOf(streamId)`, `earnedNow`, `retainedNow`, `tacitAcceptanceAt`, `payerPauseExpiresAt`, `payerPauseUsed`, `MIN_EXTEND_SECONDS`, `MIN_CAP`, `MIN_CHECKIN_WINDOW`, `MAX_WARRANTY`, `TACIT_ACCEPTANCE_DELAY`, `MAX_PAYER_PAUSE` | views | `UnknownStream` (per-stream views) |
| `setRetentionFallbackDelay` | owner (deployer) | `NotOwner`, `RetentionFallbackDelayOutOfRange` |
| `setCallbackFee` | owner (deployer) | `NotOwner`, `CallbackFeeOutOfRange` (above `MAX_CALLBACK_FEE`) |
| `pauseForAbsence` | Reactive Callback Proxy, rvmId = reactive contract | `NotAuthorized`, `CallbackNotAuthorized`, `CheckInNotOverdue(dueAt)` (0 when check-in is disabled), `InvalidStreamState` |
| `settleRetention` | Reactive Callback Proxy, rvmId = reactive contract | `NotAuthorized`, `CallbackNotAuthorized`, `WarrantyNotElapsed(endsAt)`, `InvalidStreamState` |

The relay guard is the one of `DAOEscrow.releaseFunds` and `refundExpired`: the official `AbstractCallback` of `reactive-lib-omni` (`onlyServiceProvider` then `onlyCallbackSender(rvmId)`). Every state-changing function holds a reentrancy lock (`Reentrancy`) checked before any other guard, and follows checks-effects-interactions. Token calls tolerate tokens without a return value and refuse an address without code (`TokenTransferFailed`).

`CheckInNotOverdue(dueAt)` carries `lastCheckInAt + checkInWindow`. When check-in is disabled (`checkInWindow = 0`) there is no due time at all and the error carries `0`, meaning "no due time". *inferred*

`InvalidArtisan` (artisan equal to the payer or to the contract itself) is an error added on top of the initial error list, to keep `ZeroAddress` for the zero address only and `InvalidAmount` for amounts. *inferred*, to be validated by the maintainer.

`settleRetention` is relay-only; the artisan fallback is `claimRetention` (section 4). *confirmed*

## 7. Worked example (P4)

Illustrative numbers in test USDC (6 decimals), not real data. They are checked by `test_P4Example_NumbersFromSpec` in `packages/contracts/test/StreamEscrow.t.sol`. The heating installer of the pool project is paid by the second.

Parameters: cap **3,600 USDC**, deposit **360 USDC**, rate **0.01 USDC per second** (10,000 units, 36 USDC per hour), retention **5 %** (`retentionBps = 500`, retention **180 USDC** on the full cap), warranty **30 days**, check-in window **24 h** (86,400 s).

| Moment | Event | earned | owedNow (95 %) |
|---|---|---|---|
| t0 | `open`: 3,600 locked, 342 paid at once (18 retained) | 360 | 342 |
| t0 + 10 h | 36,000 active seconds; artisan withdraws 342 | 720 | 684 |
| t0 + 10 h to t0 + 12 h | payer pause, then `resume` (window restarts) | 720 | 684 |
| resume + 5 h | 18,000 more seconds | 900 | 855 |
| resume + 30 h | no check-in: only 24 h after the resume are earned (6 h unpaid) | 1,584 | 1,504.80 |
| resume + 30 h | relay `pauseForAbsence` | 1,584 | 1,504.80 |
| resume + 32 h | artisan `checkIn`: stream resumes | 1,584 | 1,504.80 |

Outcome A, the payer stops right after the check-in: the artisan holds **1,504.80 USDC**, the payer gets back 3,600 - 1,584 = **2,016 USDC** (only the unearned part), and the earned retention **79.20 USDC** stays held for 30 days from the stop; after the warranty it is settled to the artisan, who then holds the **1,584** earned.

Outcome B, the payer accepts right after the check-in: the artisan receives everything except the retention, **3,420 USDC** in total. After 30 days the relay settles the retention: **180 USDC**, the artisan holds **3,600 USDC**.

Without pause nor absence, the stream earns its whole cap (CapReached, awaiting the payer's acceptance, or tacit acceptance 7 days later) after (3,600 - 360) / 0.01 = **324,000 seconds** (90 h) of active time. Before the pro-rata retention (M1) the cap was reached at cap - retention, after 306,000 seconds.

The P4 run simulated by `StreamP4Sim.t.sol` uses no retention (`retentionBps = 0`): its figures are unchanged by M1.

## 8. Conservation of funds

For every stream, at every moment:

```
paid to the artisan + refunded to the payer + held = locked (cap, extensions included), when no credit is pending
paid to the artisan + refunded to the payer + credits pending + held = locked, in general (1C)
token.balanceOf(escrow) = Σ held + Σ credits = totalOwed()
refunded + withdrawn + held = cap, in every state; Stopped: held = retained, refunded = cap - earned; Settled: held = 0
```

`totalOwed()` (plan v2, 1.1) keeps this sum on-chain: it grows with every token pulled (`open`, `extend`) and falls with every token pushed out (a successful push or a credit withdrawal); a credited payment stays owed. Anyone can compare it with the token balance without a subgraph.

Since the B10 weak fixes (1C), a payment refused by the token stays in the contract as a credit of its recipient until `withdrawCredit`; the invariant suite runs on a token with a blacklist (`test/mocks/BlacklistToken.sol`) whose handler blocks and unblocks the payer and the artisan and withdraws credits. Credits are measured from the `PaymentCredited` / `CreditWithdrawn` logs, independently of the contract storage, and `held` is the ledger of real balance variations minus those credits.

Globally, the token balance of the contract equals the sum of `held` over all streams. Before settlement, no stream has paid more than `cap - retention`. Settled streams hold nothing; a Stopped stream holds exactly its earned retention until it is settled. These properties are checked by the invariant suite `packages/contracts/test/security/StreamInvariants.t.sol` (random sequences of open, warp, long warp, withdraw, pause, resume, checkIn, pauseForAbsence, stop, accept, tacit acceptance, extend, settleRetention, claimRetention), by the fuzz suites `StreamEscrowFuzz.t.sol`, `StreamRetention.t.sol` and `StreamStopRetention.t.sol` (exact to the wei, `totalOwed` included) and, path by path (completed, stop in Active, stop in CapReached, extend, claimRetention, settleRetention), by `StreamSecurityFixes.t.sol`.

Since B10, `held` is measured independently in the invariant suite: the handler books the real token balance variation of the contract around every action on the stream it touched (`heldLedger`). `paid` and `refunded` come from the real balances of a payer and an artisan dedicated to each stream, and `locked` from the call arguments. None of the four terms is computed from the others nor from the contract's own fields.

## 9. Reactive relay (StreamReactiveRelay)

`packages/contracts/src/reactive/StreamReactiveRelay.sol` is a separate reactive contract (the milestone relay `EscrowReactiveRelay` is left untouched). It is built on the official `AbstractReactive` of `reactive-lib-omni` (`@reactive/` remapping).

- Subscriptions (stream chain, StreamEscrow address): `StreamOpened`, `CheckedIn`, `StreamStopped`, plus `StreamPaused`, `StreamResumed`, `StreamAccepted`, `StreamExtended`, `RetentionSettled` and `RetentionHeld` to keep its view of each stream exact. CRON subscription (one interval chosen at deployment) only while at least one stream is watched.
- Watched streams: a stream is listed only while there is something to watch, a non-zero check-in window on a running stream or, once accepted (or stopped with a held retention), its warranty. A stream opened without check-in is listed at its acceptance, so it never turns the CRON on before (security review S-13). A paused stream (payer or absence) is unlisted and re-listed by `StreamResumed` / `CheckedIn` (audit M1).
- Parked warranties (audit M1): a warranty ending more than `PARK_HORIZON` (1 day) from now is parked outside the watch list. A slow clock (`SLOW_CRON_TOPIC0` = Cron10000, about 3 h on Lasna) is subscribed only while something is parked; every tick (slow or regular) reviews up to `maxPerTick` parked entries and moves those within `PARK_HORIZON` of their end to the watch list. The regular CRON is therefore off while no stream needs attention soon, even with 730-day warranties open. When the relay's own CRON already is Cron10000, nothing is parked. Views: `parkedCount`, `parkedAt`, `slowCronActive`.
- Registry per stream: last check-in (or resume / open) time, check-in window, paused flag, warranty end, terminal flag, attempt counters and last request block.
- On each CRON tick (at most `maxPerTick` streams, round-robin): `pauseForAbsence(rvmId, streamId)` when `now > lastCheckIn + checkInWindow` and the stream is Active and not paused; `settleRetention(rvmId, streamId)` once the warranty of an accepted stream, or of a stopped stream holding a retention, is over.
- Deduplication: every log key (chain id, tx hash, log index) is processed once. A request is re-issued only after `RETRY_BLOCKS`, at most `MAX_ATTEMPTS` times per stream and per action; a check-in, a resume or an extension reset the absence counter.
- Absence budget (audit v3 M4): besides the per-absence attempts, a stream gets at most `MAX_ABSENCE_REQUESTS` (6) `pauseForAbsence` requests over its whole life, retries, check-ins, extensions and gas revivals included (`entryOf(id).absenceRequests`, never reset). Once it is used up the stream is no longer watched for absence (`AbsenceBudgetSpent(id, requests)`, unlisted, not re-listed by a check-in): a colluding payer and artisan can no longer cycle absence and check-in for billed callbacks. Nothing is lost for the payer, since the escrow stops paying at the missed check-in due time on its own; the warranty is still watched after `accept` / `stop`.
- `RetentionHeld` (emitted by `stop` before `StreamStopped`) keeps a stopped stream watched until its retention is settled. `StreamStopped` without a held retention and `RetentionSettled` close the stream: it is no longer watched.
- Cap reached (audit L1; L1…L8 and F1…F4 are the low and form findings of the B12 cross review): StreamEscrow emits no event when time alone earns the whole cap. The relay therefore mirrors the accrual from the events (`flowOf`: rate and room `cap - deposit` from `StreamOpened`, active intervals from `CheckedIn` / `StreamPaused` / `StreamResumed`, room raised by `StreamExtended`; a `StreamResumed` in the same transaction as `StreamExtended` means the old room had been earned in full). When a check-in is overdue on a stream whose cap was reached before its due time, no `pauseForAbsence` is requested (it would revert on a CapReached stream, billed) and the stream leaves the watch list (`EntryCapReached`) until `extend`, `accept` or `stop` gives it something to watch again. A stream opened with `deposit = cap` is never listed for absence.
- Clocks (audit L2): the relay runs on Reactive Lasna, the escrow on Ethereum Sepolia. Every due time (check-in due time, warranty end, parking horizon) is an origin-chain time and is compared with `originNow()`: the latest origin timestamp read in a stream event (`CheckedIn.at`, `StreamPaused.at`, `StreamResumed.at`, and the acceptance or stop time behind `StreamAccepted` / `RetentionHeld`, i.e. `warrantyEndsAt - warranty`) plus the Lasna time elapsed since that event was read (`originClock`, `originClockSeenAt`). The offset between the two clocks cancels out; the estimate lags the origin clock by the delivery delay of that event, so a request can be late, never early. Remaining skew: the drift between the two clocks over the elapsed interval, and the opening time of a stream (`StreamOpened` carries none: estimated with `originNow()` when it is read; before the first timestamped event the Lasna clock is used as is). StreamEscrow re-checks every due time and reverts an early callback.
- Unknown streams and clock bound (audit v3, high finding): every per-stream event (`CheckedIn`, `StreamPaused`, `StreamResumed`, `StreamExtended`, `StreamAccepted`, `RetentionHeld`, `StreamStopped`, `RetentionSettled`) of a stream whose `StreamOpened` the relay never read (opened before the relay was deployed, or never delivered) is ignored with `UnknownStreamIgnored(id, topic0)`: its warranty is unknown, so `StreamAccepted` / `RetentionHeld` would have read the warranty end as the event time and pushed `originClock` forward by the whole warranty, for good. Such a stream is never watched; its parties keep the escrow fallbacks (`claimRetention`, `completeByTacitAcceptance`, `stop`). `flowOf(id).known` tells whether `StreamOpened` was read (a second `StreamOpened` for the same id is ignored). Independently, a clock reading more than `MAX_ORIGIN_LEAD` (2 h) ahead of the Lasna block time is not used (`OriginClockReadingIgnored(at, localNow)`): both chains stamp blocks with wall-clock time, so a legitimate reading is behind the Lasna clock, or ahead by the drift only.
- Callbacks are accepted by StreamEscrow only from the Callback Proxy with the expected rvmId (section 6).

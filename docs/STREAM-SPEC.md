# Continuous payment stream specification

`StreamEscrow` pays an artisan by the second. It is a generic module, separate from the milestone escrow (`DAOEscrow`), which it does not change. Source of the names: `packages/contracts/src/interfaces/IStreamEscrow.sol` (struct, events, errors, functions) and `packages/contracts/src/StreamTypes.sol` (states, transitions, formulas).

Statuses used: *confirmed* (implemented and tested by `forge test`), *inferred* (reading chosen where the request left room), *missing* (not built yet).

## 1. Model

A stream links a **payer** and an **artisan** through one ERC20 token (test USDC, 6 decimals), unique and immutable per deployment (`token()`).

- The payer opens the stream and transfers exactly the **cap** (the deposit is included in the cap). *confirmed*
- The **deposit** counts as earned at once; its withdrawable part (deposit minus its pro-rata retention) is paid to the artisan at `open`. *confirmed*
- Time then flows at **ratePerSecond** while the stream is Active: the **earned** amount grows up to the cap. Paused seconds do not count. *confirmed*
- **Pro-rata retention (audit fix M1).** Of everything earned, the artisan may withdraw `earned × (1 − retentionBps / 10000)` at any time; the rest of what is earned is **retained** until the end of the warranty. *confirmed*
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
| `MIN_CAP` | 1,000 base units (0.001 test USDC) | anti-spam (M7): no dust stream; below the smallest cap of the scenarios (P4: 0.10, the second landscaper ≈ 0.0345) |
| `MIN_CHECKIN_WINDOW` | 60 seconds | anti-spam (M2): a 1-second window would make the relay request a pause on every tick; P4 uses 60 s (one accelerated day) |
| `MAX_WARRANTY` | 730 days (2 years) | M4: a retention cannot be locked for ever |
| `TACIT_ACCEPTANCE_DELAY` | 7 days | M1: bound on how long a payer can leave a stream in CapReached |

The values are an *inferred* choice of the post-audit fixes (no fact provided), documented here and in `CHANGES.md`.

Stored struct `Stream`: `payer`, `artisan`, `deposit`, `ratePerSecond`, `cap`, `retention`, `retentionBps`, `warranty`, `checkInWindow`, `startedAt`, `lastAccrualAt`, `accruedActive` (streamed amount, deposit excluded, up to `lastAccrualAt`), `lastCheckInAt`, `completedAt` (start of the warranty: set by `accept`, by tacit acceptance, or by a `stop` that keeps a retention), `withdrawn` (everything attributed to the artisan, deposit included), `refunded` (everything returned to the payer), `state`, `pauseReason`, `capReachedAt` (second at which time alone earned the whole cap; 0 otherwise).

## 3. Formulas

Retention rounding always favours the retention, never the withdrawal: the payer keeps the larger guarantee, so roundings favour the payer.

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

On `stop()` (M1): `refunded = cap - earned` (only the unearned part goes back to the payer), the artisan receives `floor(earned * (10000 - retentionBps) / 10000) - withdrawn`, and `retained` stays held for the warranty, counted from the stop. On `accept()` or tacit acceptance the whole cap counts as earned: the artisan receives `cap - retention - withdrawn` and `retention` stays held.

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
| CapReached | Active | `extend` (payer, amendment with the added cap transferred) |
| Completed | Settled | `settleRetention` (relay) or `claimRetention` (artisan fallback), after the warranty |
| Stopped | Settled | `settleRetention` (relay) or `claimRetention` (artisan fallback), after the warranty counted from the stop, when an earned retention is held |

Any other transition is refused (`StreamTypes.canTransition`), in particular any exit from Settled, Completed to Stopped, Paused to CapReached and CapReached to Settled. Settled is terminal; Stopped is terminal for the flow (nothing streams any more) and its only exit is the settlement of a held retention. A stream stopped with nothing retained (retention 0) has no warranty and stays Stopped.

**Cap reached is not a reception (B10 security fix).** When time alone earns the whole cap, the stream enters CapReached: nothing flows any more and the warranty does NOT start (`completedAt = 0`, `warrantyEndsAt = 0`). Only `accept()` by the payer, or the bounded tacit acceptance below, moves the stream to Completed and starts the warranty. Before that, the payer may still `stop()` (the artisan keeps `cap - retention`, the retention stays held for the warranty) or sign an amendment with `extend()`. *confirmed*

**Tacit acceptance (M1).** If the payer neither accepts nor stops a stream left in CapReached, the artisan calls `completeByTacitAcceptance(streamId)` once `capReachedAt + TACIT_ACCEPTANCE_DELAY` has passed (`tacitAcceptanceAt(streamId)`). Before, it reverts with `TacitAcceptanceNotReady(readyAt)`; outside CapReached with `InvalidStreamState`; for anyone but the artisan with `NotArtisan`. It has exactly the effects of `accept()` (Completed, warranty starts now) and emits `TacitlyAccepted` then `StreamAccepted`. The payer keeps `accept()` and `stop()` until the artisan triggers it; an `extend()` resets `capReachedAt`. *confirmed*

**Amendment after the cap.** `extend()` is allowed in Active, Paused and CapReached. In CapReached it transfers the added cap, recomputes the retention, moves the stream back to Active and restarts accrual and the check-in window now (`StreamResumed` is emitted). Time spent idle at the cap is never paid. *confirmed*

`state(streamId)` is derived: it reports CapReached as soon as time alone has earned the whole cap, before any write. `streamOf(streamId).state` is the stored state; the next write materializes CapReached (and records `capReachedAt` as the second the cap was actually reached). A completed (accepted) stream cannot be extended, paused or stopped.

**Pause and check-in.** `checkIn` is refused while the payer paused the stream (`PausedByPayer(streamId)`): only the payer lifts its own pause. A check-in lifts a pause for absence. `checkIn` is also refused in CapReached, Completed, Stopped and Settled. *confirmed*

`resume` and the check-in that lifts an absence restart the check-in window (`lastCheckInAt = now`). Seconds between a missed due time and the next check-in are never paid.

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
| `RetentionSettled(streamId, to, amount)` | `settleRetention`, `claimRetention` |
| `RetentionClaimed(streamId, artisan, amount)` | `claimRetention` |
| `RetentionFallbackDelaySet(oldDelay, newDelay)` | `setRetentionFallbackDelay` |
| `PaymentCredited(streamId, to, amount)` | any outgoing payment the token refused (`open`, `withdraw`, `stop`, `accept`, `settleRetention`, `claimRetention`) |
| `CreditWithdrawn(to, amount)` | `withdrawCredit` |

The exact signatures are in `IStreamEscrow.sol`. The ABI of `StreamEscrow` is not exported to `packages/contracts/abi/` yet: freezing it is a maintainer decision. *missing*

## 6. Roles and guards

| Function | Caller | Guard / error |
|---|---|---|
| `open` | payer (`msg.sender`) | `ZeroAddress`, `InvalidArtisan`, `RetentionTooHigh`, `InvalidAmount`, `CapTooSmall`, `WarrantyTooLong`, `CheckInWindowTooShort`, `TokenTransferFailed` (fee-on-transfer token refused) |
| `pause`, `resume`, `stop`, `accept`, `extend` | payer of the stream | `NotPayer`, `InvalidStreamState`, `InvalidAmount` / `ExtendTooSmall(minimum)` (extend) |
| `withdraw`, `checkIn` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `PausedByPayer` (checkIn) |
| `completeByTacitAcceptance` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `TacitAcceptanceNotReady(readyAt)` |
| `claimRetention` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `RetentionFallbackNotElapsed(claimableAt)` |
| `withdrawCredit` | any address holding a credit | `NoCredit`, `TokenTransferFailed` (credit kept) |
| `credits(account)`, `retentionDelayOf(streamId)`, `earnedNow`, `retainedNow`, `tacitAcceptanceAt`, `MIN_EXTEND_SECONDS`, `MIN_CAP`, `MIN_CHECKIN_WINDOW`, `MAX_WARRANTY`, `TACIT_ACCEPTANCE_DELAY` | views | `UnknownStream` (per-stream views) |
| `setRetentionFallbackDelay` | owner (deployer) | `NotOwner`, `RetentionFallbackDelayOutOfRange` |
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
token.balanceOf(escrow) = Σ held + Σ credits
refunded + withdrawn + held = cap, in every state; Stopped: held = retained, refunded = cap - earned; Settled: held = 0
```

Since the B10 weak fixes (1C), a payment refused by the token stays in the contract as a credit of its recipient until `withdrawCredit`; the invariant suite runs on a token with a blacklist (`test/mocks/BlacklistToken.sol`) whose handler blocks and unblocks the payer and the artisan and withdraws credits. Credits are measured from the `PaymentCredited` / `CreditWithdrawn` logs, independently of the contract storage, and `held` is the ledger of real balance variations minus those credits.

Globally, the token balance of the contract equals the sum of `held` over all streams. Before settlement, no stream has paid more than `cap - retention`. Settled streams hold nothing; a Stopped stream holds exactly its earned retention until it is settled. These properties are checked by the invariant suite `packages/contracts/test/security/StreamInvariants.t.sol` (random sequences of open, warp, long warp, withdraw, pause, resume, checkIn, pauseForAbsence, stop, accept, tacit acceptance, extend, settleRetention, claimRetention), by the fuzz suites `StreamEscrowFuzz.t.sol` and `StreamRetention.t.sol` (exact to the wei) and, path by path (completed, stop in Active, stop in CapReached, extend, claimRetention, settleRetention), by `StreamSecurityFixes.t.sol`.

Since B10, `held` is measured independently in the invariant suite: the handler books the real token balance variation of the contract around every action on the stream it touched (`heldLedger`). `paid` and `refunded` come from the real balances of a payer and an artisan dedicated to each stream, and `locked` from the call arguments. None of the four terms is computed from the others nor from the contract's own fields.

## 9. Reactive relay (StreamReactiveRelay)

`packages/contracts/src/reactive/StreamReactiveRelay.sol` is a separate reactive contract (the milestone relay `EscrowReactiveRelay` is left untouched). It is built on the official `AbstractReactive` of `reactive-lib-omni` (`@reactive/` remapping).

- Subscriptions (stream chain, StreamEscrow address): `StreamOpened`, `CheckedIn`, `StreamStopped`, plus `StreamPaused`, `StreamResumed`, `StreamAccepted`, `StreamExtended`, `RetentionSettled` and `RetentionHeld` to keep its view of each stream exact. CRON subscription (one interval chosen at deployment) only while at least one stream is watched.
- Watched streams: a stream is listed only while there is something to watch, a non-zero check-in window or, once accepted (or stopped with a held retention), its warranty. A stream opened without check-in is listed at its acceptance, so it never turns the CRON on before (security review S-13).
- Registry per stream: last check-in (or resume / open) time, check-in window, paused flag, warranty end, terminal flag, attempt counters and last request block.
- On each CRON tick (at most `maxPerTick` streams, round-robin): `pauseForAbsence(rvmId, streamId)` when `now > lastCheckIn + checkInWindow` and the stream is Active and not paused; `settleRetention(rvmId, streamId)` once the warranty of an accepted stream, or of a stopped stream holding a retention, is over.
- Deduplication: every log key (chain id, tx hash, log index) is processed once. A request is re-issued only after `RETRY_BLOCKS`, at most `MAX_ATTEMPTS` times per stream and per action; a check-in, a resume or an extension reset the absence counter.
- `RetentionHeld` (emitted by `stop` before `StreamStopped`) keeps a stopped stream watched until its retention is settled. `StreamStopped` without a held retention and `RetentionSettled` close the stream: it is no longer watched.
- Callbacks are accepted by StreamEscrow only from the Callback Proxy with the expected rvmId (section 6).

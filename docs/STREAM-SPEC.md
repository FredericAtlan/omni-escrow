# Continuous payment stream specification

`StreamEscrow` pays an artisan by the second. It is a generic module, separate from the milestone escrow (`DAOEscrow`), which it does not change. Source of the names: `packages/contracts/src/interfaces/IStreamEscrow.sol` (struct, events, errors, functions) and `packages/contracts/src/StreamTypes.sol` (states, transitions, formulas).

Statuses used: *confirmed* (implemented and tested by `forge test`), *inferred* (reading chosen where the request left room), *missing* (not built yet).

## 1. Model

A stream links a **payer** and an **artisan** through one ERC20 token (test USDC, 6 decimals), unique and immutable per deployment (`token()`).

- The payer opens the stream and transfers exactly the **cap** (the deposit is included in the cap). *confirmed*
- The **deposit** is paid to the artisan at once. *confirmed*
- Time then flows at **ratePerSecond** while the stream is Active. Paused seconds do not count. *confirmed*
- Nothing runs per second: amounts are computed on each write (`withdraw`, `pause`, `stop`…) and on each read (`owedNow`, `state`). *confirmed*
- A **retention** (warranty holdback) stays in the contract until the warranty is over. *confirmed*
- A **check-in window** bounds the paid time: without a check-in, time stops counting at `lastCheckInAt + checkInWindow`, even before the relay records the absence. `checkInWindow = 0` disables check-in. *inferred* (payer-side reading)

## 2. Parameters

| Parameter | Type | Rule |
|---|---|---|
| `artisan` | address | non-zero, different from the payer and from the contract |
| `deposit` | uint256 | `deposit <= cap - retention` |
| `ratePerSecond` | uint256 | token units per active second (0 allowed: deposit only) |
| `cap` | uint256 | `> 0`; transferred by the payer at `open` |
| `retentionBps` | uint16 | `0..2000` (0 to 20 % of the cap) |
| `warranty` | uint64 | seconds after completion before the retention is released |
| `checkInWindow` | uint64 | seconds; 0 disables check-in |

Stored struct `Stream`: `payer`, `artisan`, `deposit`, `ratePerSecond`, `cap`, `retention`, `retentionBps`, `warranty`, `checkInWindow`, `startedAt`, `lastAccrualAt`, `accruedActive` (streamed amount, deposit excluded, up to `lastAccrualAt`), `lastCheckInAt`, `completedAt`, `withdrawn` (everything paid to the artisan, deposit included), `refunded` (everything returned to the payer), `state`, `pauseReason`.

## 3. Formulas

All roundings favour the payer.

```
retention     = ceil(cap * retentionBps / 10000)
activeSeconds = sum of Active intervals, each one ending at min(now, lastCheckInAt + checkInWindow) when checkInWindow > 0
owed          = min(deposit + ratePerSecond * activeSeconds, cap - retention)
withdrawable  = owed - withdrawn
completedAt   = first second at which owed reaches cap - retention (rounded up)
warrantyEnd   = completedAt + warranty
held          = cap - withdrawn - refunded
```

- `retention` is rounded up: the payer keeps the larger guarantee. Example: cap 1,000,001 units at 5 % gives 50,001.
- `completedAt` is rounded up to the next whole second: the warranty ends later, never earlier.
- `extend` recomputes `retention` on the new cap with the same `retentionBps`. `cap - retention` never shrinks when the cap grows.

## 4. States and transitions

Codes (`StreamState`): 0 Active, 1 Paused, 2 Stopped, 3 Completed, 4 Settled. Pause reasons (`PauseReason`): 0 None, 1 ByPayer, 2 ForAbsence.

| From | To | Function |
|---|---|---|
| Active | Paused | `pause` (payer, ByPayer), `pauseForAbsence` (relay, ForAbsence) |
| Paused | Active | `resume` (payer, any reason), `checkIn` (artisan, ForAbsence only) |
| Active | Stopped | `stop` (payer) |
| Paused | Stopped | `stop` (payer) |
| Active | Completed | `accept` (payer), or time alone reaching `cap - retention` |
| Paused | Completed | `accept` (payer) |
| Completed | Settled | `settleRetention` (relay, after the warranty) |

Any other transition is refused (`StreamTypes.canTransition`), in particular any exit from Stopped or Settled and Completed to Stopped. Stopped and Settled are terminal.

`state(streamId)` is derived: it reports Completed as soon as time alone has reached `cap - retention`, before any write. `streamOf(streamId).state` is the stored state; the next write materializes Completed with the computed `completedAt`. A completed stream cannot be extended, paused or stopped.

`resume` and the check-in that lifts an absence restart the check-in window (`lastCheckInAt = now`). Seconds between a missed due time and the next check-in are never paid.

Value of `owedNow(streamId)` (cumulative amount due to the artisan, withdrawn part included) in each state: *confirmed*

| State | `owedNow` |
|---|---|
| Active | `min(deposit + ratePerSecond * activeSeconds, cap - retention)`, computed at the current second |
| Paused | frozen at the value reached when the pause started |
| Completed (by time or by `accept`) | `cap - retention`; after `accept` the artisan has already received all of it, so `withdrawable = 0` |
| Stopped | frozen at the amount paid to the artisan by `stop` (`withdrawn`); the rest was refunded |
| Settled | `cap`: the retention and any leftover have been paid |

## 5. Events

| Event | Emitted by |
|---|---|
| `StreamOpened(streamId, payer, artisan, cap, deposit, ratePerSecond, retention, warranty, checkInWindow)` | `open` |
| `CheckedIn(streamId, artisan, at)` | `checkIn` |
| `StreamPaused(streamId, reason, at)` | `pause` (reason 1), `pauseForAbsence` (reason 2) |
| `StreamResumed(streamId, at)` | `resume`, `checkIn` lifting an absence |
| `Withdrawn(streamId, artisan, amount)` | `open` (deposit), `withdraw` |
| `StreamStopped(streamId, paidToArtisan, refundedToPayer)` | `stop` |
| `StreamAccepted(streamId, paidToArtisan, warrantyEndsAt)` | `accept` |
| `StreamExtended(streamId, oldCap, newCap)` | `extend` |
| `RetentionSettled(streamId, to, amount)` | `settleRetention` |

The exact signatures are in `IStreamEscrow.sol`. The ABI of `StreamEscrow` is not exported to `packages/contracts/abi/` yet: freezing it is a maintainer decision. *missing*

## 6. Roles and guards

| Function | Caller | Guard / error |
|---|---|---|
| `open` | payer (`msg.sender`) | `ZeroAddress`, `InvalidArtisan`, `RetentionTooHigh`, `InvalidAmount`, `TokenTransferFailed` (fee-on-transfer token refused) |
| `pause`, `resume`, `stop`, `accept`, `extend` | payer of the stream | `NotPayer`, `InvalidStreamState` |
| `withdraw`, `checkIn` | artisan of the stream | `NotArtisan`, `InvalidStreamState` |
| `pauseForAbsence` | Reactive Callback Proxy, rvmId = reactive contract | `NotAuthorized`, `CallbackNotAuthorized`, `CheckInNotOverdue(dueAt)` (0 when check-in is disabled), `InvalidStreamState` |
| `settleRetention` | Reactive Callback Proxy, rvmId = reactive contract | `NotAuthorized`, `CallbackNotAuthorized`, `WarrantyNotElapsed(endsAt)`, `InvalidStreamState` |

The relay guard is the one of `DAOEscrow.releaseFunds` and `refundExpired`: the official `AbstractCallback` of `reactive-lib-omni` (`onlyServiceProvider` then `onlyCallbackSender(rvmId)`). Every state-changing function holds a reentrancy lock (`Reentrancy`) checked before any other guard, and follows checks-effects-interactions. Token calls tolerate tokens without a return value and refuse an address without code (`TokenTransferFailed`).

`CheckInNotOverdue(dueAt)` carries `lastCheckInAt + checkInWindow`. When check-in is disabled (`checkInWindow = 0`) there is no due time at all and the error carries `0`, meaning "no due time". *inferred*

`InvalidArtisan` (artisan equal to the payer or to the contract itself) is an error added on top of the initial error list, to keep `ZeroAddress` for the zero address only and `InvalidAmount` for amounts. *inferred*, to be validated by the maintainer; the alternative is to reuse `ZeroAddress` / `InvalidAmount`.

`settleRetention` is relay-only for now; a fallback claim by the artisan is *missing*.

## 7. Worked example (P4)

Illustrative numbers in test USDC (6 decimals), not real data. They are checked by `test_P4Example_NumbersFromSpec` in `packages/contracts/test/StreamEscrow.t.sol`. The heating installer of the pool project is paid by the second.

Parameters: cap **3,600 USDC**, deposit **360 USDC**, rate **0.01 USDC per second** (10,000 units, 36 USDC per hour), retention **5 %** (`retentionBps = 500`, retention **180 USDC**), warranty **30 days**, check-in window **24 h** (86,400 s).

| Moment | Event | owedNow |
|---|---|---|
| t0 | `open`: 3,600 locked, 360 paid at once | 360 |
| t0 + 10 h | 36,000 active seconds; artisan withdraws 360 | 720 |
| t0 + 10 h to t0 + 12 h | payer pause, then `resume` (window restarts) | 720 |
| resume + 5 h | 18,000 more seconds | 900 |
| resume + 30 h | no check-in: only 24 h after the resume are paid (6 h unpaid) | 1,584 |
| resume + 30 h | relay `pauseForAbsence` | 1,584 |
| resume + 32 h | artisan `checkIn`: stream resumes | 1,584 |

Outcome A, the payer stops right after the check-in: the artisan holds **1,584 USDC** in total, the payer gets back 3,600 - 1,584 = **2,016 USDC** (retention included).

Outcome B, the payer accepts right after the check-in: the artisan receives everything except the retention, **3,420 USDC** in total. After 30 days the relay settles the retention: **180 USDC**, the artisan holds **3,600 USDC**.

Without pause nor absence, the stream completes alone after (3,600 - 180 - 360) / 0.01 = **306,000 seconds** (85 h) of active time.

## 8. Conservation of funds

For every stream, at every moment:

```
paid to the artisan + refunded to the payer + held = locked (cap, extensions included)
```

Globally, the token balance of the contract equals the sum of `held` over all streams. Before settlement, no stream has paid more than `cap - retention`. Stopped and Settled streams hold nothing. These properties are checked by the invariant suite `packages/contracts/test/security/StreamInvariants.t.sol` (random sequences of open, warp, withdraw, pause, resume, checkIn, pauseForAbsence, stop, accept, extend, settleRetention) and by the fuzz suite `StreamEscrowFuzz.t.sol` (exact to the wei).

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
- `extend` must fund at least `ratePerSecond * MIN_EXTEND_SECONDS` (60 s of flow), see section 4 (3B).
- `withdrawn` is what has been attributed to the artisan and `refunded` what has been attributed to the payer, whether the transfer was pushed or credited (section 4, 1C).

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
| Active | CapReached | `_accrue` on any write, when time alone reaches `cap - retention` |
| CapReached | Completed | `accept` (payer): the warranty starts |
| CapReached | Stopped | `stop` (payer): the artisan keeps what flowed, the retention goes back to the payer |
| CapReached | Active | `extend` (payer, amendment with the added cap transferred) |
| Completed | Settled | `settleRetention` (relay) or `claimRetention` (artisan fallback), after the warranty |

Any other transition is refused (`StreamTypes.canTransition`), in particular any exit from Stopped or Settled, Completed to Stopped, Paused to CapReached and CapReached to Settled. Stopped and Settled are terminal.

**Cap reached is not a reception (B10 security fix).** When time alone reaches `cap - retention`, the stream enters CapReached: nothing flows any more and the warranty does NOT start (`completedAt = 0`, `warrantyEndsAt = 0`). Only `accept()` by the payer moves the stream to Completed and starts the warranty. Before that, the payer may still `stop()` (the artisan keeps what has flowed, the retention is refunded to the payer) or sign an amendment with `extend()`. *confirmed*

**Amendment after the cap.** `extend()` is allowed in Active, Paused and CapReached. In CapReached it transfers the added cap, recomputes the retention, moves the stream back to Active and restarts accrual and the check-in window now (`StreamResumed` is emitted). Time spent idle at the cap is never paid. *confirmed*

`state(streamId)` is derived: it reports CapReached as soon as time alone has reached `cap - retention`, before any write. `streamOf(streamId).state` is the stored state; the next write materializes CapReached. A completed (accepted) stream cannot be extended, paused or stopped.

**Pause and check-in.** `checkIn` is refused while the payer paused the stream (`PausedByPayer(streamId)`): only the payer lifts its own pause. A check-in lifts a pause for absence. `checkIn` is also refused in CapReached, Completed, Stopped and Settled. *confirmed*

`resume` and the check-in that lifts an absence restart the check-in window (`lastCheckInAt = now`). Seconds between a missed due time and the next check-in are never paid.

**Recourse on the retention.** If the relay does not settle, the artisan calls `claimRetention(streamId)` once `warrantyEnd + retentionFallbackDelay` has passed (`retentionClaimableAt(streamId)`), the same logic as `DAOEscrow.claimFallback`. The delay defaults to 1 day and the owner (deployer) may set it between 1 minute and 30 days (`setRetentionFallbackDelay`), the bounds of DAOEscrow. Settlement happens once: whichever of `settleRetention` and `claimRetention` comes second reverts with `InvalidStreamState` and moves no funds. *confirmed*

**Retention delay frozen at open (2B).** `open` copies the current `retentionFallbackDelay` into the stream; `retentionDelayOf(streamId)` returns it. `claimRetention` and `retentionClaimableAt` use this frozen value (`warrantyEnd + retentionDelayOf(streamId)`), so `setRetentionFallbackDelay` only applies to streams opened afterwards: the owner can neither delay nor hasten the recourse of an existing stream. The frozen delay is kept in a separate mapping, so the `Stream` tuple returned by `streamOf` is unchanged. *confirmed*

**Minimum amendment (3B).** The constant `MIN_EXTEND_SECONDS` (60 seconds) sets the floor: `extend` refuses `addedCap < ratePerSecond * MIN_EXTEND_SECONDS` with `ExtendTooSmall(minimum)`. Sixty seconds is the minimum flowing time an amendment must fund, so a dust amendment cannot restart a CapReached stream for a few seconds. The minimum saturates at the largest `uint256` for a huge rate. A stream with a zero rate keeps the existing rule `addedCap > 0` (`InvalidAmount`). The state check comes first: extending a Completed, Stopped or Settled stream still reverts with `InvalidStreamState`. *confirmed*

**Push first, credit as fallback (1C).** Every outgoing payment (deposit at `open`, `withdraw`, `stop` to the artisan and to the payer, `accept`, `settleRetention`, `claimRetention`) is first pushed with a checked low-level `transfer` that never reverts: success means the call succeeded and returned nothing or `true`. A reverting call, a `false` return, malformed return data or a token without code is a failure: the amount is then added to `credits[recipient]` and `PaymentCredited(streamId, to, amount)` is emitted. The stream's accounting (`withdrawn`, `refunded`, state) is written before the push, exactly as on success, so `stop` and `accept` by the payer can never be blocked by the artisan or by the token (blacklist), and the relay's `settleRetention` no longer reverts because of the recipient. The recipient later calls `withdrawCredit()` (pull, reentrancy lock, checks-effects-interactions: the credit is zeroed before the transfer). It reverts with `NoCredit` when there is nothing to withdraw, and with `TokenTransferFailed` (credit kept) if the transfer still fails. Credits are counted per address, all streams together (one token per deployment); `PaymentCredited` carries the stream id for traceability. *confirmed*

Value of `owedNow(streamId)` (cumulative amount due to the artisan, withdrawn part included) in each state: *confirmed*

| State | `owedNow` |
|---|---|
| Active | `min(deposit + ratePerSecond * activeSeconds, cap - retention)`, computed at the current second |
| Paused | frozen at the value reached when the pause started |
| CapReached | `cap - retention`; the artisan may withdraw it; nothing more flows |
| Completed (by `accept`) | `cap - retention`; the artisan has already received all of it, so `withdrawable = 0` |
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
| `open` | payer (`msg.sender`) | `ZeroAddress`, `InvalidArtisan`, `RetentionTooHigh`, `InvalidAmount`, `TokenTransferFailed` (fee-on-transfer token refused) |
| `pause`, `resume`, `stop`, `accept`, `extend` | payer of the stream | `NotPayer`, `InvalidStreamState`, `InvalidAmount` / `ExtendTooSmall(minimum)` (extend) |
| `withdraw`, `checkIn` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `PausedByPayer` (checkIn) |
| `claimRetention` | artisan of the stream | `NotArtisan`, `InvalidStreamState`, `RetentionFallbackNotElapsed(claimableAt)` |
| `withdrawCredit` | any address holding a credit | `NoCredit`, `TokenTransferFailed` (credit kept) |
| `credits(account)`, `retentionDelayOf(streamId)`, `MIN_EXTEND_SECONDS` | views | `UnknownStream` (retentionDelayOf) |
| `setRetentionFallbackDelay` | owner (deployer) | `NotOwner`, `RetentionFallbackDelayOutOfRange` |
| `pauseForAbsence` | Reactive Callback Proxy, rvmId = reactive contract | `NotAuthorized`, `CallbackNotAuthorized`, `CheckInNotOverdue(dueAt)` (0 when check-in is disabled), `InvalidStreamState` |
| `settleRetention` | Reactive Callback Proxy, rvmId = reactive contract | `NotAuthorized`, `CallbackNotAuthorized`, `WarrantyNotElapsed(endsAt)`, `InvalidStreamState` |

The relay guard is the one of `DAOEscrow.releaseFunds` and `refundExpired`: the official `AbstractCallback` of `reactive-lib-omni` (`onlyServiceProvider` then `onlyCallbackSender(rvmId)`). Every state-changing function holds a reentrancy lock (`Reentrancy`) checked before any other guard, and follows checks-effects-interactions. Token calls tolerate tokens without a return value and refuse an address without code (`TokenTransferFailed`).

`CheckInNotOverdue(dueAt)` carries `lastCheckInAt + checkInWindow`. When check-in is disabled (`checkInWindow = 0`) there is no due time at all and the error carries `0`, meaning "no due time". *inferred*

`InvalidArtisan` (artisan equal to the payer or to the contract itself) is an error added on top of the initial error list, to keep `ZeroAddress` for the zero address only and `InvalidAmount` for amounts. *inferred*, to be validated by the maintainer; the alternative is to reuse `ZeroAddress` / `InvalidAmount`.

`settleRetention` is relay-only; the artisan fallback is `claimRetention` (section 4). *confirmed*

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

Without pause nor absence, the stream reaches its cap (CapReached, awaiting the payer's acceptance) after (3,600 - 180 - 360) / 0.01 = **306,000 seconds** (85 h) of active time.

## 8. Conservation of funds

For every stream, at every moment:

```
paid to the artisan + refunded to the payer + held = locked (cap, extensions included), when no credit is pending
paid to the artisan + refunded to the payer + credits pending + held = locked, in general (1C)
token.balanceOf(escrow) = Σ held + Σ credits
```

Since the B10 weak fixes (1C), a payment refused by the token stays in the contract as a credit of its recipient until `withdrawCredit`; the invariant suite runs on a token with a blacklist (`test/mocks/BlacklistToken.sol`) whose handler blocks and unblocks the payer and the artisan and withdraws credits. Credits are measured from the `PaymentCredited` / `CreditWithdrawn` logs, independently of the contract storage, and `held` is the ledger of real balance variations minus those credits.

Globally, the token balance of the contract equals the sum of `held` over all streams. Before settlement, no stream has paid more than `cap - retention`. Stopped and Settled streams hold nothing. These properties are checked by the invariant suite `packages/contracts/test/security/StreamInvariants.t.sol` (random sequences of open, warp, withdraw, pause, resume, checkIn, pauseForAbsence, stop, accept, extend, settleRetention, claimRetention), by the fuzz suite `StreamEscrowFuzz.t.sol` (exact to the wei) and, path by path (completed, stop in Active, stop in CapReached, extend, claimRetention, settleRetention), by `StreamSecurityFixes.t.sol`.

Since B10, `held` is measured independently in the invariant suite: the handler books the real token balance variation of the contract around every action on the stream it touched (`heldLedger`). `paid` and `refunded` come from the real balances of a payer and an artisan dedicated to each stream, and `locked` from the call arguments. None of the four terms is computed from the others nor from the contract's own fields.

## 9. Reactive relay (StreamReactiveRelay)

`packages/contracts/src/reactive/StreamReactiveRelay.sol` is a separate reactive contract (the milestone relay `EscrowReactiveRelay` is left untouched). It is built on the official `AbstractReactive` of `reactive-lib-omni` (`@reactive/` remapping).

- Subscriptions (stream chain, StreamEscrow address): `StreamOpened`, `CheckedIn`, `StreamStopped`, plus `StreamPaused`, `StreamResumed`, `StreamAccepted`, `StreamExtended` and `RetentionSettled` to keep its view of each stream exact. CRON subscription (one interval chosen at deployment) only while at least one stream is watched.
- Watched streams: a stream is listed only while there is something to watch, a non-zero check-in window or, once accepted, its warranty. A stream opened without check-in is listed at its acceptance, so it never turns the CRON on before (security review S-13).
- Registry per stream: last check-in (or resume / open) time, check-in window, paused flag, warranty end, terminal flag, attempt counters and last request block.
- On each CRON tick (at most `maxPerTick` streams, round-robin): `pauseForAbsence(rvmId, streamId)` when `now > lastCheckIn + checkInWindow` and the stream is Active and not paused; `settleRetention(rvmId, streamId)` once the warranty of an accepted stream is over.
- Deduplication: every log key (chain id, tx hash, log index) is processed once. A request is re-issued only after `RETRY_BLOCKS`, at most `MAX_ATTEMPTS` times per stream and per action; a check-in, a resume or an extension reset the absence counter.
- `StreamStopped` and `RetentionSettled` close the stream: it is no longer watched.
- Callbacks are accepted by StreamEscrow only from the Callback Proxy with the expected rvmId (section 6).

# ADR 0001 — Continuous payment alongside the milestone escrow

Status: accepted (2026-11-17).

## Context

The milestone escrow (`DAOEscrow`) pays a beneficiary once per milestone, on a verified proof, and refunds the locker after the deadline. Some trades on a building site are better paid by the time spent: the artisan should be paid by the second, with a deposit, a cap, a warranty holdback and a presence check-in.

Constraints:

- `DAOEscrow.sol`, `EscrowTypes.sol` and the `EscrowState` enum are indexed by the subgraph and must not change.
- The ABI in `packages/contracts/abi/` is frozen.
- The relay callbacks must keep the authentication already used by the milestone escrow (Reactive Callback Proxy plus rvmId).

## Decision

1. A **separate contract**, `packages/contracts/src/StreamEscrow.sol`, with its own interface (`IStreamEscrow.sol`) and its own pure library (`StreamTypes.sol`: states, transitions, formulas).
2. `EscrowState`, `DAOEscrow.sol`, `EscrowTypes.sol` and the frozen ABI files stay **unchanged**. The stream has its own enum, `StreamState` (Active, Paused, Stopped, Completed, Settled), and its own `PauseReason`.
3. Relay functions (`pauseForAbsence`, `settleRetention`) inherit the official `AbstractCallback` of `reactive-lib-omni`, exactly like `DAOEscrow.releaseFunds` and `refundExpired`.
4. The token call helper follows the `_callToken` pattern of `DAOEscrow`, rewritten privately: sharing a library would have meant editing `DAOEscrow.sol`.
5. Nothing runs per second: amounts are computed lazily on each write or read; every rounding favours the payer.
6. The ABI of `StreamEscrow` is **not** added to `packages/contracts/abi/` yet: freezing it is a maintainer decision.

## Alternatives considered

- **Add a STREAMING state to `EscrowState` and stream inside `DAOEscrow`.** Rejected: it renumbers or extends an enum the subgraph indexes, changes a frozen ABI and mixes two payment models in one contract.
- **Many small milestone escrows (one per hour or per day).** Rejected: one lock and one callback per slice, gas per slice, and no exact pay for partial time.
- **A shared base contract for both escrows.** Rejected for now: it requires editing `DAOEscrow.sol`.
- **A keeper transaction every second or minute.** Rejected: costly and useless, the amount is a closed formula of time.

## Consequences

- Subgraph: a new data source is needed for `StreamEscrow` (events `StreamOpened`, `CheckedIn`, `StreamPaused`, `StreamResumed`, `Withdrawn`, `StreamStopped`, `StreamAccepted`, `StreamExtended`, `RetentionSettled`) once its ABI is frozen. Existing escrow entities and `EscrowState` codes are untouched.
- Relay: the reactive contract needs new subscriptions to `StreamOpened` and `CheckedIn`, and CRON checks that request `pauseForAbsence` once `lastCheckInAt + checkInWindow` has passed and `settleRetention` once the warranty has elapsed. Until then, time past the check-in due time is already unpaid: the relay only records the state.
- Interface: the cockpit can read `owedNow`, `state` and `warrantyEndsAt` without any transaction.
- Deployment of `StreamEscrow` is a separate, maintainer-run step with its own runbook; nothing is deployed here.
- A fallback claim of the retention by the artisan (if the relay never calls) is not built yet.

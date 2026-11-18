# Changes — post-audit fixes

Fixes chosen by the project owner after the cross-review audit. Nothing was deployed: the contracts already on testnet
(`deployments/*.json`) are unchanged; a redeployment is a separate owner decision.

| Fix | Finding | What changed | Proof (tests) |
|---|---|---|---|
| 1. StreamEscrow retention | M1 | Pro-rata retention: the artisan may withdraw `floor(earned × (10000 − retentionBps) / 10000)`; the rest of what is earned is retained (rounding favours the retention). `stop()` refunds the payer only `deposited − earned`; the earned retention stays held for the warranty counted from the stop (`RetentionHeld`), then is settled to the artisan. Tacit acceptance: `completeByTacitAcceptance` (artisan, `CapReached` for `TACIT_ACCEPTANCE_DELAY` = 7 days) completes the stream like `accept()` (`TacitlyAccepted`). Spec: `docs/STREAM-SPEC.md`. | `StreamRetention.t.sol`, `security/StreamInvariants.t.sol` (refund + withdrawn + held == deposited in every state), `StreamP4Sim.t.sol` |
| 2a. Lock anti-spam | M7 | `DAOEscrow.lock`: `minLockAmount` (owner-adjustable within `[MIN_LOCK_AMOUNT_FLOOR, MIN_LOCK_AMOUNT_CEILING]`, event `MinLockAmountSet`), errors `AmountBelowMinimum` / `MinLockAmountOutOfRange`; deadline at most `MAX_LOCK_DURATION` (365 days) away (`DeadlineTooFar`), also on `extendDeadline`. ABI: additions only. `StreamEscrow.open`: `MIN_CAP` (`CapTooSmall`). Relays ignore dust below the floor (`DUST_THRESHOLD`). | `AntiSpam.t.sol`, `security/EscrowInvariants.t.sol`, `RelayUnlist.t.sol`, `tests/b13-abi-additions.test.mjs` |
| 2b. Check-in window minimum | M2 | `StreamEscrow.open`: a non-zero `checkInWindow` must be at least `MIN_CHECKIN_WINDOW` (60 s), `CheckInWindowTooShort`; 0 still disables check-in. | `AntiSpam.t.sol`, `StreamRetention.t.sol` |
| 3. Bounded warranty | M4 | `StreamEscrow.open`: `warranty <= MAX_WARRANTY` (730 days), `WarrantyTooLong`. | `StreamRetention.t.sol` |
| 4. Relays unlist exhausted entries | M3 | `StreamReactiveRelay` and `EscrowReactiveRelay` unlist an entry whose attempts are exhausted (`EntryUnlisted`) once its last request had `RETRY_BLOCKS` to show an effect; when `listedCount()` reaches 0 the CRON is unsubscribed (`cronActive() == false`, `CronSubscriptionChanged(false)`); a relevant event (check-in, resume, extend, acceptance for streams; deadline extension, re-announcement, verification, refund attempt given back for escrows) or a new entry re-lists it (`EntryListed`) and resubscribes the CRON once. Both relays keep a list with attempts, so the fix applies to both. | `RelayUnlist.t.sol`, `security/RelayCron.t.sol`, `StreamReactiveRelay.t.sol`, `EscrowReactiveRelay.t.sol` |
| 5. Safe paid-on-merge workflow | M11 | `.github/workflows/paid-on-merge.yml`: `pull_request_target` closed + `merged == true`, checkout of the default branch only (`persist-credentials: false`), protected environment `paid-on-merge`, `permissions: {}` at workflow level and read-only job permissions, `npm ci` in `scripts/paid-on-merge` (new `package.json`), PR data only through `env`. `actions/checkout` and `actions/setup-node` pinned by commit SHA (v4.4.0) in both workflows; `scripts/paid-on-merge/package-lock.json` committed (known `elliptic` advisory of ethers v5 noted in `docs/RUNBOOK.md`). | `tests/paid-on-merge-workflow.test.mjs`, `tests/paid-on-merge.test.mjs` |

Out of scope:

- Finding H-1 (CSP): false positive, unchanged.
- Finding M9: out of scope for these fixes.

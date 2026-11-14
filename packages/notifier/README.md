# @omni-escrow/notifier

Notifications for the steps of an escrow, with two drivers:

- **Simulation (default)**: phone-format PIP toast in the cockpit (`apps/web`), with no network and no key.
- **Live**: sent from the "Omni-Escrow" Push channel with the official `@pushprotocol/restapi` 1.7.32 SDK (and
  `ethers` 5.8.0), installed at the root. Only enabled once the Push channel has been validated
  (`PUSH_LIVE_ENABLED=validated`).

The content is identical in both modes: it is built by `src/message.mjs`, imported as is by the cockpit.

## Notifications

| Event | Title | Recipients |
|---|---|---|
| `FundsReleased` | Grant Funds Released | beneficiary (`args.beneficiary`) |
| `FallbackClaimed` | Grant Funds Released (fallback) | beneficiary |
| `FundsRefunded` | Grant Funds Refunded | DAO (`args.dao`) |
| `EscrowVerified` | Milestone Verified | beneficiary and DAO (escrow entity) |
| `DeadlineExtended` | Deadline Extended (old and new deadline) | beneficiary and DAO |
| `DeadlineSoon` (internal, computed from the subgraph) | Deadline in 24h | beneficiary and DAO |

Each message contains the title, the body, the amount (decimals and symbol as parameters: 6 and `USDC` by default for
the demo, to align with the deployed token), the escrow number and the explorer link `${EXPLORER_BASE_URL}/tx/<hash>`
(null without a base). On-chain event names are validated against the frozen ABI
`packages/contracts/abi/DAOEscrow.json`.

## Modules

- `src/events.mjs` — notifiable events, recipient rule, validation against the ABI.
- `src/message.mjs` — `buildNotification(event, escrow, options)`.
- `src/format.mjs` — amount, timestamp, explorer link (injected base).
- `src/deadline.mjs` — `findDeadlinesWithin24h(escrows, nowSec)`.
- `src/mode.mjs` — `resolveMode(env, { forceSim })`: `live` only if `PUSH_LIVE_ENABLED` is `validated` and
  `PUSH_CHANNEL_PRIVATE_KEY` is set.
- `src/notifier.mjs` — `createNotifier({ mode, sender, fallbackSender })`; falls back to the toast if the live send
  fails.
- `src/senders/sim-sender.mjs`, `src/senders/push-sender.mjs` — simulated and live senders (injected Push client;
  default factory `PushAPI.initialize`).
- `src/subgraph.mjs` — subgraph entities → notifications to send.
- `scripts/notify-live.mjs` — live entry point, run by the maintainer only.

## Environment variables

`PUSH_CHANNEL_PRIVATE_KEY`, `PUSH_ENV`, `PUSH_LIVE_ENABLED`, `SUBGRAPH_URL`, `EXPLORER_BASE_URL`: declared in
`config/sponsors.json`, empty in `config/env.example`, filled in only in the `.env` kept outside the repository. Live
procedure: `docs/RUNBOOK.md`, section "Push notifications (live)".

## Tests

`node --test` (root): `tests/notifier-*.test.mjs` and `tests/cockpit-push-toast.test.mjs`, with no network (fetch
replaced by a function that throws) and no key; the live Push client is an injected fake client.

## Limits

- Channel creation and real sending are done by the maintainer, outside the test suite.
- Live deduplication: local state file `.notify-live-state.json`; shared persistence belongs to continuous operation.
- The cockpit does not yet show "deadline in 24 h" (computed on the notifier side from the subgraph).

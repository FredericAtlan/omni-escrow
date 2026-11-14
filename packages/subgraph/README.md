# @omni-escrow/subgraph

The Graph indexing of the states of a generic escrow on Ethereum Sepolia (network `sepolia`), with two drivers:

- **simulation mode**: local GraphQL endpoint typed by the same `schema.graphql`, with no network and no key;
- **real mode**: subgraph deployed by the maintainer to Subgraph Studio (see `docs/RUNBOOK.md`, section "The Graph
  indexing (Ethereum Sepolia)").

## Schema (`schema.graphql`, single source)

`enum EscrowStatus { LOCKED VERIFIED RELEASED REFUNDED }` · `enum ReleasePath { REACTIVE FALLBACK }`

`Escrow` entity: `id` (escrowId in decimal), `escrowId`, `dao`, `beneficiary`, `amount`, `signer`, `deadline`, `status`,
`proofHash`, `lockTxHash`, `proofTxHash`, `releaseTxHash`, `refundTxHash`, `lockedAt`, `verifiedAt`, `closedAt`
(timestamps = `block.timestamp` of the event), `updatedAtBlock`, and since v1:

| Field | Meaning |
|---|---|
| `verifyTxHash` | transaction that moved the escrow to VERIFIED: `EscrowVerified` (`recordVerification`); otherwise the `MilestoneVerified` one |
| `verifiedAt` | `EscrowVerified.verifiedAt` (on-chain timestamp that starts the fallback claim delay); otherwise the `MilestoneVerified` block |
| `claimableAt` | first time the beneficiary can call `claimFallback`: value of the contract's `claimableAt(escrowId)` view read at the `EscrowVerified` block (= `verifiedAt + fallbackDelay` in force). `null` if the call fails or returns 0, or if the escrow never went through `recordVerification`. It is not recomputed if the owner later changes `fallbackDelay` (`FallbackDelaySet` is not indexed). |
| `releasePath` | `REACTIVE`: released by the Reactive callback (`FundsReleased` alone); `FALLBACK`: released by the fallback claim (`FallbackClaimed`); `null` while the escrow is not released |
| `releasedAmount` | amount released (`FundsReleased` / `FallbackClaimed`) |
| `deadlineExtensionCount`, `deadlineExtensions` | number and history (immutable `DeadlineExtension` entities: `oldDeadline`, `newDeadline`, `txHash`, `logIndex`, `blockNumber`, `timestamp`) of extensions |
| `callbackSkippedCount`, `callbackSkips` | number and log (immutable `CallbackSkip` entities: `action` = bytes4 selector `releaseFunds`/`refundExpired`, `stateCode` = ABI state code, `txHash`, …) of callbacks skipped by the contract |

| Event (frozen ABI) | Source | Effect |
|---|---|---|
| `FundsLocked` | DAOEscrow | NONE → LOCKED (the only event that creates an escrow); dao, beneficiary, amount, lockTxHash, lockedAt |
| `EscrowTermsSet` | DAOEscrow | signer, deadline (status unchanged; ignored with log.info if the escrow does not exist yet) |
| `MilestoneRegistered` | ProofVerifier | signer (status unchanged; ignored with log.info if indexed before FundsLocked — `lock()` emits it before `FundsLocked`, the signer then arrives through `EscrowTermsSet`) |
| `MilestoneVerified` | ProofVerifier | LOCKED → VERIFIED; proofHash, proofTxHash, verifiedAt, verifyTxHash (if missing) |
| `EscrowVerified` | DAOEscrow | LOCKED → VERIFIED (no-op if already VERIFIED: the fields are still enriched); proofHash, verifiedAt, verifyTxHash, claimableAt |
| `FundsReleased` | DAOEscrow | LOCKED \| VERIFIED → RELEASED; releasePath REACTIVE, proofHash, releaseTxHash, releasedAmount, closedAt |
| `FallbackClaimed` | DAOEscrow | → RELEASED (no-op after the `FundsReleased` of the same transaction); releasePath FALLBACK, releaseTxHash. On a REFUNDED escrow, or one released by another transaction: nothing is changed (log.warning) |
| `FundsRefunded` | DAOEscrow | LOCKED → REFUNDED; refundTxHash, closedAt |
| `DeadlineExtended` | DAOEscrow | deadline = newDeadline, deadlineExtensionCount + 1, `DeadlineExtension` entry (status unchanged) |
| `CallbackSkipped` | DAOEscrow | callbackSkippedCount + 1, `CallbackSkip` entry (status unchanged) |

`claimFallback` emits `FundsReleased` then `FallbackClaimed` in the same transaction (`DAOEscrow.claimFallback` →
`_release`): `FundsReleased` first marks REACTIVE, then `FallbackClaimed` (same transaction hash) corrects it to
FALLBACK.

ABI state codes (single source: `STATUS_*` in `DAOEscrow.sol`): 0 none, 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED.
Transitions (`src/state.ts` for the mappings, `shared/transitions.mjs` — `transition(from, to)`, `STATUS_CODES`,
`ALLOWED` — for the tests and the mock; parity checked by a test):
NONE → LOCKED; LOCKED → VERIFIED | RELEASED | REFUNDED; VERIFIED → RELEASED; RELEASED and REFUNDED are final.
X → X is a no-op (`reason: 'noop'`, log.info). A forbidden transition leaves the escrow unchanged (`reason:
'forbidden transition X -> Y'`) and emits `log.warning`, without stopping indexing. Only `applyTransition`
(`src/state.ts`) writes `status`.

## Simulation mode (mock)

```bash
node packages/subgraph/mock/server.mjs          # or: npm run mock -w @omni-escrow/subgraph
```

- listens on `127.0.0.1` only, port `SUBGRAPH_MOCK_PORT` (8000 by default), `POST /graphql`;
- data: `mock/fixtures/local-sim.json`, which replays the LOCAL_SIM scenario with at least one escrow in each of the
  four states, plus the v1 scenarios (escrow 5 verification then reactive release, 6 fallback claim, 7 extensions,
  8 skipped callback then refund); simulated, fictitious and traceable data; `claimableAt` = `verifiedAt +
  fallbackDelay` of the fixture (86400 s = `DEFAULT_FALLBACK_DELAY`);
- supported queries (subset of The Graph): `escrow(id: ID!)`,
  `escrows(first, skip, orderBy, orderDirection, where: { id, status, status_not, status_in, dao, beneficiary, signer, releasePath })`,
  log sub-selections (`deadlineExtensions { … }`, `callbackSkips { … }`) and `__type(name: …)` introspection;
- any field missing from the schema returns `{ "errors": [{ "message": … }] }` like graph-node.

Programmatic use (tests, cockpit): `handleGraphQLRequest({ query, variables })` and `startMockServer({ port })` in
`mock/server.mjs`; `buildStore(events)` in `mock/store.mjs`.

## Real mode

Addresses and `startBlock`: only in `networks.json` (placeholder values in the repository), generated by
`node scripts/subgraph-networks.mjs` from `ESCROW_ADDR`, `ESCROW_START_BLOCK`, `PROOF_VERIFIER_ADDR` and
`PROOF_VERIFIER_START_BLOCK`. Then `graph codegen`, `graph build --network sepolia` and `graph deploy`: see
`docs/RUNBOOK.md`, section "The Graph indexing (Ethereum Sepolia)". The maintainer deploys.

Local build (also run by the project's test command, with no network):

```bash
cd packages/subgraph && ../../node_modules/.bin/graph codegen && ../../node_modules/.bin/graph build
```

`generated/` and `build/` are ignored by git.

## Known limits

- `FallbackDelaySet`, `GasAlertThresholdSet`, `GasFunded` and `GasWithdrawn` are not indexed (operations and gas
  alerts: later increment).
- The subgraph's VERIFIED status is reached as soon as `MilestoneVerified` (proof validated by the verifier), whereas
  the contract's state code only moves to 4 with `recordVerification` (`EscrowVerified`).
- A log entry (`DeadlineExtension`, `CallbackSkip`) emitted for an escrow unknown to the index is recorded by the real
  subgraph but is not visible in the mock (attached to no escrow).
- The JS reference function lives in `shared/` rather than `lib/`: `lib/` is reserved for dependencies.

# @omni-escrow/web — Omni-Escrow cockpit

Demo cockpit. It shows an interactive XYFlow graph:
DAO → ProofVerifier (Ethereum Sepolia) → reactive contract (Reactive Lasna) → DAOEscrow (Sepolia) → Beneficiary.
Each edge animates when the matching event arrives. The home screen lists the scenarios; each scenario screen has a
mode switch (**Simulate**, **Real run**, **Your wallet**, **Prove**) and button-only controls (**Play**, **Replay**,
**Switch to Simulate**, timer). **Play the demo** plays the S1 then S2 tour.

Stack: Vite 8.3.8, React 19.3.1, @xyflow/react 12.12.1 and @vitejs/plugin-react 6.3.0, at the exact versions of
`package.json`. The project's setup command installs them in `node_modules` at the root. It runs outside git and with
no other dependency.

## Local run (Simulate, no network, no key)

From `apps/web`:

```bash
../../node_modules/.bin/vite          # development server
../../node_modules/.bin/vite build    # production build in dist/ (ignored by git)
```

Open the URL printed by Vite, then click **Play the demo**. No input is needed. The cockpit plays the timed demo of
`src/logic/demo-script.js` (62 s of steps, 90 s budget) with the pre-filled data of `src/logic/demo-data.js`: lock →
"paid on merge" proof → Reactive reaction → release, then refund after an accelerated deadline. The step list shows
"simulation" instead of explorer links; a simulated Push toast appears on release and on refund. **Replay** restarts
the same run. Script and video shot list: `docs/DEMO.md`. The fixture `packages/subgraph/mock/fixtures/local-sim.json`
(dated November 2026) remains the one used by the simulated subgraph and the tests.

## Real run (read-only)

The real run reads the subgraph at the URL given by the `VITE_SUBGRAPH_URL` variable.
The variable is declared in `config/sponsors.json` and left empty in `config/env.example`. No value appears in the
code. Vite reads the `.env` file at the repository root (`envDir`) and only exposes `VITE_`-prefixed variables to the
browser. If the variable is missing, **Real run** is unavailable.

In a real run, the cockpit polls the subgraph every 3 s, follows the most recently updated escrow and validates each
script step on the real event (hash and explorer link in the step list). If a step is more than 15 s late, the
cockpit switches to Simulate on its own (or on a click on **Switch to Simulate**) and finishes the demo as a
simulation. Each hash in the log points to `https://sepolia.etherscan.io/tx/…`. For a Lasna transaction, the link is
`https://lasna.reactscan.net/tx/…`. The cockpit never signs or sends a transaction. The maintainer's runbook is in
`docs/RUNBOOK.md`, section "Cockpit Live".

## Event → edge mapping

| Event (frozen ABI) | Contract | Animated edge(s) | Escrow state |
|---|---|---|---|
| `FundsLocked` | DAOEscrow | dao → verifier | LOCKED (1) |
| `DeadlineExtended` | DAOEscrow | dao → verifier | unchanged |
| `MilestoneVerified` | ProofVerifier | verifier → reactive | VERIFIED (4) |
| `EscrowVerified` | DAOEscrow | reactive → escrow (callback) | VERIFIED (4) |
| `FundsReleased` | DAOEscrow | reactive → escrow, then escrow → beneficiary | RELEASED (2) |
| `FallbackClaimed` | DAOEscrow | escrow → beneficiary | RELEASED (2) |
| `FundsRefunded` | DAOEscrow | escrow → dao | REFUNDED (3) |

A release received after a refund, or the reverse, is written to the log as "rejected". The state does not change.
The padlock of the DAOEscrow node opens on RELEASED or REFUNDED.

## Code layout

- `src/logic/`: pure logic, no JSX, imported as is by `node --test` (tests `tests/cockpit-*.test.mjs`).
  - `abi-events.js`, `abi.js`: event names and signatures read from `packages/contracts/abi/*.json`.
  - `escrow-states.js`: ABI state codes, taken from `packages/subgraph/shared/transitions.mjs`.
  - `graph-model.js`: nodes, edges and event → edges and state tables.
  - `cockpit-reducer.js`, `animation.js`: cockpit state, animation queue and reference stability.
  - `explorers.js`: explorer links.
  - `queries.js`: GraphQL query whose fields come from `schema.graphql`.
  - `sources/`: Simulate and real-run sources, which produce the same event type.
  - `demo-script.js`, `demo-data.js`: timed script (source of durations, animations included) and pre-filled data.
  - `tour.js`: "Play the demo" tour = S1 then S2 played as two chapters on the scenario screen (`demo-script.js`
    schedule, timer, automatic switch to Simulate after 15 s with no step in a real run, tour only).
  - `relative-time.js`: relative dates ("2 min ago") from an injected clock.
- `src/components/`: React and XYFlow rendering. `nodeTypes` and `edgeTypes` are declared at module level.

## 60 frames per second

A `requestAnimationFrame` loop only runs during an animation and dispatches `tick` actions.
A `tick` that changes no active edge returns the same state, so React does not re-render.
The pulse travelling along an edge is a CSS animation on `stroke-dashoffset` and `opacity`.
The padlock opens through a `transform` animation. These properties are composited by the browser.
This frame rate follows from the architecture: it is not measured by a rendering benchmark.

## Notes and assumptions

- The logic lives in `src/logic/` rather than `src/lib/`: `lib/` folders are reserved for dependencies.
- The `/tx/` and `/address/` paths of `lasna.reactscan.net` are an assumption, to be confirmed while following the
  runbook.
- The subgraph indexes Sepolia. It does not provide the hash of the reactive transaction on Lasna, so the Reactive
  node has no transaction link in a real run.

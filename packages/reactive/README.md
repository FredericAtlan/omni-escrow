# @omni-escrow/reactive

Reactive bridge Sepolia → Lasna → Sepolia (see `docs/REACTIVE-BRIDGE.md`). The Solidity code lives in the Foundry
workspace:

- Reactive contract: `packages/contracts/src/reactive/OmniEscrowReactive.sol`, extended by `EscrowReactiveRelay.sol`
  - inherits `AbstractReactive` (`lib/reactive-lib-omni`, import `@reactive/`);
  - subscribes to `ProofVerifier.MilestoneVerified` on Sepolia (11155111);
  - requests a `DAOEscrow.releaseFunds(address,uint256,bytes32)` callback through `requestCallbackV_1_0`;
  - `callbackGasLimit` ≥ 100,000 (deployment default 1,000,000);
  - lREACT payment: the library's `receive()`, `coverDebt()`, or the system contract's `depositTo(address)`.
- Lasna deployment script: `packages/contracts/script/DeployReactive.s.sol` (environment variables only).
- Local simulation: `packages/contracts/test/ReactiveBridge.t.sol` and `DeployReactive.t.sol`, with
  `test/mocks/MockSystemContract.sol` placed at `0x8888…8888`.
- Live mode: section "Live loop — Sepolia → Lasna → Sepolia" of `docs/RUNBOOK.md`, run by the maintainer.

Command: `forge test -vv && node --test` at the root.

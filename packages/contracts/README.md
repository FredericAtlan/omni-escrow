# @omni-escrow/contracts

On-chain contracts of the project. Tooling is Foundry only (`forge`, `forge-std`) and the solc version is 0.8.29, as
required by `lib/reactive-lib-omni`.

## Flow

1. **Lock.** The DAO calls `DAOEscrow.lock(beneficiary, amount, signer, deadline)`.
   - It designates the signer of its milestone and sets a strictly future deadline.
   - Possible errors are `ZeroSigner` and `DeadlineInPast`.
   - The escrow itself registers the signer in `ProofVerifier`.
   - Trust assumption: the DAO may name itself as signer; the beneficiary has no on-chain dispute and must check the
     signer (`getEscrowTerms`) before working. The fallback delay is frozen in the escrow at lock (`fallbackDelayOf`).
2. **Proof.** The beneficiary calls `ProofVerifier.submitProof(escrowId, proofHash, signature)`.
   - Only the EIP-712 signature of the designated signer is accepted.
   - On success, the `MilestoneVerified` event is emitted.
3. **Release.** The reactive contract on Lasna requests a `releaseFunds(rvmId, escrowId, proofHash)` callback.
   - The function is guarded by `onlyServiceProvider`, which requires the Callback Proxy as caller.
   - It is also guarded by `onlyCallbackSender(rvmId)`, which requires the authorized reactive contract.
   - The escrow status must be Locked.
4. **Refund.** The DAO that locked calls `refund(escrowId)`, and only that DAO can do it.
   - The call is only possible after the deadline, and only if no proof was verified.
   - Release and refund are mutually exclusive.
5. **Blocked recipient.** A payout the token refuses (blacklist) is credited, never blocking; the recipient calls
   `withdrawCredit()` or `withdrawCreditTo(to)`.

## Reactive interface (official library, unmodified)

`DAOEscrow` inherits `AbstractCallback`, imported from `@reactive/src/base/AbstractCallback.sol`.

| Element | Origin | Role |
|---|---|---|
| `pay(uint256)` | library | Reserved to the Callback Proxy. Pays it the cost of each callback. |
| `receive()` | library | Receives gas ETH. |
| `coverDebt()` | `DAOEscrow` | Calls the library's `_coverDebt()` and pays the debt reported by the proxy's `debt(address)`. |
| `callbackProxy()`, `reactiveRvmId()` | `DAOEscrow` | Read the library's `_SERVICE_PROVIDER` and `_CALLBACK_SENDER`, with no local copy. |
| `withdrawGas(to, amount)` | `DAOEscrow` | Owner only. Only withdraws ETH, never the escrowed token; must leave `gasReserve()` (0.001 ETH per open escrow). |

Constructor: `DAOEscrow(verifier, token, callbackProxy, reactiveContract)`.

## Deployment

Follow the order described in `docs/RUNBOOK.md`:
1. Lasna address prediction;
2. Sepolia deployment;
3. gas funding;
4. reactive contract deployment;
5. address check.

Variables read by `script/Deploy.s.sol`:
- `REACTIVE_CONTRACT`, required;
- `CALLBACK_PROXY_ADDR`, defaulting to the Sepolia proxy;
- `USDC_ADDRESS`;
- `GAS_FUNDING_WEI`.

The script reads no key: the signer is provided by forge.

## Local tests (LOCAL_SIM)

`test/mocks/MockCallbackProxy.sol` simulates the network:
- `debt` and `setDebt` for the debt;
- `callPay`, `callRelease` and `deliver` for the proxy calls.

Production code contains no bypass.

Tests are organized as follows:
- `test/LocalSim.t.sol` replays the lock → proof → callback → `pay` and lock → deadline → `refund` paths;
- `test/ReactiveViews.t.sol` checks the library-backed views and the `releaseFunds` modifiers;
- `test/security/` holds the security suites (`ThreatProof.t.sol`, `ThreatLifecycle.t.sol`, `SecurityFixes.t.sol`,
  `ResyncAttacks.t.sol`, invariants), described in `docs/security/SECURITY-REVIEW.md` and
  `docs/security/RESYNC-REVIEW.md`;
- `tests/reactive-compat.test.mjs` checks the sources: library import, no redeclaration, pragma, no bypass.

## Frozen ABI

`abi/DAOEscrow.json` and `abi/ProofVerifier.json` must stay equal to the `abi` field of
`out/<Contract>.sol/<Contract>.json`. `tests/abi-freeze.test.mjs` checks this, as well as the presence of the Reactive
entries.

## Known limits

- `releaseFunds` does not re-verify the proof: trust rests on the Callback Proxy and the reactive contract address.
- `receive()` comes from the library and does not emit `GasFunded`. Only funding in the constructor emits it.
- If the deployed reactive contract address differs from the prediction, the escrow must be redeployed.
- The `callbackProxy()` and `reactiveRvmId()` views read the library through a `this.` self-call. This works whether
  the library exposes these values as public variables or as functions, at the cost of a small gas overhead, limited
  to reads.

## Commands

```bash
forge test -vv && node --test   # at the root
```

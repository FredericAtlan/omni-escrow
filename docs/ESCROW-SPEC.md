# Generic escrow module specification

The module is generic and reusable: no project or event name in its code. A demo is just one client of it.

This specification describes the target. The current contracts (`DAOEscrow`, `ProofVerifier`, the first reactive contract `OmniEscrowReactive`) are not changed by it. The target ABI lives in `packages/contracts/src/interfaces/`:

| Interface | Scope |
|---|---|
| `IEscrowCore` | reactive core (shipped) |
| `IEscrowMilestones` | multiple milestones (planned), inherits Core |
| `IEscrowDisputes` | disputes (planned), inherits Milestones |
| `IEscrowAdmin` | operations |
| `IEscrowProofVerifier` | verifier, inherits `IProofVerifier` |

Statuses used: *confirmed*, *inferred*, *missing* and *conflict*.

Version labels: "frozen v1" is the ABI frozen in `packages/contracts/abi/`; "v2" marks what the v2 testnet deployment added after the security reviews (`resyncTerms` and its limits). "Planned" marks the target surface that is not implemented yet.

## 1. Lifecycle

1. **Creation.** A DAO (EOA or multisig, without relying on `tx.origin`) approves the token then calls `lock(address,uint256,address,uint64)`, or `lockMilestones(address,uint64,address,uint256[],address[])` (planned).
   - `msg.sender` becomes the locking DAO.
   - The DAO itself designates the proof signer, the deadline and, when disputes are enabled (planned), the arbiter.
   - The escrow registers the milestone with the verifier, of which it is the only caller.
   - **Who approves is never the payer (v3, control audit of the trust model).** `lock` refuses a signer equal to `msg.sender` (`SignerIsPayer()`): a payer can no longer designate itself, never sign and take everything back at the deadline. The same rule applies to the planned `lockMilestones` and signer replacements. *confirmed* (`DistinctApprover.t.sol`).
   - **Remaining trust assumption (audit M7 of B12, narrowed).** The contract cannot tell whether a distinct address is still controlled by the DAO. If the signer never signs, the deadline passes and the funds go back to the DAO; the beneficiary has no on-chain dispute, veto or deadline extension in the implemented contract (disputes and arbiters are *planned*). The beneficiary must read the designated signer (`getEscrowTerms`, `EscrowTermsSet`) before starting the work and only accept a signer it trusts to be independent of the DAO.
2. **Beneficiary commitment.** The beneficiary is fixed at lock time and can no longer change. Its commitment is read off-chain from the `FundsLocked(uint256,address,address,uint256)` and `EscrowTermsSet(uint256,address,uint64)` events.
3. **Delivery and proof.** The `proofHash` is a 32-byte commitment to the deliverable. "Paid on merge" example: the hash of the merge commit of a PR, signed by the designated signer. A GitHub Action can play that role, with a key managed by the DAO outside the repository.
   - The signer signs the digest and the beneficiary submits the proof, through `submitProof(uint256,bytes32,bytes)` (frozen v1) or `submitMilestoneProof(uint256,address,uint256,uint256,bytes32,bytes)` (target).
   - The verifier emits the verification event.
4. **Reactive release.** The reactive contract sees the verification and requests the `releaseFunds(address,uint256,bytes32)` callback. The escrow moves to RELEASED.
5. **Fallback claim.** If the proof is verified but the callback does not arrive:
   - anyone records VERIFIED with `recordVerification(uint256)`;
   - after the fallback delay frozen at lock (`fallbackDelayOf(uint256)`, audit M5), the beneficiary alone calls `claimFallback(uint256)`.
6. **Failure and automatic refund.** Deadline passed without a proof: a CRON tick of the reactive contract requests `refundExpired(address,uint256)`. The DAO can also call `refund(uint256)` itself.
7. **Extension.** The locking DAO pushes the deadline back with `extendDeadline(uint256,uint64)`.
7a. **Re-announcement (v2).** If the reactive contract missed an event (out of funds, down, callback deposit exhausted), a party of the escrow calls `resyncTerms(uint256)`: the reactive contract registers the escrow again and resets its attempts (refund by the CRON, or immediate release if the escrow is VERIFIED).
8. **Signer replacement (planned).** The locking DAO alone calls `replaceSigner(uint256,address)` while the milestone is LOCKED.
9. **Dispute (planned).** Within the window that follows VERIFIED:
   - the DAO opens a dispute with `openDispute(uint256,uint256,bytes32)`;
   - the arbiter designated at lock time decides with `resolveDispute(uint256,uint256,bool,bytes32)`.

## 2. Escrow state machine

State codes exposed as `uint8` by `getEscrow` and `escrowState` (current implementation): the frozen v1 codes are kept and VERIFIED is appended — 0 none, 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED. (The `EscrowState` enum of `EscrowTypes.sol` remains the label model of the subgraph; its numeric values are not those of the ABI.)

```mermaid
stateDiagram-v2
    [*] --> LOCKED: lock / lockMilestones
    LOCKED --> LOCKED: extendDeadline / replaceSigner
    LOCKED --> VERIFIED: recordVerification / confirmVerification
    LOCKED --> RELEASED: releaseFunds (verified proof)
    VERIFIED --> RELEASED: releaseFunds / claimFallback / resolveDispute(true)
    LOCKED --> REFUNDED: refund / refundExpired (deadline passed)
    VERIFIED --> REFUNDED: resolveDispute(false)
    RELEASED --> [*]
    REFUNDED --> [*]
```

| From | To | Trigger | Caller |
|---|---|---|---|
| — | LOCKED | `lock`, `lockMilestones` | DAO |
| LOCKED | VERIFIED | `recordVerification`, `confirmVerification` | any account / proxy+RVM |
| LOCKED, VERIFIED | RELEASED | `releaseFunds`, `claimFallback`, favorable arbiter decision | proxy+RVM / beneficiary / arbiter |
| LOCKED | REFUNDED | `refund`, `refundExpired` | DAO / proxy+RVM |
| VERIFIED | REFUNDED | unfavorable arbiter decision | arbiter |

**Multi-milestone escrow.** Its state is derived from the state of its milestones:
- RELEASED if all milestones are RELEASED;
- REFUNDED if all are terminal and at least one is REFUNDED;
- VERIFIED if no milestone is LOCKED anymore and at least one is VERIFIED;
- LOCKED otherwise.

## 3. Milestone state machine

A milestone has the same four states. A dispute is an attribute of the milestone (open / resolved), not a state.

| From | To | Trigger |
|---|---|---|
| — | LOCKED | escrow creation |
| LOCKED | LOCKED | `replaceMilestoneSigner(uint256,uint256,address)` (locking DAO) |
| LOCKED | VERIFIED | `recordMilestoneVerification(uint256,uint256)`, or callback |
| LOCKED, VERIFIED | RELEASED | `releaseMilestone(address,uint256,uint256,bytes32)`, `claimMilestoneFallback(uint256,uint256)`, arbiter |
| LOCKED | REFUNDED | `refundExpired(address,uint256)` or `refund(uint256)` after the deadline |
| VERIFIED | REFUNDED | arbiter (`resolveDispute` with false) |

While a dispute is open, neither the release nor the claim is possible. A VERIFIED milestone is never refunded by the deadline.

## 4. Functions

Conventions:
- **Callback.** The call must come from `callbackProxy()` (otherwise `NotCallbackProxy`) and the first argument, rewritten by the proxy, must equal `reactiveRvmId()` (otherwise `UnauthorizedRvm`).
- **Idempotence.** Any callback function called on a terminal or ineligible escrow emits `CallbackSkipped(uint256,bytes4,uint8)` without reverting.
- **Unknown escrow.** Any function on an unknown escrow reverts with `UnknownEscrow`.

### 4.1 IEscrowCore (shipped)

**`lock(address,uint256,address,uint64)`** — frozen v1.
- Caller: the DAO (EOA or multisig), recorded as owner.
- Conditions: non-zero beneficiary (`ZeroBeneficiary`) different from the escrow itself (`InvalidBeneficiary`, resync review F4), amount > 0 (`ZeroAmount`), non-zero signer (`ZeroSigner`) different from the caller (`SignerIsPayer`, v3: the payer never approves its own payment; checked before the deadline), `deadline > block.timestamp` (`DeadlineInPast`). The `transferFrom` must succeed (`TransferFailed`).
- Anti-spam (B13, audit fix M7): `amount >= minLockAmount()` (`AmountBelowMinimum(uint256 amount, uint256 minimum)`; `InvalidAmount` is kept for `amount == 0`), and `deadline <= block.timestamp + MAX_LOCK_DURATION()` (365 days; `DeadlineTooFar(uint64 deadline, uint64 maxDeadline)`). Every escrow is a reaction billed to the reactive relay: these bounds stop dust escrows and deadlines that keep an entry watched for ever. Since `minLockAmount` can never go below `MIN_LOCK_AMOUNT_FLOOR`, no dust escrow exists: `EscrowReactiveRelay` therefore has no dust filter and does not subscribe to `FundsLocked` (audit L4), which saves one billed reaction per lock.
- Transition: → LOCKED. The milestone is registered with the verifier.
- Events: `FundsLocked(uint256,address,address,uint256)` and `EscrowTermsSet(uint256,address,uint64)`. Together they carry escrowId, dao, beneficiary, signer and deadline.

**`refund(uint256)`** — frozen v1, v1 behavior kept.
- Caller: the locking DAO only (`NotEscrowDAO`).
- Conditions, checked in this order: `block.timestamp > deadline` (`DeadlineNotReached`), not already refunded (`AlreadyRefunded`), LOCKED (`NotLocked`), proof not verified (`MilestoneAlreadyVerified`).
- Transition: LOCKED → REFUNDED, funds sent to the locking DAO.
- Event: `FundsRefunded(uint256,address,uint256)`.

**`releaseFunds(address,uint256,bytes32)`** — frozen v1, callback.
- Conditions: proof verified by the verifier (`ProofNotVerified`) and identical `proofHash` (`ProofHashMismatch`). If an arbiter exists: no open dispute and window closed, otherwise `CallbackSkipped` (the reactive contract reschedules).
- Transition: LOCKED|VERIFIED → RELEASED, funds sent to the beneficiary.
- Events: `FundsReleased(uint256,address,uint256,bytes32)`, or `CallbackSkipped(uint256,bytes4,uint8)` if the escrow is terminal.
- Errors: `NotCallbackProxy`, `UnauthorizedRvm`, `UnknownEscrow`.

**`pay(uint256)`** — frozen v1 (AbstractPayer).
- Caller: the authorized Callback Proxy.
- Effect: pays the gas in ETH. If the balance falls below the threshold, `GasBalanceLow(uint256,uint256)` is emitted.
- Error: insufficient balance, which creates a debt on the proxy side.

**`depositGas()`** — v3 (audit M9).
- Caller: any account, `msg.value` > 0 (`InvalidAmount`) and `>= MIN_GAS_DEPOSIT()` = 0.001 ETH (`GasDepositTooSmall(amount, minimum)`, audit M3: two default callback fees; a 1-wei top-up no longer buys a billed reaction of the relay nor re-arms its exhausted attempts).
- Effect: adds callback gas, covers the proxy debt first when the balance allows it, emits `EscrowGasToppedUp(address,uint256,uint256)` (from, amount, balance). The relay follows this event and watches again, with fresh attempts, the escrows it had unlisted after exhausting them (at most `maxPerTick` per event or CRON tick): a refill restarts the loop without a `resyncTerms` per escrow. The relay re-arms nothing, and leaves the CRON untouched, when no escrow is exhausted or when the amount read in the event is below its own `MIN_GAS_DEPOSIT()` mirror (`GasTopUpIgnored(amount, exhausted)`). A plain transfer still adds gas but emits nothing.

**`coverDebt()`** — frozen v1 (AbstractPayer).
- Caller: any account.
- Effect: pays `debt(address(this))` to the proxy. Reverts if the balance is insufficient.

**`refundExpired(address,uint256)`** — callback requested by the reactive CRON.
- Conditions: `block.timestamp > deadline`, LOCKED state, proof not verified.
- Transition: LOCKED → REFUNDED, funds sent to the locking DAO only. With multiple milestones, only LOCKED milestones are refunded: one `MilestoneRefunded(uint256,uint256,address,uint256)` per milestone, then `FundsRefunded(uint256,address,uint256)` for the total.
- Deadline not reached or terminal escrow: `CallbackSkipped(uint256,bytes4,uint8)` without reverting.
- LOCKED escrow whose proof is already validated by the verifier (audit M6): the callback records VERIFIED (same effect as `recordVerification`: `EscrowVerified` with the proofHash), then emits `CallbackSkipped` with state VERIFIED (4). The relay then requests the release instead of re-asking for a refund. The relay also gives back a refund attempt for a LOCKED skip (clock skew) at most `MAX_REFUND_SKIPS()` (3) times per escrow.
- A recipient refused by the token (blacklist, reverting or `false` transfer) does not block the payment (audit M10): the amount is credited (`EscrowPaymentCredited(uint256,address,uint256)`), the escrow still closes, and the recipient withdraws with `withdrawCredit()` or `withdrawCreditTo(address)` (another address of its choice). Same for `releaseFunds`, `claimFallback` and `refund`. A contract whose token balance is below `totalOwed()` (open amounts plus pending credits; fee-on-transfer token turned on after the lock, or any other loss) reverts with `TokenTransferFailed`: one escrow is never paid with another escrow's funds or with a pending credit (plan v2, 1.1).
- Errors: `NotCallbackProxy`, `UnauthorizedRvm`, `UnknownEscrow`.

**`recordVerification(uint256)`**
- Caller: any account.
- Conditions: LOCKED (`NotLocked`), single milestone (`NotSingleMilestone`), verified by the local verifier (`ProofNotVerified`).
- Transition: LOCKED → VERIFIED, `verifiedAt = block.timestamp`.
- Event: `EscrowVerified(uint256,bytes32,uint64)`.

**`confirmVerification(address,uint256,bytes32)`** — callback, cross-chain (planned).
- Transition: LOCKED → VERIFIED.
- Event: `EscrowVerified(uint256,bytes32,uint64)`, or `CallbackSkipped(uint256,bytes4,uint8)` if the escrow is not LOCKED.

**`claimFallback(uint256)`**
- Caller: the beneficiary only (`NotBeneficiary`).
- Conditions: VERIFIED (`NotVerified`), `block.timestamp >= verifiedAt + fallbackDelayOf(escrowId)` (delay frozen at lock, audit M5; `FallbackDelayNotElapsed`), no open dispute and no running window (`ReleaseBlockedByDispute`).
- Transition: VERIFIED → RELEASED.
- Events: `FundsReleased(uint256,address,uint256,bytes32)` then `FallbackClaimed(uint256,address,uint256,bytes32)`.

**`extendDeadline(uint256,uint64)`**
- Caller: the locking DAO only (`NotEscrowDAO`).
- Conditions: LOCKED (`NotLocked`), `newDeadline > deadline` (`DeadlineNotExtended`) and `newDeadline > block.timestamp` (`DeadlineInPast`). An extension only moves the deadline later, and never beyond `block.timestamp + MAX_LOCK_DURATION()` (`DeadlineTooFar`, B13). v3 (control audit M10): at most once per `EXTEND_COOLDOWN()` (10 minutes) per escrow (`ExtendCooldown(uint64)` gives the next possible time) and at most `MAX_EXTENSIONS()` (5) times over the life of the escrow (`ExtendLimit(uint256)`); `lastExtendAt(uint256)` and `extendCount(uint256)` are public. Each `DeadlineExtended` is a reaction billed to the reactive contract and resets its refund attempts: without these bounds one DAO could drain the relay with one minimal escrow. A refused call consumes nothing; once the cap is reached the deadline passes and the refund works as before.
- Event: `DeadlineExtended(uint256,uint64,uint64)`.

**`resyncTerms(uint256)`** (v2)
- Caller: the DAO, the beneficiary or the signer of the escrow (`NotEscrowParty`). A third party cannot make the reactive contract pay for reactions.
- Conditions: LOCKED or VERIFIED (`EscrowNotOpen`); at most once per `RESYNC_COOLDOWN()` (10 minutes) per escrow, all parties combined (`ResyncCooldown(uint64)` gives the next possible time); at most `MAX_RESYNCS()` (3) times over the life of the escrow (`ResyncLimit(uint256)`, resync review F1/F2). The cost an escrow can impose on the reactive contract is thus bounded, whatever the number of escrows opened by one account.
- Effect: no funds moved, no transition; `lastResyncAt(uint256)` and `resyncCount(uint256)` updated.
- Event: `EscrowResynced(uint256,address,uint8,uint64,bytes32)` (state, current deadline, proofHash if VERIFIED).

Views (caller: any account, no transition, no event; `UnknownEscrow` if the escrow is unknown):
- `getEscrow(uint256)` (frozen v1);
- `getEscrowTerms(uint256)` (frozen v1);
- `getEscrowTimeline(uint256)`;
- `escrowState(uint256)`;
- `isExpired(uint256)`;
- `claimableAt(uint256)`;
- `escrowCount()`;
- `RESYNC_COOLDOWN()`, `lastResyncAt(uint256)`, `MAX_RESYNCS()` and `resyncCount(uint256)` (v2);
- `verifier()`;
- `token()`;
- `callbackProxy()`;
- `reactiveRvmId()`.

`receive()` accepts ETH meant for gas.

### 4.2 IEscrowMilestones (planned)

**`lockMilestones(address,uint64,address,uint256[],address[])`**
- Caller: the DAO, which becomes the owner.
- Conditions: at least one milestone (`EmptyMilestones`), arrays of equal length (`MilestoneLengthMismatch`), deployment maximum respected (`TooManyMilestones`), non-zero amounts and signers (`ZeroAmount`, `ZeroSigner`), no signer equal to the DAO (`SignerIsPayer`). Future deadline (`DeadlineInPast`). The arbiter can be neither the DAO nor the beneficiary (`ArbiterIsParty`); zero disables disputes.
- Events: `MilestonesLocked(uint256,address,address,uint256,uint256,uint64)` and one `MilestoneSignerSet(uint256,uint256,address)` per milestone.

**`releaseMilestone(address,uint256,uint256,bytes32)`** — callback.
- Effect: partial release of one milestone, same rules as `releaseFunds`.
- Event: `MilestoneReleased(uint256,uint256,address,uint256,bytes32)`. `FundsReleased(uint256,address,uint256,bytes32)` is added when the last milestone becomes RELEASED.
- Error: `MilestoneIndexOutOfRange`.

**`recordMilestoneVerification(uint256,uint256)`**
- Caller: any account.
- Conditions: LOCKED milestone (`MilestoneNotLocked`), verified locally (`ProofNotVerified`).
- Event: `MilestoneVerificationRecorded(uint256,uint256,bytes32,uint64)`.

**`claimMilestoneFallback(uint256,uint256)`**
- Caller: the beneficiary only.
- Conditions: VERIFIED milestone (`MilestoneNotVerified`), fallback delay elapsed, no dispute.
- Event: `MilestoneReleased(uint256,uint256,address,uint256,bytes32)`.

**`replaceSigner(uint256,address)`**
- Caller: the locking DAO only (`NotEscrowDAO`). Neither the verifier owner, nor the operations owner, nor another DAO.
- Conditions: single-milestone escrow (`NotSingleMilestone`), LOCKED milestone (`MilestoneNotLocked`), new signer non-zero, different (`ZeroSigner`, `SignerUnchanged`) and not the DAO itself (`SignerIsPayer`).
- Effect: the escrow updates the verifier.
- Event: `SignerReplaced(uint256,uint256,address,address)`.

**`replaceMilestoneSigner(uint256,uint256,address)`** — same rules, for a given milestone.

Views:
- `milestoneCount(uint256)`;
- `getMilestone(uint256,uint256)` (`MilestoneIndexOutOfRange`);
- `releasedAmount(uint256)`.

### 4.3 IEscrowDisputes (planned)

**`openDispute(uint256,uint256,bytes32)`**
- Caller: the locking DAO only (`NotEscrowDAO`).
- Conditions: arbiter set (`DisputeNotEnabled`), VERIFIED milestone (`MilestoneNotVerified`), `block.timestamp < verifiedAt + disputeWindow()` (`DisputeWindowClosed`), no dispute already open (`DisputeAlreadyOpened`).
- Transition: none. The "open" attribute blocks release and claim.
- Event: `DisputeOpened(uint256,uint256,address,bytes32)`.

**`resolveDispute(uint256,uint256,bool,bytes32)`**
- Caller: the arbiter of the escrow (`NotArbiter`).
- Condition: dispute open (`DisputeNotOpen`).
- Transition: VERIFIED → RELEASED if true, VERIFIED → REFUNDED (funds to the locking DAO) if false.
- Events: `DisputeResolved(uint256,uint256,address,bool,bytes32)`, then `MilestoneReleased(uint256,uint256,address,uint256,bytes32)` or `MilestoneRefunded(uint256,uint256,address,uint256)`.

Views:
- `getDispute(uint256,uint256)`;
- `disputeWindowEnd(uint256,uint256)`;
- `arbiterOf(uint256)`.

### 4.4 IEscrowAdmin (operations)

Frozen v1 surface kept (status *confirmed*, frozen ABI `DAOEscrow.json`): `withdrawGas(address,uint256)` (owner), events `GasFunded(address,uint256)` (ETH deposited to pay for callbacks) and `GasWithdrawn(address,uint256)`. Accessors provided by the Reactive library (`AbstractCallback`): `_SERVICE_PROVIDER()` (Callback Proxy allowed to call `pay` and the callbacks) and `_CALLBACK_SENDER()` (authorized reactive contract).

Implemented settings (owner, bounded):
- `setFallbackDelay(uint64)` sets the fallback claim delay between `MIN_FALLBACK_DELAY()` (1 minute) and `MAX_FALLBACK_DELAY()` (30 days); initial value `DEFAULT_FALLBACK_DELAY()` (1 day). Event `FallbackDelaySet(uint64,uint64)`. For the demo: a few minutes. Only escrows locked afterwards are affected: `lock` freezes the current value in the escrow (`fallbackDelayOf(uint256)`, audit M5).
- Callback fee (v3, audit M4): `lock` is payable and requires `msg.value == callbackFee()` (`CallbackFeeMismatch(required, sent)`). Default `DEFAULT_CALLBACK_FEE()` = 0.0005 ETH, set by the owner with `setCallbackFee(uint256)` within [0, `MAX_CALLBACK_FEE()` = 0.01 ETH] (`CallbackFeeOutOfRange`, event `CallbackFeeSet(uint256,uint256)`), later locks only. The fee stays in the gas reserve and pays the callbacks: whoever opens an escrow pays for the callbacks it may cost, so mass-produced escrows fund the shared reserve instead of draining it. It is never refunded.
- `setMinLockAmount(uint256)` sets `minLockAmount()`, the smallest amount `lock` accepts, between the hard-coded bounds `MIN_LOCK_AMOUNT_FLOOR()` (10,000 base units, i.e. 0.01 test USDC with 6 decimals, read from `config/token.json`; raised from 0.001 by audit M4) and `MIN_LOCK_AMOUNT_CEILING()` (1,000,000 tokens); initial value = the floor, at or below every amount of the existing scenarios. Out of bounds: `MinLockAmountOutOfRange(uint256)`; non-owner: `NotOwner`. Event `MinLockAmountSet(uint256,uint256)` (old, new). Only later locks are affected. `MAX_LOCK_DURATION()` (365 days) is a constant (B13, audit fix M7).
- `setGasAlertThreshold(uint256)` and `gasAlertThreshold()`: alert threshold of the ETH gas balance, read by `gasStatus()` (balance, debt reported by the proxy, threshold).

No function of this interface touches the signer, the deadline, the beneficiary or the tokens of an escrow.

**`withdrawGas(address,uint256)`**
- Caller: `owner()` (`NotOwner`).
- Conditions: non-zero `to` (`ZeroAddress`), amount lower than or equal to the ETH balance (`InsufficientGasBalance`; implemented contract: `NativeTransferFailed`), and the balance left must cover `gasReserve() = openEscrows() * GAS_RESERVE_PER_OPEN_ESCROW()` (0.001 ETH per LOCKED or VERIFIED escrow, audit M5; `GasReserveRequired(reserve, balance)`). The reserve bounds the owner's lever; it does not guarantee every callback (the reserve is shared and also spent by callbacks). Without callbacks, `recordVerification` + `claimFallback` and `refund` still work.
- Effect: only transfers gas ETH.
- Event: `GasWithdrawn(address,uint256)`.

**`scheduleCallbackConfig(address,address)`**
- Caller: owner.
- Conditions: non-zero addresses (`ZeroAddress`).
- Effect: schedules the new proxy and the new RVM id at `block.timestamp + callbackConfigDelay()`.
- Event: `CallbackConfigScheduled(address,address,uint64)`.

**`applyCallbackConfig()`**
- Caller: owner.
- Conditions: a configuration is scheduled (`NoPendingCallbackConfig`) and its delay has elapsed (`CallbackConfigDelayNotElapsed`).
- Event: `CallbackConfigApplied(address,address)`.

**`cancelCallbackConfig()`**
- Caller: owner.
- Event: `CallbackConfigCancelled(address,address)`.

**`setGasAlertThreshold(uint256)`**
- Caller: owner.
- Event: `GasAlertThresholdSet(uint256,uint256)`.

**History.** Each transition appends an entry and emits `HistoryRecorded(uint256,uint256,uint8,uint8,address,uint256)`. Action codes: 1 lock, 2 verification, 3 release, 4 refund, 5 extension, 6 claim, 7 signer, 8 dispute opened, 9 dispute resolved, 10 callback skipped.

Views:
- `owner()`;
- `pendingCallbackConfig()`;
- `callbackConfigDelay()`;
- `fallbackDelay()`;
- `disputeWindow()`;
- `gasStatus()`;
- `historyLength(uint256)`;
- `historyEntry(uint256,uint256)` (`HistoryIndexOutOfRange`).

### 4.5 IEscrowProofVerifier

The verifier inherits `IProofVerifier.sol` (unchanged); the frozen v1 surface of `ProofVerifier` is redeclared as is in `IEscrowProofVerifier`.

Frozen v1 surface (status *confirmed*: checked against the frozen ABI `packages/contracts/abi/ProofVerifier.json`):
- `escrow()`: authorized escrow.
- `registerMilestone(uint256,address)`: caller = the escrow only; no re-registration.
- `submitProof(uint256,bytes32,bytes)`: caller = any account; EIP-712 signature of the designated signer.
- `digest(uint256,bytes32)`: EIP-712 digest to sign.
- `signerOf(uint256)`: designated signer of the escrow.
- `isVerified(uint256)`: verification state.
- `proofHashOf(uint256)` (added in v1): proofHash of the validated proof, read back by the escrow to record VERIFIED and for the fallback claim.
- Events: `MilestoneVerified(uint256,bytes32,address,address)` (escrowId, proofHash and signer indexed, submitter not indexed) — **this is the event the reactive contract listens to; it never changes** — and `MilestoneRegistered(uint256,address)`.

**`registerRemoteMilestone(address,uint256,address,uint256,uint256,address)`** — callback.
- Caller: `remoteCallbackProxy()` with `remoteRvmId()` (`VerifierUnauthorizedCaller`).
- Source: relays the lock event emitted on the funds chain. The signer therefore stays the one chosen by the locking DAO.
- Errors: `VerifierZeroSigner`, `VerifierMilestoneAlreadyRegistered`.
- Event: `RemoteMilestoneRegistered(uint256,address,uint256,uint256,address)`.

**`replaceRemoteSigner(address,uint256,address,uint256,uint256,address)`** — callback relaying `SignerReplaced`.
- Errors: `VerifierUnknownMilestone`, `VerifierMilestoneAlreadyVerified`.
- Event: `MilestoneSignerUpdated(uint256,address,uint256,uint256,address,address)`.

**`registerLocalMilestone(uint256,uint256,address)`** and **`replaceLocalSigner(uint256,uint256,address)`**
- Caller: the local escrow only (`VerifierUnauthorizedCaller`).
- Effect: key built with `block.chainid` and the local escrow.
- Events: `RemoteMilestoneRegistered(uint256,address,uint256,uint256,address)` / `MilestoneSignerUpdated(uint256,address,uint256,uint256,address,address)`.

**`submitMilestoneProof(uint256,address,uint256,uint256,bytes32,bytes)`**
- Caller: any account.
- Conditions: known milestone (`VerifierUnknownMilestone`), not verified (`VerifierMilestoneAlreadyVerified`), ECDSA signature of the designated signer over `milestoneDigest` (`VerifierInvalidSignature`).
- Event: `MilestoneProofVerified(uint256,address,uint256,uint256,bytes32,address)`, which carries the destination chain.

Views:
- `milestoneDigest(uint256,address,uint256,uint256,bytes32)`: binds `block.chainid`, the verifier address, the destination, the escrow, the milestone and the `proofHash`;
- `milestoneProof(uint256,address,uint256,uint256)`;
- `remoteCallbackProxy()`;
- `remoteRvmId()`.

## 5. Invariants

1. Only the locking DAO can designate the signer of its escrow (at lock time) or replace it (planned, LOCKED milestone). Neither the verifier owner, nor the operations owner, nor another DAO can. The signer is never the locking DAO itself (`SignerIsPayer`, v3).
2. Only the locking DAO can extend the deadline, and only to a later time.
3. Only the locking DAO can be refunded: every refund (`refund`, `refundExpired`, unfavorable decision) sends the funds to the locking DAO and to no other address.
4. A RELEASED escrow can never become REFUNDED, and a REFUNDED escrow can never become RELEASED. The same rule holds for each milestone. The first terminal transition wins.
5. Funds are only released if a proof from the designated signer is verified (or on a decision of the arbiter designated by the DAO), and always to the beneficiary fixed at lock time.
6. The total amount released plus the total amount refunded is lower than or equal to the locked amount, per escrow.
7. Callbacks only accept the registered proxy and the authorized RVM id. In production there is no shortcut: the local simulation goes through test mocks.
8. A replayed or out-of-order callback never changes a terminal state (idempotence, `CallbackSkipped`).
9. Administration functions only move gas ETH, never the escrowed tokens.
10. A re-announcement (`resyncTerms`, v2) never changes the state of an escrow nor the escrowed funds, and the reactive contract never reopens an escrow it has seen closed.
11. Conservation, readable on-chain (v3): `token.balanceOf(escrow) >= totalOwed()`, where `totalOwed()` = amounts of the LOCKED or VERIFIED escrows + pending credits; equal with a standard token and no direct transfer.

## 6. Threat model

| Threat | Mitigation |
|---|---|
| Callback forged by a third party | check `msg.sender == callbackProxy` and authorized RVM id |
| Event replay / reactive duplicate | deduplication by (chain_id, tx_hash, log_index) on the reactive side; idempotence on the escrow side |
| Signature replay across escrows or chains | digest bound to the chain, the verifier, the destination, the escrow and the milestone |
| Malicious owner changing the signer | no administration function touches the signer |
| Owner replacing the RVM | `callbackConfigDelay()` delay and public event. Residual risk cross-chain, where the escrow cannot read the verifier back |
| Race between a late proof and the refund | the first terminal transition wins; on a single chain, a verified proof blocks `refundExpired` |
| Lost callback (gas, debt) | `claimFallback`, `coverDebt`, `GasBalanceLow` alert |
| Compromised signer | `replaceSigner` by the DAO while the milestone is LOCKED |
| Payer designating itself as Who approves, never signing, refunded at the deadline | `lock` refuses a signer equal to the payer (`SignerIsPayer`, v3); a distinct address the payer controls is not detectable on-chain: the beneficiary checks `getEscrowTerms` before starting |
| DAO blocking payment with abusive disputes | bounded window, neutral arbiter (neither DAO nor beneficiary) |
| Reactive contract out of lREACT | tick budget (Gas section); after a top-up, `resyncTerms` (v2) re-registers the escrows whose registration it missed; manual `refund` always available |
| Draining reactive gas with repeated re-announcements | `resyncTerms` restricted to the parties of the escrow, limited to once per `RESYNC_COOLDOWN()` and to `MAX_RESYNCS()` times per escrow (resync review F1/F2) |
| Escrow outcome missed by the reactive contract (out of funds) | a `CallbackSkipped` carrying state RELEASED or REFUNDED closes the registry entry (resync review F3): the CRON does not stay subscribed forever |
| Reentrancy | state written before the transfer (checks-effects-interactions) |

## 7. Reactive contract

**Target name.** `EscrowReactiveRelay` (generic). The existing first reactive contract stays unchanged until then.

**Constructor.** Its parameters come from environment variables cited by name (declared in `config/sponsors.json`: `REACTIVE_CRON` = interval in blocks 1/10/100/1000/10000, converted to a topic by the script; `REACTIVE_MAX_PER_TICK`):
- origin chain, verifier;
- destination chain, escrow;
- callback gas limit;
- `cronTopic`.

`cronTopic` values used:
- Cron100, for the demo (≈ 2 min): `0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70`
- Cron1000, default in production (≈ 18 min): `0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4`

**Subscriptions.**
1. CRON on Lasna, legacy system contract `0x0000000000000000000000000000000000fffFfF`, a single interval:
   `SYSTEM.subscribe(block.chainid, 0x0000000000000000000000000000000000fffFfF, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE)`.
   **Automatic CRON**: every tick is billed, even with no escrow to examine. The contract therefore does not subscribe at
   deployment: it subscribes when the registry receives its first open escrow, and unsubscribes (`SYSTEM.unsubscribe`)
   when the last one closes (`cronActive`, event `CronSwitched(bool,uint256)`). A subscription failure never blocks
   tracking (`CronSwitchFailed(bool)`); `syncCron()`, open to anyone, brings the subscription back in line with the
   registry.
   **Parked deadlines (audit v3, second high finding).** An escrow without a validated proof whose deadline is later
   than now + `PARK_HORIZON()` (1 day) has nothing to do before that deadline: it is parked outside the watch list
   (`EntryParked(uint256,uint64)`, `isParked(uint256)`, `parkedCount()`, `parkedAt(uint256)`) instead of keeping the
   regular CRON on. A slow clock, `SLOW_CRON_TOPIC0()` = Cron10000 (about 3 h), is subscribed only while at least one
   escrow is parked (`slowCronActive`, `SlowCronSubscriptionChanged(bool)`, `SlowCronSwitchFailed(bool)`); every
   tick, slow or regular, reviews up to `maxPerTick` parked entries round-robin (`parkCursor`) and moves those whose
   deadline is within `PARK_HORIZON` back to the watch list (`EntryUnparked(uint256)`), so the refund goes out at the
   deadline as before. A dust lock with a deadline months away therefore costs the slow clock's ticks, not the
   regular CRON's (Cron100: ≈ 807 ticks a day; Cron10000: ≈ 8). Registration, extension, re-announcement and gas
   revival all go through this rule (an extension can park a listed escrow); a validated proof unparks and lists the
   escrow at once; a terminal event unparks it. A relay whose own CRON already is Cron10000 never parks. The
   constructor subscriptions are unchanged (the slow clock is subscribed on demand, like the regular CRON).
2. Verifier, on the origin chain: `MilestoneVerified(uint256,bytes32,address,address)` and `MilestoneProofVerified(uint256,address,uint256,uint256,bytes32,address)`.
3. Escrow, on the funds chain:
   - `EscrowTermsSet(uint256,address,uint64)` and `MilestonesLocked(uint256,address,address,uint256,uint256,uint64)`: registration;
   - `DeadlineExtended(uint256,uint64,uint64)`: extension (also re-registers an escrow whose registration was missed);
   - `EscrowResynced(uint256,address,uint8,uint64,bytes32)` (v2): re-announcement, re-registration and attempts reset;
   - `FundsReleased(uint256,address,uint256,bytes32)`, `FundsRefunded(uint256,address,uint256)`, `FallbackClaimed(uint256,address,uint256,bytes32)`: terminal states;
   - `CallbackSkipped(uint256,bytes4,uint8)`;
   - `SignerReplaced(uint256,uint256,address,address)`: cross-chain relay;
   - `DisputeOpened(uint256,uint256,address,bytes32)` and `DisputeResolved(uint256,uint256,address,bool,bytes32)`.

The topic_0 values are obtained with `.selector` on the interfaces, never copied.

**Deadline registry, on the Lasna side (RVM state).** For each escrow:
- deadline;
- verified (yes/no) and proofHash;
- `releaseAfter`, if a dispute window exists;
- terminal (yes/no);
- number of requests sent and tick of the last request.

The deadline can only grow: the maximum of the received values is kept.

**react().**
- **CRON tick** (emitting contract = system address and topic = `cronTopic`, or `SLOW_CRON_TOPIC0()` while something is parked; both first review the parked deadlines). `block.timestamp` is used, since the LogRecord has no timestamp. A bounded number of entries is scanned, with a cursor.
  - Non-terminal, unverified entry, `block.timestamp > deadline`: `refundExpired(address,uint256)` callback.
  - Verified entry with `releaseAfter` passed: `releaseFunds(address,uint256,bytes32)` callback.
  - A request with no response (no terminal event and no `CallbackSkipped`) is sent again after a number of ticks fixed at deployment. The number of attempts is bounded.
  - A `CallbackSkipped` carrying state RELEASED or REFUNDED, whatever the action, closes the entry (`EscrowClosed`): that is the outcome the reactive contract had missed (resync review F3).
  - A `CallbackSkipped` carrying state VERIFIED while the proofHash is unknown (EscrowVerified missed) marks the entry verified and unlists it (`EntryAwaitingProof`, audit L7: low finding 7 of the B12 cross review): nothing can be requested without the hash, and a listed entry would keep the CRON billed for life. `EscrowVerified` or `EscrowResynced` (both carry the hash; `resyncTerms` is open to the parties) list it again and the release goes out.
- **Verified proof.** `releaseFunds(address,uint256,bytes32)` callback, or `releaseMilestone(address,uint256,uint256,bytes32)` with multiple milestones. If the escrow has an arbiter, the release is scheduled at the end of the window.
- **Cross-chain.**
  - `confirmVerification(address,uint256,bytes32)` is emitted before the release.
  - On a lock, `registerRemoteMilestone(address,uint256,address,uint256,uint256,address)` is emitted toward the origin chain.

**Duplicates and event ordering.**
- Each log is identified by the key `keccak256(chain_id, tx_hash, log_index)`. An already processed log is ignored.
- An escrow marked terminal no longer generates any callback.
- A proof received before the registration is stored and applied at registration.
- The escrow remains the final arbiter: its callbacks are idempotent.

## 8. Gas

| Side | Currency | Mechanism |
|---|---|---|
| Callback (funds chain) | ETH | The proxy calls `pay(uint256)`. Funding through `depositTo` with the proxy or a direct transfer. A debt is paid off with `coverDebt()`. An escrow in debt no longer receives callbacks. |
| Reactive (Lasna) | lREACT | Every CRON tick is billed, whether react() acts or not. One regular interval per contract, plus the slow clock (Cron10000) only while a far deadline is parked. Funding through `depositTo` on the Lasna system contract. |

Estimate (status *inferred*, from the measured cadence of ≈ 1.07 s per block):
- Cron100: ≈ 807 ticks per day;
- Cron1000: ≈ 81 ticks per day.

The callback-side gas alert relies on `GasBalanceLow(uint256,uint256)` and `gasStatus()`. Addresses, RPC endpoints and keys only go through environment variables (`ESCROW_ADDR`, `CALLBACK_PROXY_ADDR`, `REACTIVE_CONTRACT`, `GAS_FUNDING_WEI`, `REACTIVE_FUNDING_WEI`…).

## 9. Cross-chain

The proof is submitted on the origin chain (verifier); the funds are on the destination chain (escrow).

1. Lock on the destination. The reactive contract relays the signer to the origin with `registerRemoteMilestone`.
2. Proof on the origin: `MilestoneProofVerified` carries `destinationChainId` and `destinationEscrow`.
3. The reactive contract emits `confirmVerification` then `releaseFunds` toward the destination.

**Limit.** The destination escrow cannot read the origin verifier back. It trusts the authorized proxy + RVM id pair: this is the residual risk of section 6. The fallback claim depends on `confirmVerification`.

## 10. Notifications and history

The notifier (Push) and the subgraph only consume on-chain events:
- `FundsLocked`, `EscrowTermsSet`, `EscrowVerified`, `FundsReleased`, `FundsRefunded`;
- `DeadlineExtended`, `FallbackClaimed`, `SignerReplaced`;
- `DisputeOpened`, `DisputeResolved`;
- `GasBalanceLow`, `HistoryRecorded`.

Each step produces at least one event. The history can also be read on-chain through `historyLength` and `historyEntry`. These modules are not implemented at this stage.

## 11. Release scopes

- **Core (shipped).**
  - Functions: lock, proof, reactive release, CRON `refundExpired`, `recordVerification`, `claimFallback`, `extendDeadline`; `resyncTerms` added in the v2 deployment.
  - Operations: gas and history (`IEscrowAdmin`).
- **Product (planned).** Multiple milestones, `replaceSigner`, disputes and arbitration (`IEscrowMilestones`, `IEscrowDisputes`).
- **Next (v3).**
  - Cross-chain: `confirmVerification` and remote registrations on the verifier.
  - "Paid on merge" proof through a GitHub Action.
  - Safe governance, on the roadmap.

Each increment keeps the reactive loop green.

## 12. Shipped cut

Target for the event: core + cross-chain + paid on merge; multiple milestones if stable. Shipped: the core (deployments v1, v1.5 and v2) and the paid-on-merge workflow, disabled by default; cross-chain and multiple milestones remain on the roadmap. Nothing that is shipped gets broken later: the frozen v1 ABI stays a subset of the target ABI.

## 13. ABI compatibility exceptions

No exception.

Design gap, with no effect on the frozen ABI: the initial design named the automatic refund with a single id parameter. The target adds a first address parameter, because the Callback Proxy rewrites the first 160 bits of the first argument with the RVM id, as for the frozen v1 release.

## 14. Assumptions and limits

- The frozen v1 events and functions of the escrow and the verifier were checked against the frozen ABIs (`packages/contracts/abi`) and restored identically in the target ABI (status *confirmed*); `tests/escrow-spec.test.mjs` blocks any future drift.
- `fallbackDelay`, `disputeWindow`, `callbackConfigDelay`, the maximum number of milestones and the number of entries processed per tick are deployment parameters. No value is imposed here. `DeployReactive` refuses `REACTIVE_MAX_PER_TICK` outside 1..50 (`DeployReactiveMaxPerTickOutOfRange`, audit F4) instead of truncating it to `uint16`.
- **v3 limit: the verifier is single-chain (audit L5, known as N-6).** `ProofVerifier.submitProof` reads the current deadline with a synchronous call to `DAOEscrow.getEscrowTerms`. The verifier and the escrow must therefore be deployed on the same chain: with the escrow on another chain, that call reaches an address without code and every proof reverts (`ProofVerifierExternalCall.t.sol`, `test_N6_RemoteEscrow_ProofAlwaysReverts`). The v3 deployment keeps both on Ethereum Sepolia (`ORIGIN_CHAIN_ID = DESTINATION_CHAIN_ID`). The cross-chain flow of section 9 needs the deadline relayed by an event first; it stays on the roadmap and is not redesigned in v3.
- **State encodings (audit F3).** DAOEscrow is the single source of the status codes it exposes as `uint8` (`escrowState`, `getEscrow`, `CallbackSkipped`, `EscrowResynced`): 0 none, 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED (section 2); the cockpit reads these codes. The `EscrowState` enum of `EscrowTypes.sol` (0 Locked, 1 ProofSubmitted, 2 Released, 3 Refunded) is a label model only and must not be used to decode them; `IEscrowCore` is the target ABI, not DAOEscrow's (different error parameters, `confirmVerification` not implemented). Neither is changed in v3, so that v2 readers keep their codes; their NatSpec now says so.

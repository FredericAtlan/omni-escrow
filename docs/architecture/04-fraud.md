# Someone cheats

Every payout path is guarded on-chain. A forged or late proof is rejected by the contract itself: the funds stay put.

```mermaid
flowchart TD
  P["Proof submitted<br/>submitProof(id, proofHash, signature)"] --> S{"Signed by the signer<br/>You named at lock?"}
  S -- "no" --> R1["Rejected: InvalidSignature<br/>funds stay LOCKED"]
  S -- "yes" --> D{"Before the current deadline?"}
  D -- "no" --> R2["Rejected: ProofAfterDeadline<br/>refund path stays open"]
  D -- "yes" --> U{"Escrow still open?"}
  U -- "no" --> R3["Rejected: one outcome per escrow"]
  U -- "yes" --> OK["MilestoneVerified<br/>Reactive releases"]
  C["Callback arrives on DAOEscrow"] --> X{"From the Callback Proxy<br/>with our RVM id?"}
  X -- "no" --> R4["Reverted: NotCallbackProxy / UnauthorizedRvm"]
  X -- "yes" --> OK2["Applied, or CallbackSkipped if already closed"]
```

- **EIP-712 signature** over the escrow id and the proof hash, bound to the chain and the verifier: no replay elsewhere.
- **The homeowner names the signer**, in the lock call; not even the verifier's owner can change it.
- **Known trust assumption (the trade's side).** The homeowner may name itself, or someone close, as the signer. If
  nobody signs, the deadline passes and the funds go back to the homeowner: the trade has no on-chain dispute,
  veto or extension. The trade must check the signer named in `EscrowTermsSet` / `getEscrowTerms` before starting the
  work. Arbitration is out of scope (planned, not implemented).
- **Tested as attacks**: one Foundry test per threat, invariants with a multi-actor handler, fuzzing at 1000 runs.

# The reactive loop

The two automatic outcomes, end to end: paid on proof, refunded at the deadline. No step waits for a human click.

```mermaid
sequenceDiagram
  autonumber
  participant DAO as You
  participant BEN as Beneficiary
  participant VER as ProofVerifier (Sepolia)
  participant ESC as DAOEscrow (Sepolia)
  participant RVM as EscrowReactiveRelay (Lasna)
  DAO->>ESC: lock(beneficiary, amount, signer, deadline)
  ESC-->>RVM: EscrowTermsSet: escrow listed, CRON on
  Note over BEN,VER: Pay on proof
  BEN->>VER: submitProof(id, proofHash, signature)
  VER-->>RVM: MilestoneVerified
  RVM->>ESC: callback releaseFunds(id, proofHash)
  ESC->>BEN: USDC sent, FundsReleased (RELEASED)
  Note over DAO,RVM: Refund at the deadline (no proof)
  RVM->>RVM: CRON tick: deadline passed?
  RVM->>ESC: callback refundExpired(id)
  ESC->>DAO: USDC back, FundsRefunded (REFUNDED)
  ESC-->>RVM: terminal event: escrow unlisted, CRON off when idle
```

- **Event-driven.** The relay subscribes to the verifier and escrow events; it reacts within 1 to 3 minutes on Lasna.
- **Clock-driven.** The CRON (Cron100, about every 2 minutes) only runs while an escrow is open, so an idle relay costs nothing.
- **Idempotent.** A callback on a closed escrow emits `CallbackSkipped` and moves nothing.

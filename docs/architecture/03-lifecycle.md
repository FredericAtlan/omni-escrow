# Escrow lifecycle

Four states, one outcome per escrow. A released escrow can never be refunded, a refunded one never released.

```mermaid
stateDiagram-v2
  [*] --> LOCKED: lock (DAO)
  LOCKED --> LOCKED: extendDeadline (DAO)
  LOCKED --> LOCKED: resyncTerms (a party, v2)
  LOCKED --> RELEASED: releaseFunds (Reactive, proof verified)
  LOCKED --> VERIFIED: recordVerification (anyone, proof verified)
  VERIFIED --> RELEASED: releaseFunds (Reactive) or claimFallback (beneficiary)
  LOCKED --> REFUNDED: refundExpired (Reactive CRON) or refund (DAO)
  RELEASED --> [*]
  REFUNDED --> [*]
```

| Transition | Who | Guard |
|---|---|---|
| lock | the DAO | names the signer and the deadline itself |
| releaseFunds | Reactive, via the Callback Proxy | proof verified, right RVM id |
| refundExpired / refund | Reactive CRON / the DAO | deadline passed, no proof; funds go to the locking DAO only |
| claimFallback | the beneficiary | proof recorded and the fallback delay elapsed |
| resyncTerms | DAO, beneficiary or signer | escrow still open, 10-minute cooldown, moves no funds |

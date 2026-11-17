# Escrow lifecycle

Four states, one outcome per escrow. A released escrow can never be refunded, a refunded one never released.

```mermaid
stateDiagram-v2
  [*] --> LOCKED: lock (You)
  LOCKED --> LOCKED: extendDeadline (You)
  LOCKED --> LOCKED: resyncTerms (a party, v2)
  LOCKED --> RELEASED: releaseFunds (Reactive, proof verified)
  LOCKED --> VERIFIED: recordVerification (anyone, proof verified)
  VERIFIED --> RELEASED: releaseFunds (Reactive) or claimFallback (beneficiary)
  LOCKED --> REFUNDED: refundExpired (Reactive CRON) or refund (You)
  RELEASED --> [*]
  REFUNDED --> [*]
```

| Transition | Who | Guard |
|---|---|---|
| lock | the homeowner | names the signer and the deadline itself |
| releaseFunds | Reactive, via the Callback Proxy | proof verified, right RVM id |
| refundExpired / refund | Reactive CRON / the homeowner | deadline passed, no proof; funds go back to the homeowner who locked them, and only to them |
| claimFallback | the beneficiary | proof recorded and the fallback delay elapsed |
| resyncTerms | the homeowner, beneficiary or signer | escrow still open, 10-minute cooldown, moves no funds |

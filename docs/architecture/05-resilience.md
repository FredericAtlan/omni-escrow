# The network fails

Automation can stop. The money still moves: every automatic path has a manual or self-healing twin.

```mermaid
flowchart TD
  subgraph BURST["E5 · Deadline avalanche"]
    K1["25 escrows expire together"] --> K2["CRON: at most 10 per tick<br/>with a cursor"]
    K2 --> K3["All refunded in 3 ticks"]
  end
  subgraph DRY["E4 · Reactive runs out of funds"]
    D1["Relay in debt on Lasna<br/>misses events, deadlines pass"] --> D2["Top-up: depositTo<br/>debt cleared"]
    D2 --> D3["A party: resyncTerms (v2)<br/>escrow listed again"]
    D3 --> D4["Next CRON tick refunds<br/>(or releases if VERIFIED)"]
  end
  subgraph DOWN["E1 · Reactive is down"]
    A1["Valid proof, no callback"] --> A2["Anyone: recordVerification<br/>(VERIFIED)"]
    A2 --> A3["After the fallback delay<br/>beneficiary: claimFallback"]
    A3 --> A4["Paid. A late callback is skipped:<br/>never paid twice"]
  end
```

- **Fallback** (E1): `recordVerification` then `claimFallback`, with no Reactive at all.
- **Self-healing** (E4, found on testnet): a relay in debt misses events; `resyncTerms` lets any party re-announce
  its escrow, with a cooldown and no fund movement, so the relay picks it up again.
- **Bounded work** (E5): a tick handles a bounded number of escrows, so a burst never runs out of gas.
- **Always** a manual exit: after the deadline the homeowner can call `refund` itself.

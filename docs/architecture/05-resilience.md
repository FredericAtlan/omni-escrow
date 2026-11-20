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
- **Recovery after a dry relay** (E4, found on testnet): a relay in debt misses events. A top-up alone does not bring
  those escrows back: in the deployed version a party calls `resyncTerms` once per escrow, with a cooldown and no fund
  movement, so the relay picks it up again. On the E4 stack a refund waited up to 85 minutes this way. The fixed code
  revives exhausted escrows on its own after a top-up; it is not deployed yet (redeploy on 24–26 November).
- **Bounded work** (E5): a tick handles a bounded number of escrows, so a burst never runs out of gas.
- **Always** a manual exit: after the deadline the homeowner can call `refund` itself.

Automatic while the relay is funded; otherwise the manual exits above stay open. Measured on the main stack
(`node scripts/loop-metrics.mjs`, 20 November): release 12 s median, 48 s at worst; CRON refund 149 s median after the
deadline, 425 s at worst. What the deployed contracts still lack is listed in the README, "Deployed today vs. fixed in
code".

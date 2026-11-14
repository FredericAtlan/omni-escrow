# Proof you can check

Nothing on screen is asserted: each step is compared with what the chain says, and links to its transaction.

```mermaid
flowchart TB
  subgraph Chain["On chain"]
    ESC["DAOEscrow events"]
    VER["ProofVerifier events"]
    LAS["Lasna: relay transactions"]
  end
  SG["Subgraph (The Graph)<br/>escrows, steps, resyncs"]
  subgraph Cockpit["Cockpit: one scenario, three modes"]
    SIM["Simulate<br/>expected steps, no network"]
    RUN["Real run<br/>our testnet escrow"]
    WAL["Your wallet<br/>your own escrow"]
    CMP["Expected vs Actual<br/>Matched / Pending / Diverged"]
  end
  EXP["Explorers<br/>Etherscan, Reactscan, Sourcify"]
  ESC --> SG
  VER --> SG
  SG --> RUN
  SG --> WAL
  SIM --> CMP
  RUN --> CMP
  WAL --> CMP
  CMP -- "Proof link per step" --> EXP
  LAS --> EXP
```

- **Simulate** plays the expected result from typed fixtures; **Real run** reads our own testnet escrow;
  **Your wallet** lets a juror play it with their own wallet, no key ever asked.
- **Verified sources**: DAOEscrow and ProofVerifier on Etherscan, all three contracts an exact match on Sourcify.
- **One command** replays everything locally: `forge test -vv && node --test`.

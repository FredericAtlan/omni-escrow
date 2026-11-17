# System at a glance

Who does what, on which chain. The designated signer signs the proof off-chain; the beneficiary submits it. The money never leaves Ethereum Sepolia; the decision to move it is taken on Reactive
Lasna, by a contract nobody has to wake up.

```mermaid
flowchart LR
  subgraph People["People"]
    DAO["Homeowner<br/>locks the grant"]
    BEN["Beneficiary<br/>proves, gets paid"]
  end
  subgraph Sepolia["Ethereum Sepolia: funds"]
    VER["ProofVerifier<br/>EIP-712 check"]
    ESC["DAOEscrow<br/>holds the USDC"]
    PROXY["Callback Proxy<br/>only door in"]
  end
  subgraph Lasna["Reactive Lasna: decision"]
    RVM["EscrowReactiveRelay<br/>listens and decides"]
    CRON["CRON<br/>deadline clock"]
  end
  subgraph Read["Read-only"]
    SG["Subgraph"]
    UI["Cockpit"]
  end
  DAO -- "lock" --> ESC
  BEN -- "signed proof" --> VER
  VER -- "MilestoneVerified" --> RVM
  ESC -- "terms, resync" --> RVM
  CRON -- "tick" --> RVM
  RVM -- "release / refund" --> PROXY
  PROXY --> ESC
  ESC -. "paid or refunded" .-> People
  ESC -- "events" --> SG
  SG --> UI
```

- **Two chains, one rule.** Sepolia holds the funds and checks the proof; Lasna watches and orders the payout.
- **One way back in.** `DAOEscrow` accepts a callback only from the Callback Proxy, carrying the relay's own RVM id.
- **Read-only cockpit.** The cockpit and the subgraph only read; every transaction is signed by its own party.

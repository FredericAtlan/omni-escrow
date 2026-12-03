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

**Plan your own, on the same contracts.** The cockpit builds a plan from your own steps and locks one escrow per step
from your wallet (one batched signature when the wallet supports it). Who approves is fixed at the lock and can never be
the wallet that pays:

| Mode | Who signs the proof | Who sends it | Then |
|---|---|---|---|
| You approve (default) | a key created in your browser tab, kept in memory only | your own wallet | the same reactive loop pays the trade |
| A trusted third party | the third party's wallet | the third party's wallet | the same reactive loop pays the trade |
| Nobody approves | — | — | the CRON refunds you at the deadline |

**Signed plan, on the same contracts.** A plan drafted by the homeowner, accepted by the trade and signed by three
different wallets (EIP-712, off-chain) before the lock. A step becomes one main escrow plus penalty parts with earlier
deadlines (the ladder); the contract refuses a proof after the deadline of its own escrow, so a late part is refunded
by the Reactive CRON and the penalty needs no arbiter. Each approval submits `keccak(abi.encode(planHash, escrowId))` as
the proof hash, which puts the plan fingerprint on the chain from the first approval. The signatures themselves are
checked by the cockpit, not by a contract (next step).

The tracking page reads the escrow state through your wallet every 5 s and the subgraph every 15 s; it never signs
anything by itself. Played on testnet on 2 December: escrows #90 (you approve) and #89 (third party) paid by Reactive,
#86 to #88 refunded by the CRON.

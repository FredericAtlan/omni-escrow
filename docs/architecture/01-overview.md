# System at a glance

Who does what, on which chain. Who approves signs the proof off-chain and anyone can submit it (in the cockpit, Who
approves sends it). The money never leaves Ethereum Sepolia; the decision to move it is taken on Reactive Lasna, by a
contract nobody has to wake up.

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

- **Two chains, one rule.** Sepolia holds the funds and checks the proof (`ProofVerifier`, `DAOEscrow`); Lasna watches
  and orders the payout (`EscrowReactiveRelay`). The relay hears `EscrowTermsSet`, `DeadlineExtended`, `EscrowVerified`,
  `EscrowResynced`, `FundsReleased`, `FundsRefunded`, `CallbackSkipped` and `EscrowGasToppedUp` on the escrow, and
  `MilestoneVerified` on the verifier.
- **One way back in.** `DAOEscrow` accepts a callback only from the Callback Proxy, carrying the relay's own RVM id
  (`reactiveRvmId()`); both addresses are fixed when the escrow is deployed.
- **Two ways out, no arbiter.** A verified proof pays the Trade; a deadline with no proof refunds the Homeowner (the
  CRON, or `refund` by the Homeowner). If Reactive does not deliver, `recordVerification` then `claimFallback` pays the
  Trade after the delay frozen at lock.
- **Read-only cockpit.** The cockpit and the subgraph only read; every transaction is signed by its own party.

## Words

| Cockpit | Contract | Meaning |
|---|---|---|
| Homeowner | the locking account, `dao` | locks the funds; refunded at the deadline if nothing is approved |
| Trade | `beneficiary` | paid when the proof is verified |
| Who approves | designated `signer` | signs the proof; never the wallet that pays (`SignerIsPayer`) |
| proof | `proofHash` | 32-byte commitment signed by Who approves |
| CRON | Reactive CRON tick | the clock of the relay; billed in lREACT while an escrow is open |

## Same contracts, two ways to use them

**Plan your own, on the same contracts.** The cockpit builds a plan from your own steps (at most 10, 1 test USDC in total)
and locks one escrow per step from your wallet: one wallet confirmation for the whole batch when the wallet supports
atomic batches (EIP-5792), otherwise one transaction at a time. Who approves is fixed at the lock and can never be the
wallet that pays:

| Mode | Who signs the proof | Who sends it | Then |
|---|---|---|---|
| You approve (default) | a key created in your browser tab, kept in memory only | your own wallet | the same reactive loop pays the trade |
| A trusted third party | the third party's wallet | the third party's wallet | the same reactive loop pays the trade |

Keep the tab open until you approve: a reload erases the in-tab key, and a step not approved by its deadline is refunded
to you by the CRON, as is any step nobody approves.

**Signed plan, on the same contracts.** A plan drafted by the Homeowner, accepted by the Trade and signed by three
different wallets (EIP-712, off-chain) before the lock. A step becomes one main escrow plus penalty parts with earlier
deadlines (the ladder): each part is an ordinary `lock`, the contract refuses a proof after the deadline of its own
escrow, so a late part is refunded by the Reactive CRON and the penalty needs no arbiter. Each approval submits
`keccak(abi.encode(planHash, escrowId))` as the proof hash, which puts the plan fingerprint on the chain from the first
approval. The signatures themselves are checked by the cockpit, not by a contract, and are not stored on chain.

What this does not do: the chain never sees the plan, only the fingerprints it is anchored in; the tracking page checks
the number of escrows against the plan, not each amount or deadline; lateness means that Who approves was late, not
that the Trade was; the bounds (4 steps, 3 parts, 1 to 20 percent a part, at most half a step in penalties) are enforced
by the cockpit. The exact rules are in `docs/ESCROW-SPEC.md`, section 15.

The tracking page reads the escrow state through your wallet every 5 s and the subgraph every 15 s; it never signs
anything by itself. Played on testnet on 2 December: escrows #90 (you approve) and #89 (third party) paid by Reactive,
#86 to #88 refunded by the CRON. The signed plan was played on 3 December: escrows #91 to #96 and #97 to #99.

## Check it yourself

- `node scripts/onchain-ledger.mjs --run SP1` reads those escrows on Sepolia (no key): what each one paid or refunded,
  who closed it, and that every token is accounted for. `SP2` is the second signed plan; `--escrow 86,87,88,89,90` reads
  the runs of 2 December.
- For a signed plan, recompute the fingerprint from the agreement carried by its tracking link, then
  `keccak(abi.encode(planHash, escrowId))`, and compare with `proofHashOf(escrowId)` on `ProofVerifier` (or the
  `MilestoneVerified` event): equal for every approved escrow, zero for a refunded one.

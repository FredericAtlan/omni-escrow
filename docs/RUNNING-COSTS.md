# Leaving it running: costs, limits, waits

No server, no bot, no keeper. That does not mean free, and it does not mean unattended forever. This page says what
it takes to keep the loop alive. Every number comes from a named run or a named file.

**Status: funded until TBD(v3) (date).** The relay balances and the callback reserve are read by
`node scripts/demo-preflight.mjs`.

## Who pays for what

| Cost | Paid by | In | Where it is recorded |
|---|---|---|---|
| A reaction to an origin event, a CRON tick, a callback request | the relay on Lasna | lREACT (REACT on mainnet) | `reactiveTopUps` in `deployments/testnet.json` |
| One CRON tick (testnet, our measure) | the relay | 0.07 lREACT | `tickCostWei` in `config/reactive-lasna.json` |
| The callback itself on Sepolia | the escrow contract's reserve, at the Callback Proxy | ETH | `callbackDeposit` in `deployments/testnet.json` (0.02 ETH) |
| Locking, approving, extending, a manual refund | the person who calls | Sepolia gas | each transaction |
| Callback fee per escrow (third version) | the Homeowner, at `lock()` | ETH, 0.0005 by default | `DEFAULT_CALLBACK_FEE` in `DAOEscrow.sol`; `callbackFee()` reads 0.0005 ETH on the deployed escrow; paid on every lock of the 20 November runs |

### What we spent on testnet

- **Escrow relay:** four top-ups, 145 lREACT in total, from 14 to 16 November (20 + 20 + 15 + 90).
- **Stream relay:** two top-ups, 40 lREACT, on 17 and 18 November.
- **Third version (20 November):** one top-up of 20 lREACT for the escrow relay and one of 20 lREACT for the stream
  relay, before the replays.

All of these are in `reactiveTopUps`, with the faucet and `depositTo` transactions.

## How long you wait

| Step | Wait | Source |
|---|---|---|
| Proof submitted → Trade paid | 12 s median, 24 s p90, 48 s at worst (101 releases, both versions). Per step on the third version: Lasna reacts within 2 s of the approval, the callback pays the Trade about 12 s later | `node scripts/loop-metrics.mjs`, `node scripts/loop-steps.mjs` (21 November) |
| Deadline passed → Homeowner refunded | at most one CRON period after the deadline, plus the callback: 149 s median, 317 s p90, 425 s at worst (219 CRON refunds, both versions) | `node scripts/loop-metrics.mjs` (21 November) |
| Relay silent → Trade can claim the fallback | the fallback delay: 300 s on the testnet stack, frozen per escrow at lock since the third version | `fallbackDelay` in `deployments/testnet.json`; run E1 |
| 25 deadlines at once | three CRON ticks | run E5 |

The cockpit's Real run mode replays our own runs at their real pace. We do not race for speed: the loop has to be
right, and a few minutes is fine for a building site.

## Limits you should know about

- **The relay must stay funded.** Below zero it is in debt and misses events. Funds are never lost: every escrow
  keeps a manual exit, a refund after the deadline or the fallback after approval.
- **After a dry spell.** On the second version, someone had to call `resyncTerms` once per affected escrow (run E4,
  two calls). Since the third version, a top-up through `depositGas` revives exhausted entries on its own, in batches;
  `resyncTerms` stays as a manual safety net.
- **A bounded amount of work per tick.** A burst is handled over several ticks (run E5), never in one oversized
  transaction.
- **Minimum escrow.** 0.01 USDC on the third version (`minLockAmount()` on the deployed escrow; 0.001 on the second),
  together with the callback fee, so tiny escrows cannot drain the shared callback reserve.
- **One chain for the proof.** The proof verifier reads the escrow's terms synchronously, so the proof and the escrow
  must be on the same chain. Cross-chain settlement is on the roadmap.
- **The Homeowner chooses Who approves.** It cannot be the Homeowner's own wallet (`SignerIsPayer`), but the contract
  cannot tell whether another address is still theirs. The Trade cannot dispute a missing approval; the deadline
  refund then goes to the Homeowner. This is written in the contract and in [ESCROW-SPEC.md](ESCROW-SPEC.md). A dispute window is on
  the roadmap.
- **The warranty holdback of a stream is a deferred payment.** It always reaches the Trade in the end. It is not a
  guarantee the Homeowner can claw back.

## Lessons from the incidents

1. **Fund for the CRON, not only for the events.** A CRON subscription bills every tick while an escrow is open. The
   relay subscribes only while its list is not empty, and since the third version paused streams and long warranties
   leave that list.
2. **A dry relay is an outage you can plan for.** Run E4 showed the recovery path. The third version removes the
   manual step.
3. **The manual exit is part of the product.** Run E1 paid the Trade with Reactive silent, and the late callback was
   skipped.
4. **Check the money, not the screen.** `node scripts/onchain-ledger.mjs` reads the chain alone and shows, per
   escrow, what was locked, paid, refunded, credited or still held, and who sent each closing transaction.

# Four questions, short answers

The four things a reviewer asks of a build, answered in a few lines each, with where to check.

## Does it run on-chain?

Yes. Every run below is in `deployments/testnet.json`, with each transaction hash.

- **Pool project (run P1R, 18 November).**
  - Six escrows (#214 to #219).
  - Five stages paid by Reactive callbacks.
  - One stage refunded by the CRON.
- **The other runs.**
  - A forged proof refused on-chain (runs S3, E6).
  - A manual refund (S5).
  - 25 deadlines in one burst (E5).
  - A dry relay recovered (E4).
  - Reactive silent, Trade paid through the fallback (E1).

Check it from the chain alone, with no subgraph and no key:

```bash
node scripts/onchain-ledger.mjs --run P1R
```

The script prints, per escrow, what was locked, paid, refunded and still held, who sent the closing transaction, and
the gap. On the second version: 51 escrows, every closing sent by Reactive except the S5 refund (a wallet, as the
scenario requires), and the gap is 0 everywhere. Replayed on the third version (deployed 20 November, read on
21 November): again 51 escrows, every closing sent by Reactive except the S5 refund, and the gap is 0 everywhere.

## Does Reactive do real work here?

It carries both halves of the rule:

- the release, in reaction to `MilestoneVerified` on Sepolia;
- the refund, from its CRON once the deadline passes.

The relay keeps its own list of open deadlines on Lasna. It subscribes to the CRON only while that list is not
empty, handles a bounded number of escrows per tick, and revives its entries after a top-up. Without it, a person or
a bot would have to make each call. [WHO-PRESSES-THE-BUTTON.md](WHO-PRESSES-THE-BUTTON.md) compares the three
options on our own incidents.

## Who is it for?

Anyone who pays for work they approve themselves and does not want to stay online to enforce the deal. The demo
follows a Homeowner building a pool:

- one budget, locked once;
- one escrow per stage, each with its Trade and Who approves;
- an approved stage is paid, a missed deadline comes back.

The same module serves a freelance job or "paid on merge" for a pull request. Streams cover work paid by the day,
with a warranty holdback.

TBD(v3): a sentence from a real user, with their consent.

## Can someone else pick it up?

- **Simulation first.** Every scenario runs offline, with no key ([README](../README.md), Quick start).
- **Specs.** [ESCROW-SPEC.md](ESCROW-SPEC.md) and [STREAM-SPEC.md](STREAM-SPEC.md) describe each state, event and
  invariant.
- **Moving to testnet.** [RUNBOOK.md](RUNBOOK.md) gives every step, with named environment variables and no secret
  in the repository.
- **Security.** Reviews in [security/](security/CROSS-REVIEW-NOVEMBER.md): findings, decisions, tests.
- **Costs and limits.** Stated up front in [RUNNING-COSTS.md](RUNNING-COSTS.md).

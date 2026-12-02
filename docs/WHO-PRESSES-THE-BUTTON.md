# Who presses the button?

An escrow contract holds the money, but it never moves it on its own. Someone has to call it when the Trade's work
is approved, and again when the deadline passes with no approval. There are three ways to get that call made. Here
is how they compare, using what actually happened on our testnet runs.

## The three options

| | Contract alone | Contract + keeper bot | Contract + Reactive relay (ours) |
|---|---|---|---|
| Who calls `release` after approval | the Trade, by hand | a bot we host | the relay, reacting to `MilestoneVerified` |
| Who calls `refund` after the deadline | the Homeowner, by hand | the bot, on a timer | the relay's CRON |
| What has to stay online | a person | a server, its key, its ETH | nothing of ours: the relay lives on Reactive Network |
| Where the logic lives | in people's heads | in off-chain code nobody can audit on-chain | in a contract anyone can read on Lasna |
| Cross-chain | no | yes, with a relayer to run | yes: events from one chain, callbacks to another |
| When the automation stops | nothing happens; the money waits | nothing happens until someone restarts the bot | nothing happens until the relay is topped up (see E4), but every manual exit still works |
| Who pays | each caller, in gas | the bot operator, in gas and hosting | the relay, in lREACT; callbacks, in ETH from the escrow's reserve |

The contract alone is safe but not automatic: a Homeowner who forgets to refund leaves the money locked forever. A
keeper bot is automatic but turns "Set It and Forget It" into "Run a server and watch it". The bot's key can sign
anything the bot is allowed to call, and its schedule cannot be checked on-chain.

With the Reactive relay, the rule ("pay on approval, refund at the deadline") is written once in a contract and
carried out by the network. Our side runs no process.

## What our incidents taught us

### E4: the relay ran out of funds

Run E4 used a dedicated stack (`deployments/testnet-dry.json`). Its relay was funded with only 0.2 lREACT so that it
would run dry on purpose. In debt, it missed the events emitted meanwhile, and the two escrows of the run (#8, #9)
dropped out of its CRON list.

- **What a keeper bot would have done.** The same thing as a dead bot: nothing, until someone notices.
- **What happened.** One top-up (`topUpTx`) cleared the debt. Then a party called `resyncTerms` on each escrow
  (`resyncTxs`, two transactions). That call re-announces the escrow's terms with no fund movement, so the relay
  listed both escrows again. The next CRON tick refunded both. `node scripts/onchain-ledger.mjs --deployment
  deployments/testnet-dry.json` shows both escrows refunded by Reactive, with a zero gap.
- **What it cost.** In the version we ran, a person had to send one `resyncTerms` per escrow after the top-up. That is
  operator work, the very thing the track asks to remove.
- **What we changed.** Since the third version (20 November) the relay revives its exhausted entries itself after a top-up, in
  bounded batches (`depositGas`, tests `CallbackFee.t.sol` and `StreamRelayRevival.t.sol`). `resyncTerms` stays as a
  manual safety net. Not shown on testnet: the E4 stack keeps the second version, so that its recorded run stays
  readable; the revival is covered by the tests above.

### E1: Reactive was silent

Run E1 used a stack whose relay was never funded (`deployments/testnet-outage.json`). The Trade's proof was valid,
but no callback came.

- **What happened.** Anyone recorded the verification (`recordVerificationTx`). After the fallback delay, the Trade
  claimed the funds with their own wallet (`claimFallbackTx`). When the relay came back on 18 November, its late
  callback was skipped (`lateCallbackTx`): the Trade was never paid twice. The ledger shows one fallback claim, sent
  by a wallet, with a zero gap.
- **The lesson.** Reactive is the fast path, never the only path. A keeper design usually has no on-chain fallback,
  because the bot is assumed to be up.

### E5: 25 deadlines at once

Run E5 locked 25 escrows with the same deadline. The CRON handles a bounded number per tick, with a cursor, so the
burst never runs out of gas. The ledger shows all 25 (#128 to #152) refunded by Reactive. A naive keeper loop would
have to handle the same burst with its own batching and retries.

## The honest bottom line

Reactive does not make the system free or unattended forever: someone still keeps the relay's lREACT balance above
zero. See [RUNNING-COSTS.md](RUNNING-COSTS.md). What it removes is the server, the bot key and the off-chain
schedule. What it adds is a rule anyone can read on-chain, carried out across chains, with a manual exit behind
every automatic path.

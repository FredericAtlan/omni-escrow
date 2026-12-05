# Key proofs, captured

Copies of the explorer pages of our key testnet transactions, taken on 21 November 2026, in case an explorer is down
when you read this. The chain stays the reference: each hash below opens the live page, and
`node scripts/onchain-ledger.mjs` reads the same facts from the chain alone (no key; a public RPC may answer "rate
limit", run it again).

Sepolia pages were captured from Blockscout and Lasna pages from Reactscan; the links below open Etherscan (Sepolia) and
Reactscan (Lasna). The explorers' advertising bands were cropped out; nothing else was changed. The hashes, escrow
numbers and amounts come from `deployments/testnet.json` (`proofs.success`, `proofs.cronRefund`,
`liveScenarios.P4R`); a hash that is not in that file is not cited here.

## One release, end to end (proof run S1, escrow #54, 20 November)

The Homeowner locked 5 test USDC for a Trade, with Who approves as the signer. Who approves signed the proof, then:

| Step | Capture | Transaction |
|---|---|---|
| 1. Who approves signs; `submitProof` on Sepolia, 23:31:12 (UTC+1) | [s1-sepolia-approval.jpg](s1-sepolia-approval.jpg) | [`0x88f08988…f5e11c`](https://sepolia.etherscan.io/tx/0x88f0898809970b37ba721588eeba9a84910b31e6706e44e7d74fba5583f5e11c) |
| 2. The Reactive contract reacts on Lasna | [s1-lasna-reaction.jpg](s1-lasna-reaction.jpg) | [`0xa4121258…320680`](https://lasna.reactscan.net/tx/0xa4121258784f5e1a731bea8abb93bba8a40e4b702a259e3a13054f738e320680) |
| 3. Its callback to the escrow, confirmed, with the destination transaction | [s1-lasna-callback.jpg](s1-lasna-callback.jpg) | same |
| 4. The Trade is paid 5 test USDC by the escrow, 23:31:36 (24 s after the approval) | [s1-sepolia-payment.jpg](s1-sepolia-payment.jpg) | [`0x270ee895…eb76ea`](https://sepolia.etherscan.io/tx/0x270ee895764f43fe02a6e39b4c166c3ee9024610943f8f2ce95ad09fb8eb76ea) |

Read the same facts on chain: `node scripts/onchain-ledger.mjs --run proofs.success` (state RELEASED, 5 locked, 5 paid,
closed by the Reactive callback proxy). The escrow's own clock, `getEscrowTimeline(54)`, gives 22:31:36 UTC for the
closing, that is 23:31:36 in UTC+1.

## Refund by the CRON (proof run S2, escrow #55)

Nobody approved before the deadline; the Reactive CRON refunded the Homeowner, sent by the callback proxy:
[s2-sepolia-cron-refund.jpg](s2-sepolia-cron-refund.jpg),
[`0xa6fffb37…017cc7`](https://sepolia.etherscan.io/tx/0xa6fffb37ffe2f7f5461620958cde39f80197cce0b5433644582e99dfdd017cc7).
`node scripts/onchain-ledger.mjs --run proofs.cronRefund` reads it (state REFUNDED, 5 locked, 5 refunded).

## A stream paused by Reactive (kit project P4, flow #2)

The landscaper stopped checking in; the stream relay paused the flow through a callback (`StreamPaused`, flow 2):
[p4-sepolia-stream-paused.jpg](p4-sepolia-stream-paused.jpg),
[`0xb1b7e587…5bb9db`](https://sepolia.etherscan.io/tx/0xb1b7e58714a7024d34b2007c1344da6dd37b38bd1756ba2447a7041d2e5bb9db).
This one belongs to `StreamEscrow`, the continuous-payment contract (`docs/STREAM-SPEC.md`), not to the milestone
escrow: `scripts/onchain-ledger.mjs` does not cover it, and the record is `liveScenarios.P4R` of the registry.

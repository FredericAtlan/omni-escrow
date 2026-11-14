// "Proofs" table of the root README filled from the record (scripts/readme-proofs.mjs): never a made-up
// value, empty slot when the record has nothing, video left as is without --video.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_SLOT } from '../scripts/opsec/readme-check.mjs';
import { fillReadme, proofCells } from '../scripts/readme-proofs.mjs';

const A = (c) => `0x${c.repeat(40)}`;
const H = (c) => `0x${c.repeat(64)}`;
const DEP = {
  version: 'v2',
  daoEscrow: A('a'),
  proofVerifier: A('b'),
  reactiveContract: A('c'),
  proofs: {
    date: '2026-11-14',
    success: { escrowId: 42, originSubmitProofTx: H('1'), reactiveReleaseRequestedTx: H('2'), callbackFundsReleasedTx: H('3') },
    cronRefund: { escrowId: 43, callbackFundsRefundedTx: H('4') },
  },
};
const README = [
  '## Proofs',
  '',
  'The values below are filled in after the deployment,',
  'from `deployments/testnet.json` (values verified on-chain).',
  '',
  '| Slot | Description | Value |',
  '|---|---|---|',
  '| `SEPOLIA_DAO_ESCROW_ADDRESS` | Address | stale |',
  '| `TX_REACTIVE_LASNA` | Reactive transaction on Lasna | stale |',
  '| `TX_CRON_REFUND_EXPIRED` | Refund | stale |',
  `| \`DEMO_VIDEO_URL\` | Video | ${EMPTY_SLOT} |`,
  '',
].join('\n');

test('readme-proofs: each cell links to the right explorer, from the record', () => {
  const out = fillReadme(README, DEP);
  assert.match(out, new RegExp(`\\| \\[\`${A('a')}\`\\]\\(https://sepolia\\.etherscan\\.io/address/${A('a')}\\) \\|`));
  assert.match(out, new RegExp(`https://lasna\\.reactscan\\.net/tx/${H('2')}`));
  assert.match(out, new RegExp(`https://sepolia\\.etherscan\\.io/tx/${H('4')}`));
  assert.doesNotMatch(out, /stale/);
  assert.match(out, /escrows 42 and 43/);
  assert.match(out, /^Each transaction was verified on-chain/m);
});

test('readme-proofs: missing or malformed value gives an empty slot, never a made-up one', () => {
  const cells = proofCells({ daoEscrow: '0x12', proofs: {} });
  assert.equal(cells.SEPOLIA_DAO_ESCROW_ADDRESS, EMPTY_SLOT);
  assert.equal(cells.TX_REACTIVE_LASNA, EMPTY_SLOT);
  assert.equal(cells.DEMO_VIDEO_URL, EMPTY_SLOT);
});

test('readme-proofs: the video only changes with --video, over https', () => {
  assert.ok(fillReadme(README, DEP).includes(`| \`DEMO_VIDEO_URL\` | Video | ${EMPTY_SLOT} |`));
  assert.match(fillReadme(README, DEP, { video: 'https://example.org/v' }), /\| https:\/\/example\.org\/v \|/);
  assert.equal(proofCells(DEP, { video: 'javascript:alert(1)' }).DEMO_VIDEO_URL, EMPTY_SLOT);
});

test('readme-proofs: idempotent', () => {
  const once = fillReadme(README, DEP);
  assert.equal(fillReadme(once, DEP), once);
});

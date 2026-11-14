// Run live per scenario: the Proof link of a live step points to the transaction of the matching escrow
// (never another escrow nor the last global event). Expected hashes read from deployments/testnet.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { proofLink, txUrl } from '../apps/web/src/logic/explorers.js';
import { proofOf, RESPONSE, runLive, S1_ID, S2_ID, TESTNET } from './cockpit-live-helpers.mjs';

const hashesOf = (escrowId) => {
  const e = RESPONSE.data.escrows.find((x) => x.id === escrowId);
  return ['lockTxHash', 'proofTxHash', 'verifyTxHash', 'releaseTxHash', 'refundTxHash']
    .map((k) => e[k]).filter(Boolean).map((h) => h.toLowerCase());
};

test('S1: the Proof links of the lock and of FundsReleased point to the transactions recorded by the proof run', async () => {
  const s1 = proofOf(S1_ID);
  // Hashes change on every replay: check their shape, then that the cockpit links exactly the recorded ones.
  assert.match(s1.lockTx, /^0x[0-9a-fA-F]{64}$/, 'lockTx recorded in deployments/testnet.json');
  assert.match(s1.callbackFundsReleasedTx, /^0x[0-9a-fA-F]{64}$/, 'callbackFundsReleasedTx recorded in deployments/testnet.json');
  const run = await runLive('S1');
  const byId = Object.fromEntries(run.view.map((r) => [r.stepId, r]));
  assert.deepEqual(byId['S1.lock'].proof, {
    txHash: s1.lockTx.toLowerCase(), url: `https://sepolia.etherscan.io/tx/${s1.lockTx.toLowerCase()}`, explorer: 'sepolia',
  });
  assert.deepEqual(byId['S1.release'].proof, {
    txHash: s1.callbackFundsReleasedTx.toLowerCase(),
    url: `https://sepolia.etherscan.io/tx/${s1.callbackFundsReleasedTx.toLowerCase()}`,
    explorer: 'sepolia',
  });
  assert.equal(byId['S1.proof'].proof.url, `https://sepolia.etherscan.io/tx/${s1.originSubmitProofTx.toLowerCase()}`);
  // Escrow 2 is the most recent one in the response: the old "last escrow" tracking would have picked it.
  assert.equal(RESPONSE.data.escrows[0].id, S2_ID);
});

test('S2: Proof links of the lock and of the refund of escrow 2', async () => {
  const s2 = proofOf(S2_ID);
  const run = await runLive('S2');
  const byId = Object.fromEntries(run.view.map((r) => [r.stepId, r]));
  assert.equal(byId['S2.lock'].proof.url, `https://sepolia.etherscan.io/tx/${s2.lockTx.toLowerCase()}`);
  assert.equal(byId['S2.refund'].proof.url, `https://sepolia.etherscan.io/tx/${s2.callbackFundsRefundedTx.toLowerCase()}`);
  assert.equal(byId['S2.deadline'].proof, null, 'a wait without an event has no link');
});

for (const [id, own, other] of [['S1', S1_ID, S2_ID], ['S2', S2_ID, S1_ID]]) {
  test(`${id}: no Proof link contains a hash of escrow ${other}`, async () => {
    const run = await runLive(id);
    const links = run.view.map((r) => r.proof).filter(Boolean);
    assert.ok(links.length >= 2);
    const foreign = hashesOf(other);
    const mine = hashesOf(own);
    for (const link of links) {
      for (const h of foreign) assert.ok(!link.url.includes(h) && link.txHash !== h, `${link.url} contains ${h}`);
      assert.ok(mine.includes(link.txHash), `${link.txHash} belongs to escrow ${own}`);
    }
  });
}

test('a hash on Lasna gives a lasna.reactscan.net URL', () => {
  const lasnaTx = proofOf(S1_ID).reactiveReleaseRequestedTx;
  assert.deepEqual(proofLink({ txHash: lasnaTx, chain: 'lasna' }), {
    txHash: lasnaTx, url: `https://lasna.reactscan.net/tx/${lasnaTx}`, explorer: 'lasna',
  });
  assert.equal(txUrl('lasna', lasnaTx), `https://lasna.reactscan.net/tx/${lasnaTx}`);
  assert.equal(proofLink({ txHash: 'not-a-hash', chain: 'sepolia' }), null);
  assert.equal(proofLink({ txHash: lasnaTx, chain: 'mainnet' }), null);
  assert.equal(proofLink(null), null);
});

test('no subgraph URL in apps/web/src, deployments/testnet.json not copied', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(join(ROOT, 'apps', 'web', 'src'));
  const queryUrl = TESTNET.subgraph.queryUrl;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!text.includes(queryUrl), `${f} contains the subgraph URL`);
    assert.doesNotMatch(text, /api\.studio\.thegraph\.com|gateway\.thegraph\.com/, f);
  }
});

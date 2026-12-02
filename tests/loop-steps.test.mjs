// scripts/loop-steps.mjs: the reactive loop split by step (Sepolia approval → Lasna reaction → Sepolia payment), read
// from recorded transactions only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { collectReleases, renderMarkdown, stepDurations, summarize } from '../scripts/loop-steps.mjs';

const h = (c) => `0x${c.repeat(64)}`;

test('collectReleases: approval, Lasna reaction and payment, from the registry or the recorded snapshot', () => {
  const registry = {
    proofs: { success: { escrowId: 54, originSubmitProofTx: h('1'), reactiveReleaseRequestedTx: h('2'), callbackFundsReleasedTx: h('3') } },
    liveScenarios: {
      P1R: { stages: [
        { escrowId: 40, submitProofTx: h('4'), reactiveTx: h('5') },
        { escrowId: 43, submitProofTx: null, reactiveTx: null }, // refunded: no approval, not a release
        { escrowId: 41, submitProofTx: h('6'), reactiveTx: h('7') }, // payment unknown: skipped
      ] },
    },
  };
  const snap = new Map([['3000040', h('8')]]);
  const r = collectReleases(registry, snap, 3_000_000);
  assert.deepEqual(r.map((x) => [x.run, x.escrowId, x.paymentTx]), [['proofs.success', 54, h('3')], ['P1R', 40, h('8')]]);
  assert.equal(r[1].approvalTx, h('4'));
  assert.equal(r[1].lasnaTx, h('5'));
});

test('stepDurations: measured as is (a Lasna block may be stamped a second before Sepolia), null when unusable', () => {
  assert.deepEqual(stepDurations({ approval: 100, lasna: 101, payment: 112 }), { toLasna: 1, toPayment: 11, total: 12 });
  assert.deepEqual(stepDurations({ approval: 100, lasna: 99, payment: 112 }), { toLasna: -1, toPayment: 13, total: 12 });
  assert.equal(stepDurations({ approval: 100, lasna: null, payment: 112 }), null);
  assert.equal(stepDurations({ approval: 100, lasna: 120, payment: 112 }), null, 'payment before the reaction');
});

test('summary and table: median, p90 and worst per step', () => {
  const measured = [
    { durations: { toLasna: 0, toPayment: 24, total: 24 } },
    { durations: { toLasna: 1, toPayment: 11, total: 12 } },
    { durations: null },
  ];
  const s = summarize(measured);
  assert.equal(s.n, 2);
  assert.equal(s.total.max, 24);
  const md = renderMarkdown(s, { version: 'v3', date: '2026-11-21' });
  assert.match(md, /over 2 releases of the v3 runs/);
  assert.match(md, /\| Approval → Trade paid \| 18 s \| 24 s \| 24 s \|/);
});

test('the live registry yields releases to measure (v3 runs)', () => {
  const registry = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  const snap = JSON.parse(readFileSync(join(ROOT, 'config', 'subgraph-snapshot.json'), 'utf8'));
  const releases = new Map(snap.responses.escrows.escrows.filter((e) => e.releaseTxHash).map((e) => [String(e.escrowId ?? e.id), e.releaseTxHash]));
  const r = collectReleases(registry, releases, 3_000_000);
  assert.ok(r.length >= 6, `${r.length} releases`);
  assert.ok(r.some((x) => x.run === 'P1R'));
});

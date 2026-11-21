// Who moved the money in a recorded run (logic/run-audit.js, 3.4): every payment and refund of a task escrow is traced
// to the Reactive callback (indexed events of the snapshot, refundedBy of the record), never claimed without a source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { closingOf, runAudit } from '../apps/web/src/logic/run-audit.js';
import { runIndexedEscrows } from '../apps/web/src/logic/run-balance.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const DEP = read('deployments/testnet.json');
const SNAP = read('config/subgraph-snapshot.json');

test('P1: each step ends with the Sepolia transaction of the Reactive callback, hash from the indexed events', () => {
  const a = runAudit(DEP, 'P1', SNAP);
  const indexed = runIndexedEscrows(SNAP, DEP);
  DEP.liveScenarios.P1R.stages.forEach((s, i) => {
    const last = a.steps[i].links.at(-1);
    const row = indexed.get(s.escrowId);
    assert.equal(last.actor, 'Reactive', s.stage);
    assert.equal(last.chain, 'sepolia');
    assert.equal(last.hash, s.outcome === 'REFUNDED' ? row.refundTxHash : row.releaseTxHash);
    assert.match(last.role, s.outcome === 'REFUNDED' ? /^Refunded \(Reactive callback\)$/ : /^Paid \(Reactive callback\)$/);
  });
  assert.deepEqual({ tasks: a.origin.tasks, byReactive: a.origin.byReactive, byWallet: a.origin.byWallet, unknown: a.origin.unknown },
    { tasks: 6, byReactive: 6, byWallet: 0, unknown: 0 });
  assert.equal(a.origin.proxy.address, DEP.callbackProxy, 'the proxy is read from the record');
  assert.equal(a.origin.reactive.address, DEP.reactiveContract);
  assert.equal(a.origin.approver.address, DEP.liveScenarios.P1R.wallets.approver);
});

test('without the snapshot nothing is claimed: no closing link, every escrow counted as unknown', () => {
  const a = runAudit(DEP, 'P1');
  assert.ok(a.steps.every((s) => !s.links.some((l) => /callback\)$/.test(l.role) && l.chain === 'sepolia')));
  assert.equal(a.origin.unknown, 6);
  assert.equal(a.origin.byReactive, 0);
});

test('a refund by hand and a fallback claim are named as such, never as Reactive', () => {
  const indexed = runIndexedEscrows(SNAP, DEP);
  const refunded = DEP.liveScenarios.P1R.stages.find((s) => s.outcome === 'REFUNDED');
  assert.equal(closingOf(refunded, indexed).by, 'Reactive');
  assert.equal(closingOf({ ...refunded, refundedBy: 'homeowner' }, indexed).by, 'Homeowner');
  const paid = DEP.liveScenarios.P1R.stages.find((s) => s.outcome === 'RELEASED');
  const fallback = new Map(indexed);
  fallback.set(paid.escrowId, { ...indexed.get(paid.escrowId), releasePath: 'FALLBACK' });
  assert.equal(closingOf(paid, fallback).by, 'Trade');
  // The record and the indexed events disagree: no attribution.
  assert.equal(closingOf({ ...paid, outcome: 'REFUNDED' }, indexed), null);
});

test('P4: the task escrows are released by the Reactive callback recorded on Sepolia', () => {
  const a = runAudit(DEP, 'P4', SNAP);
  assert.equal(a.origin.tasks, DEP.liveScenarios.P4R.stages.filter((s) => s.mode === 'task').length);
  assert.equal(a.origin.byReactive, a.origin.tasks);
});

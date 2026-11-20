// Money balance of a recorded real run (logic/run-balance.js): locked = paid + back to the homeowner + credited + still
// locked, from deployments/testnet.json, cross-checked against the recorded subgraph snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runBalance } from '../apps/web/src/logic/run-balance.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const DEP = read('deployments/testnet.json');
const SNAP = read('config/subgraph-snapshot.json');
const clone = (o) => JSON.parse(JSON.stringify(o));

test('P1R: every unit accounted for, the refunded heating money counted as locked again', () => {
  const b = runBalance(DEP, 'P1', SNAP);
  const stages = DEP.liveScenarios.P1R.stages;
  const total = (outcome) => stages.filter((s) => !outcome || s.outcome === outcome).reduce((a, s) => a + Number(s.amount), 0);
  assert.equal(b.locked, total());
  assert.equal(b.paid, total('RELEASED'));
  assert.equal(b.refunded, total('REFUNDED'));
  assert.equal(b.held, 0);
  assert.equal(b.gap, 0);
  assert.equal(b.relocked, b.locked - Number(DEP.liveScenarios.P1R.budget), 'more locked than the budget = money locked again');
  assert.equal(b.command, 'node scripts/onchain-ledger.mjs --run P1R');
});

test('P1R: matched against the indexed chain events of the snapshot, escrow by escrow', () => {
  const b = runBalance(DEP, 'P1', SNAP);
  assert.equal(b.crossCheck.of, DEP.liveScenarios.P1R.stages.length);
  assert.equal(b.crossCheck.matched, b.crossCheck.of);
  assert.deepEqual(b.crossCheck.mismatches, []);
});

test('a record that disagrees with the indexed events is reported, not hidden', () => {
  const dep = clone(DEP);
  dep.liveScenarios.P1R.stages[0].amount = String(Number(dep.liveScenarios.P1R.stages[0].amount) + 1);
  dep.liveScenarios.P1R.stages[3].outcome = 'RELEASED';
  const b = runBalance(dep, 'P1', SNAP);
  assert.deepEqual(b.crossCheck.mismatches.map((m) => m.field), ['amount', 'outcome']);
  assert.equal(b.crossCheck.matched, b.crossCheck.of - 2);
});

test('P4R: budget = materials bought directly + first locks; streams paid by the second add up', () => {
  const b = runBalance(DEP, 'P4', SNAP);
  const run = DEP.liveScenarios.P4R;
  assert.equal(b.streamCount, run.streams.length);
  assert.equal(b.gap, 0);
  assert.equal(b.held, 0);
  assert.equal(b.bought + b.locked - b.relocked, Number(run.budget));
  assert.equal(b.paid + b.bought, Number(run.budget), 'the whole budget went to the trades and the materials');
  assert.equal(b.crossCheck.of, 0, 'the snapshot does not hold the P4R escrows: nothing claimed as cross-checked');
});

test('a closed stream that does not add up shows a gap', () => {
  const dep = clone(DEP);
  const stopped = dep.liveScenarios.P4R.streams.find((s) => s.events.some((e) => e.kind === 'stopped'));
  stopped.refundedToPayer = String(Number(stopped.refundedToPayer) - 1000);
  assert.equal(runBalance(dep, 'P4', SNAP).gap, 1000);
});

test('an escrow still locked is counted as held, not as a gap; no run, no balance', () => {
  const dep = clone(DEP);
  dep.liveScenarios.P1R.stages[0].outcome = 'LOCKED';
  const b = runBalance(dep, 'P1', null);
  assert.equal(b.held, Number(dep.liveScenarios.P1R.stages[0].amount));
  assert.equal(b.gap, 0);
  assert.equal(b.crossCheck.of, 0);
  assert.equal(runBalance(DEP, 'S1', SNAP), null);
  assert.equal(runBalance({}, 'P1', SNAP), null);
});

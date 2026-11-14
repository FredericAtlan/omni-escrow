// Run live per scenario: the Expected column stays the expected state of the scenario / fixture,
// identical in Simulate and in Run live; only the Actual column comes from the subgraph (filtered on the scenario escrow).
import test from 'node:test';
import assert from 'node:assert/strict';
import { stepViewRows } from '../apps/web/src/logic/scenario-view.js';
import { RESPONSE, runLive, S1_ID, S2_ID, simulateRows } from './cockpit-live-helpers.mjs';

const escrowOnly = (id, keep = null) => {
  const copy = structuredClone(RESPONSE);
  copy.data.escrows = copy.data.escrows.filter((e) => e.id === id).map((e) => (keep ? keep(e) : e));
  return copy;
};
const EMPTY = { data: { escrows: [] } };
// Partial response: only the lock is indexed (no proof, no closing).
const lockOnly = (e) => ({
  ...e, status: 'LOCKED', proofHash: null, proofTxHash: null, verifyTxHash: null, releaseTxHash: null, refundTxHash: null,
  releasePath: null, releasedAmount: null, verifiedAt: null, closedAt: null,
});
const PARTIAL = { S1: escrowOnly(S1_ID, lockOnly), S2: escrowOnly(S2_ID, lockOnly) };

const expectedColumn = (view) => view.map((r) => ({ stepId: r.stepId, expected: r.expected }));

for (const id of ['S1', 'S2']) {
  test(`${id}: Expected in Run live strictly equal to Expected in Simulate (full, empty, partial response)`, async () => {
    const sim = expectedColumn(stepViewRows(simulateRows(id), { mode: 'simulate' }));
    assert.ok(sim.length > 0);
    for (const r of sim) {
      assert.ok(r.expected.code !== null, `${r.stepId}: expected state`);
      assert.ok(r.expected.observation, `${r.stepId}: fixture observation`);
    }
    for (const [label, payload] of [['full', RESPONSE], ['empty', EMPTY], ['partial', PARTIAL[id]]]) {
      const run = await runLive(id, payload);
      assert.deepEqual(expectedColumn(run.view), sim, `${id} ${label} response`);
    }
  });
}

test('S1 in Run live: Actual reflects the filtered subgraph events (escrow 1), never the fixture', async () => {
  const run = await runLive('S1');
  const byId = Object.fromEntries(run.view.map((r) => [r.stepId, r]));
  assert.deepEqual(
    run.view.map((r) => r.actual && r.actual.event),
    ['FundsLocked', 'MilestoneVerified', 'FundsReleased'],
  );
  const s1 = RESPONSE.data.escrows.find((e) => e.id === S1_ID);
  assert.equal(byId['S1.lock'].actual.txHash, s1.lockTxHash);
  assert.equal(byId['S1.proof'].actual.txHash, s1.proofTxHash);
  assert.equal(byId['S1.release'].actual.txHash, s1.releaseTxHash);
  for (const r of run.view) {
    assert.equal(r.actual.escrowId, S1_ID);
    assert.notDeepEqual(r.actual, r.expected.observation, `${r.stepId}: Actual is not a copy of Expected`);
    assert.notEqual(r.actual.txHash, r.expected.observation.txHash, `${r.stepId}: subgraph hash, not the fixture one`);
  }
  assert.deepEqual(run.rows.map((r) => r.status), ['matched', 'matched', 'matched']);
});

test('S2 in Run live: lock and refund of escrow 2', async () => {
  const run = await runLive('S2');
  const s2 = RESPONSE.data.escrows.find((e) => e.id === S2_ID);
  const byId = Object.fromEntries(run.view.map((r) => [r.stepId, r]));
  assert.equal(byId['S2.lock'].actual.txHash, s2.lockTxHash);
  assert.equal(byId['S2.refund'].actual.txHash, s2.refundTxHash);
  for (const r of run.view) assert.equal(r.actual.escrowId, S2_ID);
});

for (const id of ['S1', 'S2']) {
  test(`${id}: a step missing from the subgraph has a null Actual (empty or partial response), never the Expected`, async () => {
    const empty = await runLive(id, EMPTY);
    for (const r of empty.view) {
      assert.equal(r.actual, null, `${r.stepId} empty`);
      assert.equal(r.proof, null);
    }
    for (const row of empty.rows) assert.notEqual(row.status, 'matched');
    const partial = await runLive(id, PARTIAL[id]);
    const [lock, ...rest] = partial.view;
    assert.equal(lock.actual.event, 'FundsLocked');
    const closing = rest[rest.length - 1];
    assert.equal(closing.actual, null, `${closing.stepId}: not indexed → null`);
    assert.equal(partial.rows[partial.rows.length - 1].status, 'pending');
  });
}

test('view model after "Continue in Simulate": Live Actual kept, no Proof link', async () => {
  const { rows, view } = await runLive('S1');
  const back = stepViewRows(rows, { mode: 'simulate' });
  assert.equal(back.length, view.length);
  back.forEach((r, i) => {
    assert.deepEqual(r.actual, view[i].actual, `${r.stepId}: Live cell already received is kept`);
    assert.equal(r.proof, null, `${r.stepId}: no explorer link outside Run live`);
  });
  assert.ok(view.some((r) => r.proof !== null), 'at least one Proof link in Run live');
});

test('in Simulate, the Actual column of the view model stays empty (never simulated data)', () => {
  for (const r of stepViewRows(simulateRows('S1'), { mode: 'simulate' })) {
    assert.equal(r.actual, null);
    assert.equal(r.proof, null);
  }
});

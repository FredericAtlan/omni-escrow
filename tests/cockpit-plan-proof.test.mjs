// Steps and Proof levels of P1 in Real run (logic/plan-proof.js), from a subgraph answer of the
// escrows #165 to #169 shaped like the live subgraph (tests/cockpit-plan-live-p1.mjs, no invented address).
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { txUrl } from '../apps/web/src/logic/explorers.js';
import { createPlanLiveSource, planEscrows } from '../apps/web/src/logic/plan.js';
import { planProofRows, planStepsRows } from '../apps/web/src/logic/plan-proof.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { COPY } from '../apps/web/src/copy/en.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';
import { P1_IDS, P1_REACTIVE, p1LiveResponse } from './cockpit-plan-live-p1.mjs';
import { read } from './cockpit-scenario-helpers.mjs';

async function liveEscrows() {
  const { fetch } = countingFetch(p1LiveResponse());
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: () => () => {} });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return planEscrows(got, P1_IDS);
}

test('Steps of P1 in Real run: 5 rows Expected / Actual, "5 of 5 steps matched" for the reference outcome', async () => {
  const escrows = await liveEscrows();
  const steps = planStepsRows(PLAN_P1, escrows);
  assert.equal(steps.rows.length, 5);
  assert.deepEqual(steps.rows.map((r) => r.expected), ['RELEASED', 'RELEASED', 'RELEASED', 'REFUNDED', 'RELEASED']);
  assert.deepEqual(steps.rows.map((r) => r.actual), ['RELEASED', 'RELEASED', 'RELEASED', 'REFUNDED', 'RELEASED']);
  assert.deepEqual(steps.rows.map((r) => r.escrowId), P1_IDS);
  assert.deepEqual(steps.rows.map((r) => r.label), ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']);
  assert.equal(steps.matched, 5);
  assert.equal(steps.total, 5);
  assert.equal(steps.text, '5 of 5 steps matched');
  assert.equal(COPY['plan.steps.matched'], '{n} of {m} steps matched');

  // A gap is injected: the heating step paid instead of refunded, the last step still locked.
  const off = escrows.map((e, i) => (i === 3 ? { ...e, state: STATE.RELEASED } : i === 4 ? { ...e, state: STATE.LOCKED } : e));
  const worse = planStepsRows(PLAN_P1, off);
  assert.equal(worse.matched, 3);
  assert.equal(worse.text, '3 of 5 steps matched');
  assert.equal(worse.rows[3].matched, false);
  // Nothing read yet: no match, never an invented one.
  assert.equal(planStepsRows(PLAN_P1, []).matched, 0);
});

test('Proof of P1: lock, approval, payment or refund on Sepolia and the Reactive callback on Lasna; links from explorers.js only', async () => {
  const escrows = await liveEscrows();
  const response = p1LiveResponse().data.escrows;
  const rows = planProofRows(PLAN_P1, escrows, { reactive: P1_REACTIVE });
  for (const [i, id] of P1_IDS.entries()) {
    const mine = rows.filter((r) => r.escrowId === id);
    const kinds = mine.map((r) => r.kind);
    const refunded = response[i].status === 'REFUNDED';
    assert.deepEqual(kinds, refunded ? ['lock', 'refund', 'reactive'] : ['lock', 'proof', 'release', 'reactive'], `#${id}`);
    assert.equal(mine.find((r) => r.kind === 'lock').hash, response[i].lockTxHash);
    if (refunded) assert.equal(mine.find((r) => r.kind === 'refund').hash, response[i].refundTxHash);
    else assert.equal(mine.find((r) => r.kind === 'release').hash, response[i].releaseTxHash);
  }
  for (const r of rows) {
    if (r.hash === null) {
      assert.equal(r.url, null, 'no hash, no link');
      continue;
    }
    assert.ok(r.url.startsWith('https://sepolia.etherscan.io/') || r.url.startsWith('https://lasna.reactscan.net/'), r.url);
    assert.equal(r.url, txUrl(r.chain, r.hash), 'built by logic/explorers.js');
  }
  // The subgraph does not index Lasna: the decision row of each escrow reads the deployment record instead.
  const decisions = rows.filter((r) => r.kind === 'reactive');
  assert.equal(decisions.length, 5);
  assert.ok(decisions.every((r) => r.chain === 'lasna' && r.url.startsWith('https://lasna.reactscan.net/')));
  assert.equal(COPY['plan.proof.kind.reactive'], 'Reactive decision on Lasna');

  // A Lasna transaction carried by the subgraph for an escrow → its lasna.reactscan.net link.
  const lasnaHash = `0x${'ab'.repeat(32)}`;
  const withLasna = escrows.map((e, i) => (i === 0 ? { ...e, events: [...e.events, { name: 'FundsReleased', txHash: lasnaHash, chain: 'lasna', timestamp: 1 }] } : e));
  const cb = planProofRows(PLAN_P1, withLasna, { reactive: P1_REACTIVE }).find((r) => r.escrowId === P1_IDS[0] && r.kind === 'reactive');
  assert.equal(cb.url, `https://lasna.reactscan.net/tx/${lasnaHash}`);

  const code = read('apps', 'web', 'src', 'logic', 'plan-proof.js');
  assert.doesNotMatch(code, /https?:\/\//, 'no URL written outside logic/explorers.js');
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  assert.match(screen, /planStepsRows\(plan, fullEscrows\)/);
  assert.match(screen, /planProofRows\(plan, fullEscrows\)/);
  assert.match(screen, /<PlanStepCard\b/, 'the cards and their Proof link stay');
});

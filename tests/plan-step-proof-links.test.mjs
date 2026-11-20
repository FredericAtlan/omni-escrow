// Step card of the Pool project: the heating step, re-locked for another trade, shows one Proof link per escrow
// ('Proof · refund (#217)' then 'Proof · paid (#219)'); every other step keeps a single one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planEscrows, planEscrowsFromFixture, planView } from '../apps/web/src/logic/plan.js';
import { stageProofLinks } from '../apps/web/src/logic/plan-proof.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { t } from '../apps/web/src/copy/en.js';
import { AT, IDS, liveEvents, NOT_RECORDED, RUN, STAGES } from './cockpit-p1r-helpers.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('../packages/subgraph/mock/fixtures/p1.json', import.meta.url), 'utf8'));
const HEATING = PLAN_P1.steps.findIndex((s) => s.key === 'filtration-heating');
const read = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');
const ETHERSCAN_TX = 'https://sepolia.etherscan.io/tx/';

const realView = async () => planView(PLAN_P1, planEscrows(await liveEvents(), IDS, { stages: STAGES }), AT.end);
const simView = () => {
  const end = Math.max(...FIXTURE.events.map((e) => e.timestamp));
  return planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE), end);
};

test('Real run: the heating step has two links, refund #217 then paid #219, to two Sepolia transactions', async () => {
  const links = stageProofLinks((await realView()).steps[HEATING], { mode: 'live' });
  assert.equal(links.length, 2);
  assert.deepEqual(links.map((l) => [l.kind, l.escrowId]), [['refund', 217], ['paid', 219]]);
  assert.notEqual(links[0].href, links[1].href);
  for (const l of links) {
    assert.equal(l.simulated, false);
    assert.equal(l.href, `${ETHERSCAN_TX}${l.txHash}`);
  }
  // Paid: the approval of the New heating installer, as recorded in deployments/testnet.json.
  const paid = RUN.stages.find((s) => s.escrowId === 219);
  assert.equal(links[1].txHash, paid.submitProofTx);
  // Refund: the FundsRefunded transaction indexed by the subgraph (the recorded run keeps the Lasna callback only).
  const refunded = RUN.stages.find((s) => s.escrowId === 217);
  assert.ok(!('refundTx' in refunded) && NOT_RECORDED.refundTxHash, 'refund hash served by the subgraph');
  assert.notEqual(links[0].txHash, refunded.reactiveTx, 'the refund link is the Sepolia refund, not the Lasna callback');
  assert.deepEqual(links.map((l) => l.label), ['Proof · refund (#217)', 'Proof · paid (#219)']);
});

test('the card shows the two labelled links instead of the single Proof button', async () => {
  assert.equal(t('plan.card.proofRefund', { id: 217 }), 'Proof · refund (#217)');
  assert.equal(t('plan.card.proofPaid', { id: 219 }), 'Proof · paid (#219)');
  const card = read('components/PlanStepCard.jsx');
  assert.match(card, /stageProofLinks\(step, \{ mode: live \? 'live' : 'sim' \}\)/);
  assert.match(card, /proofLinks\.length > 1 && \(/);
  assert.match(card, /<a href=\{l\.href\}[^>]*>\{l\.label\}/);
  // The generic toggle (and, in the real run's three columns, the pills) only for a step with a single escrow; the toggle
  // only outside the three columns (20/11: there the transactions are pills) and once the step is locked.
  assert.match(card, /\{!auditHref && proofLinks\.length <= 1 && status && \(\s*<button[^>]*plan-card-proof/);
  assert.match(card, /\{auditHref && proofLinks\.length <= 1 && <TxPills /);
  const links = stageProofLinks((await realView()).steps[HEATING], { mode: 'live' });
  assert.equal(new Set(links.map((l) => l.href)).size, 2);
  assert.ok(links.every((l) => l.label !== t('plan.card.proof')));
});

test('Simulate: two links from the fixture transactions, marked Simulated, without any explorer URL', () => {
  const step = simView().steps[HEATING];
  const links = stageProofLinks(step, { mode: 'sim' });
  assert.equal(links.length, 2);
  assert.deepEqual(links.map((l) => l.kind), ['refund', 'paid']);
  assert.deepEqual(links.map((l) => String(l.escrowId)), [...step.escrows]);
  const ofEscrow = (id, name) => FIXTURE.events.find((e) => String(e.args?.escrowId ?? e.escrowId) === String(id) && e.event === name);
  assert.equal(links[0].txHash, ofEscrow(links[0].escrowId, 'FundsRefunded').txHash);
  assert.equal(links[1].txHash, ofEscrow(links[1].escrowId, 'MilestoneVerified').txHash);
  assert.notEqual(links[0].txHash, links[1].txHash);
  for (const l of links) {
    assert.equal(l.simulated, true);
    assert.equal(l.href, null);
  }
  assert.equal(links[0].label, `Proof · refund (#${links[0].escrowId}) · Simulated`);
  assert.equal(t('proof.simulated'), 'Simulated');
  assert.match(read('components/PlanStepCard.jsx'), /<span className=\{l\.simulated \? 'proof-sim' : undefined\}[^>]*>\{l\.label\}<\/span>/);
});

test('steps with a single escrow keep exactly one Proof link, in Real run and in Simulate', async () => {
  const real = await realView();
  const sim = simView();
  for (const i of PLAN_P1.steps.keys()) {
    if (i === HEATING) continue;
    const live = stageProofLinks(real.steps[i], { mode: 'live' });
    assert.equal(live.length, 1, `${PLAN_P1.steps[i].key} live`);
    assert.equal(live[0].kind, 'paid');
    assert.match(live[0].href, /^https:\/\/sepolia\.etherscan\.io\/tx\/0x[0-9a-f]{64}$/);
    const simulated = stageProofLinks(sim.steps[i], { mode: 'sim' });
    assert.equal(simulated.length, 1, `${PLAN_P1.steps[i].key} sim`);
    assert.equal(simulated[0].href, null);
  }
});

test('new strings are English and the web sources carry no 40-hex address', () => {
  for (const k of ['plan.card.proofRefund', 'plan.card.proofPaid', 'plan.card.proofLinks.aria']) {
    assert.doesNotMatch(t(k, { id: 1, step: 'Deposit' }), /[àâçéèêëîïôûùüÿœ]/i);
  }
  for (const f of ['components/PlanStepCard.jsx', 'components/PlanSummary.jsx', 'logic/plan-proof.js']) {
    assert.doesNotMatch(read(f), /0x[0-9a-fA-F]{40}\b/);
  }
});

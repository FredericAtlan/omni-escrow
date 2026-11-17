// Step card of the Pool project: one Proof link per escrow of a step, built by logic/plan-proof.js stageProofLinks.
// The heating step (refunded by the cron, then re-locked for the New heating installer) has two distinct links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planEscrows, planEscrowsFromFixture, planView } from '../apps/web/src/logic/plan.js';
import { stageProofLinks } from '../apps/web/src/logic/plan-proof.js';
import { proofLink } from '../apps/web/src/logic/explorers.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { t } from '../apps/web/src/copy/en.js';
import { AT, IDS, liveEvents, STAGES } from './cockpit-p1r-helpers.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('../packages/subgraph/mock/fixtures/p1.json', import.meta.url), 'utf8'));
const HEATING = PLAN_P1.steps.findIndex((s) => s.key === 'filtration-heating');
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const realView = async () => planView(PLAN_P1, planEscrows(await liveEvents(), IDS, { stages: STAGES }), AT.end);
const simView = () => planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE), Math.max(...FIXTURE.events.map((e) => e.timestamp)));

test('Real run: heating step gives refund #183 then paid #185, two distinct Sepolia explorer links', async () => {
  const step = (await realView()).steps[HEATING];
  const links = stageProofLinks(step, { mode: 'live' });
  assert.equal(links.length, 2);
  assert.deepEqual(links.map(({ escrowId, kind, label }) => ({ escrowId, kind, label })), [
    { escrowId: 183, kind: 'refund', label: 'Proof · refund (#183)' },
    { escrowId: 185, kind: 'paid', label: 'Proof · paid (#185)' },
  ]);
  const origin = new URL(proofLink({ txHash: links[0].txHash, chain: 'sepolia' }).url).origin;
  assert.equal(origin, 'https://sepolia.etherscan.io');
  for (const l of links) {
    assert.ok(l.href);
    assert.ok(l.href.startsWith(`${origin}/tx/`));
    assert.equal(l.simulated, false);
  }
  assert.notEqual(links[0].href, links[1].href);
});

test('Real run: #183 links its FundsRefunded transaction, #185 its approval or payment', async () => {
  const step = (await realView()).steps[HEATING];
  const [refund, paid] = stageProofLinks(step, { mode: 'live' });
  const txsOf = (id) => step.history.find((h) => Number(h.escrowId) === id).txs;
  const refundTx = txsOf(183).find((x) => x.name === 'FundsRefunded').txHash;
  assert.equal(refund.txHash, refundTx);
  assert.equal(refund.href, proofLink({ txHash: refundTx, chain: 'sepolia' }).url);
  const paidHashes = txsOf(185).filter((x) => x.name === 'MilestoneVerified' || x.name === 'FundsReleased').map((x) => x.txHash);
  assert.ok(paidHashes.includes(paid.txHash));
  assert.equal(paid.href, proofLink({ txHash: paid.txHash, chain: 'sepolia' }).url);
});

test('Simulate: two distinct fixture transactions, simulated, label marked Simulated, no explorer', () => {
  const step = simView().steps[HEATING];
  const links = stageProofLinks(step, { mode: 'sim' });
  assert.equal(links.length, 2);
  // Escrow ids of the fixture, in the order of the step chain (refunded escrow, then its replacement).
  const fixtureIds = PLAN_P1.fixtureEscrowIds.map(Number);
  assert.deepEqual(links.map((l) => l.escrowId), step.escrows.map(Number));
  // The fixture: escrow 4 (Heating installer, refunded by the cron), escrow 6 (New heating installer, paid).
  assert.deepEqual(links.map((l) => l.escrowId), [4, 6]);
  for (const l of links) {
    assert.ok(fixtureIds.includes(l.escrowId));
    assert.ok(FIXTURE.events.some((e) => Number(e.args?.escrowId) === l.escrowId && e.txHash === l.txHash));
    assert.ok(l.label.includes(`#${l.escrowId}`));
  }
  assert.notEqual(links[0].txHash, links[1].txHash);
  const fixtureHashes = new Set(FIXTURE.events.map((e) => e.txHash));
  for (const l of links) {
    assert.equal(l.simulated, true);
    assert.equal(l.href, null);
    assert.ok(l.label.includes(t('proof.simulated')));
    assert.ok(fixtureHashes.has(l.txHash));
  }
  assert.deepEqual(links.map((l) => l.kind), ['refund', 'paid']);
});

test('single-escrow steps keep exactly one Proof link; an open escrow is of kind proof', async () => {
  const real = await realView();
  const sim = simView();
  for (const i of PLAN_P1.steps.keys()) {
    if (i === HEATING) continue;
    const kind = PLAN_P1.steps[i].expected === 'REFUNDED' ? 'refund' : 'paid';
    const r = stageProofLinks(real.steps[i], { mode: 'live' });
    const s = stageProofLinks(sim.steps[i], { mode: 'sim' });
    assert.equal(r.length, 1);
    assert.equal(s.length, 1);
    assert.equal(r[0].kind, kind);
    assert.equal(s[0].kind, kind);
    assert.equal(r[0].escrowId, Number(real.steps[i].escrowId));
    assert.ok(r[0].href);
  }
  const open = stageProofLinks({ escrowId: '7', state: STATE.VERIFIED, txs: [] }, { mode: 'live' });
  assert.deepEqual(open.map((l) => [l.kind, l.href]), [['proof', null]]);
});

test('card renders one link per escrow with the label from the logic; copy is English', () => {
  const card = read('apps/web/src/components/PlanStepCard.jsx');
  assert.match(card, /proofLinks\.map\(\(l\) =>/);
  assert.match(card, /\{l\.label\}/);
  for (const k of ['plan.card.proofOpen', 'plan.card.proofSimulated']) {
    assert.doesNotMatch(t(k, { id: 1, label: 'x', marker: 'Simulated' }), /[àâçéèêëîïôûùüÿœ]/i);
  }
  assert.doesNotMatch(card, /0x[0-9a-fA-F]{40}\b/);
  assert.doesNotMatch(read('apps/web/src/logic/plan-proof.js'), /0x[0-9a-fA-F]{40}\b|https?:\/\//);
});

// Pool project with the heating step re-assigned: six escrows for five steps. The first heating escrow is refunded by
// the cron, the homeowner re-locks the same amount for the New heating installer, who is approved and paid.
// Real run: escrows of deployments/testnet.json liveScenarios.P1R, served by a simulated subgraph answer that carries
// the hashes kept by the recorded run (tests/cockpit-p1r-helpers.mjs). Simulate: the typed fixture p1.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { liveRunStages } from '../apps/web/src/logic/live-scenarios.js';
import {
  heroStats, planBalance, planEscrows, planEscrowsFromFixture, planView, STEP_STATUS,
} from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { buildPlanGraph } from '../apps/web/src/logic/plan-graph.js';
import { stepHistoryText, stepProofGroups } from '../apps/web/src/logic/plan.js';
import { buildRelockPlan, relockOffer } from '../apps/web/src/logic/plan-builder.js';
import { POOL_PRESET, presetToForm } from '../apps/web/src/logic/plan-preset.js';
import { proofLink } from '../apps/web/src/logic/explorers.js';
import { readToken } from '../apps/web/src/logic/token-amount.js';
import { planProofRows, planStepsRows } from '../apps/web/src/logic/plan-proof.js';
import { formatTokenAmount } from '../apps/web/src/logic/token-amount.js';
import { t } from '../apps/web/src/copy/en.js';
import { AT, DEPLOYMENT, IDS, liveEvents, NOT_RECORDED, RUN, STAGES } from './cockpit-p1r-helpers.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('../packages/subgraph/mock/fixtures/p1.json', import.meta.url), 'utf8'));
const HEATING = PLAN_P1.steps.findIndex((s) => s.key === 'filtration-heating');
const FIRST = String(RUN.stages.find((s) => s.trade === 'Heating installer').escrowId);
const SECOND = String(RUN.stages.find((s) => s.replaces !== undefined).escrowId);

const liveAt = (events, at = null) => planView(PLAN_P1, planEscrows(events, IDS, { until: at, stages: STAGES }), at ?? AT.end);

test('the recorded run gives the stage facts: the second heating escrow replaces the first, refund by the cron', () => {
  assert.deepEqual([...IDS], ['214', '215', '216', '217', '219', '218']);
  assert.equal(FIRST, '217');
  assert.equal(SECOND, '219');
  assert.equal(STAGES[SECOND].replaces, FIRST);
  assert.equal(STAGES[SECOND].trade, 'new-heating-installer');
  assert.equal(STAGES[FIRST].refundedBy, 'cron');
  assert.equal(t(`plan.trade.${STAGES[SECOND].trade}`), 'New heating installer');
  assert.equal(liveRunStages(DEPLOYMENT, ['214', '215']), null, 'no recorded run with these escrows');
});

test('Real run: five steps, six escrows; the heating step is LOCKED, then REFUNDED by the cron, then re-locked and PAID', async () => {
  const events = await liveEvents();
  const full = liveAt(events);
  assert.equal(full.steps.length, 5);
  assert.equal(full.steps.flatMap((s) => s.escrows).length, 6);

  const before = liveAt(events, AT.beforeRefund).steps[HEATING];
  assert.equal(before.state, STATE.LOCKED);
  assert.equal(before.current, FIRST);
  assert.equal(before.status, STEP_STATUS.DEADLINE_PASSED, 'still locked, its deadline is over');

  const refunded = liveAt(events, AT.afterRefund).steps[HEATING];
  assert.equal(refunded.status, STEP_STATUS.REFUNDED);
  assert.deepEqual(refunded.history.map((h) => [h.escrowId, h.state, h.refundedBy]), [[FIRST, STATE.REFUNDED, 'cron']]);

  const relocked = liveAt(events, AT.relocked).steps[HEATING];
  assert.equal(relocked.current, SECOND);
  assert.equal(relocked.state, STATE.LOCKED);
  assert.equal(relocked.history[0].state, STATE.REFUNDED);
  assert.equal(relocked.history[0].refundedBy, 'cron');

  const paid = liveAt(events, AT.paid).steps[HEATING];
  assert.equal(paid.state, STATE.RELEASED);
  assert.equal(paid.status, STEP_STATUS.PAID);
  assert.equal(paid.current, SECOND);
  assert.equal(paid.trade, 'new-heating-installer');
  assert.deepEqual(paid.history.map((h) => h.escrowId), [FIRST, SECOND]);
  assert.equal(paid.history[1].replaces, FIRST);
});

test('Simulate: the fixture holds six escrows for five steps, with the same re-assignment', () => {
  const records = planEscrowsFromFixture(PLAN_P1, FIXTURE);
  assert.equal(records.length, 6);
  const end = Math.max(...FIXTURE.events.map((e) => e.timestamp));
  const view = planView(PLAN_P1, records, end);
  assert.equal(view.steps.length, 5);
  const step = view.steps[HEATING];
  assert.deepEqual([...step.escrows], ['4', '6']);
  assert.equal(step.status, STEP_STATUS.PAID);
  assert.equal(step.history[0].refundedBy, 'cron');
  const refundAt = FIXTURE.events.find((e) => e.event === 'FundsRefunded').timestamp;
  const at = (sec) => planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE, { until: sec }), sec).steps[HEATING];
  assert.equal(at(refundAt - 1).state, STATE.LOCKED);
  assert.equal(at(refundAt).status, STEP_STATUS.REFUNDED);
  assert.equal(at(refundAt).current, '4');
  // Amounts follow the shares of the story (15 % of the budget, re-locked for the same amount).
  assert.equal(step.history[0].amount, step.history[1].amount);
  assert.equal(planBalance(view).relocks, 1);
});

test('balance of the Real run: 1 test USDC paid (0.15 to the New heating installer), 0.15 returned then re-locked, 5 approvals', async () => {
  const view = liveAt(await liveEvents());
  const b = planBalance(view);
  const released = RUN.stages.filter((s) => s.outcome === 'RELEASED').reduce((a, s) => a + BigInt(s.amount), 0n);
  const refunded = RUN.stages.filter((s) => s.outcome === 'REFUNDED').reduce((a, s) => a + BigInt(s.amount), 0n);
  assert.equal(b.paidToTrades, released);
  assert.equal(b.paidToTrades, 1000000n);
  assert.equal(b.paidByTrade['new-heating-installer'], 150000n);
  assert.equal(b.returnedToYou, refunded);
  assert.equal(b.returnedToYou, 150000n);
  assert.equal(b.relocked, 150000n);
  assert.equal(b.approvals, 5);
  assert.equal(b.relocks, 1);
  assert.equal(formatTokenAmount(b.paidToTrades), '1 test USDC');
  assert.equal(formatTokenAmount(b.paidByTrade['new-heating-installer']), '0.15 test USDC');
  assert.equal(b.text, '5 approvals · 1 re-lock · nothing else to do');
  const hero = heroStats(view, { live: true });
  assert.equal(hero.find((h) => h.key === 'ownerActions').text, '5 approvals · 1 re-lock · nothing else to do');
});

test('graph of the Real run: New heating installer node linked to the second heating escrow, the first stays REFUNDED', async () => {
  const graph = buildPlanGraph(PLAN_P1, await liveEvents(), null, { escrowIds: [...IDS], stages: STAGES });
  const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
  assert.equal(byId['artisan-new-heating'].data.label, 'New heating installer');
  assert.equal(byId[`escrow-${FIRST}`].data.state, STATE.REFUNDED);
  assert.equal(byId[`escrow-${SECOND}`].data.state, STATE.RELEASED);
  assert.equal(byId[`escrow-${SECOND}`].data.role, 'New heating installer');
  const link = graph.edges.find((e) => e.source === `escrow-${SECOND}` && e.target === 'artisan-new-heating');
  assert.ok(link, 'edge to the New heating installer');
  assert.equal(link.data.done, true);
  assert.ok(!graph.edges.some((e) => e.source === `escrow-${FIRST}` && e.target === 'artisan-new-heating'));
  assert.equal(graph.nodes.filter((n) => n.id.startsWith('escrow-')).length, 6);
});

test('card of the heating step: history sentence and one Proof group per escrow, with the Lasna callback', async () => {
  const step = liveAt(await liveEvents()).steps[HEATING];
  assert.equal(stepHistoryText(step), 'Refunded by the cron → re-locked for the New heating installer → Paid');
  const groups = stepProofGroups(step, { live: true });
  assert.deepEqual(groups.map((g) => g.escrowId), [FIRST, SECOND]);
  for (const g of groups) {
    const recorded = RUN.stages.find((s) => String(s.escrowId) === g.escrowId);
    const names = g.links.map((l) => l.name);
    assert.ok(names.includes('FundsLocked'), g.escrowId);
    assert.ok(names.includes(recorded.outcome === 'REFUNDED' ? 'FundsRefunded' : 'FundsReleased'), g.escrowId);
    const callback = g.links.find((l) => l.name === 'ReactiveCallback');
    assert.equal(callback.txHash, recorded.reactiveTx);
    assert.equal(callback.url, proofLink({ txHash: recorded.reactiveTx, chain: 'lasna' }).url);
    assert.match(callback.url, /^https:\/\/lasna\.reactscan\.net\//);
    for (const l of g.links.filter((x) => x.name !== 'ReactiveCallback')) assert.match(l.url, /^https:\/\/sepolia\.etherscan\.io\//);
  }
  const card = readFileSync(new URL('../apps/web/src/components/PlanStepCard.jsx', import.meta.url), 'utf8');
  assert.match(card, /stepHistoryText\(step\)/);
  assert.match(card, /stepProofGroups\(step/);
  const single = liveAt(await liveEvents()).steps[0];
  assert.equal(stepHistoryText(single), null);
  assert.equal(stepProofGroups(single, { live: true }).length, 1);
});

test('Re-lock for another trade: one step, same label, the refunded amount, the trade address left empty', () => {
  const plan = buildRelockPlan({ stageLabel: 'Filtration, pump & heating', refundedAmount: 150000n, trade: '', decimals: readToken().decimals });
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].label, 'Filtration, pump & heating');
  assert.equal(plan.steps[0].amount, '0.15');
  assert.equal(plan.steps[0].trade, '');
  assert.equal(t('plan.yours.relock'), 'Re-lock for another trade');
});

test('Your wallet on P1: the pre-filled form keeps five steps; a refunded step offers the re-lock, prepared on the click only', async () => {
  // A simulated wallet that logs every request.
  const calls = [];
  const provider = { request: async (a) => { calls.push(a.method); return null; } };
  const me = `0x${'ab'.repeat(20)}`;
  const form = presetToForm(POOL_PRESET, { visitorAddress: me, now: 0 });
  assert.equal(form.steps.length, 5);
  assert.deepEqual(form.steps.map((s) => s.label), ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']);

  // Tracking page of the visitor's plan: the heating step refunded by the cron, the others paid.
  const view = liveAt(await liveEvents(), AT.afterRefund);
  const steps = view.steps.map((s) => ({ ...s, label: t(s.labelKey) }));
  const offers = steps.map((s) => relockOffer(s, { decimals: readToken().decimals, approver: me }));
  assert.deepEqual(offers.map((o) => o !== null), steps.map((s) => s.status === STEP_STATUS.REFUNDED));
  const offer = offers[HEATING];
  assert.ok(offer, 'the refunded heating step offers the re-lock');
  assert.equal(t(offer.labelKey), 'Re-lock for another trade');
  assert.deepEqual(calls, [], 'nothing reaches the wallet before the click');

  // The click: the one-step plan opens in the form; still nothing sent (the form needs 'Lock the plan').
  const plan = offer.prepare();
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].label, 'Filtration, pump & heating');
  assert.equal(plan.steps[0].amount, '0.15');
  assert.equal(plan.steps[0].trade, '');
  assert.equal(plan.approver, me);
  assert.deepEqual(calls, [], 'preparing the re-lock sends nothing');
  assert.equal(relockOffer({ ...steps[0], status: STEP_STATUS.PAID }), null);

  // The tracking page wires the offer to a click handler only.
  const screen = readFileSync(new URL('../apps/web/src/components/PlanScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /relockOffer\(s, /);
  assert.match(screen, /onClick=\{\(\) => setRelock\(offer\.prepare\(\)\)\}/);
});

test('Steps / Proof carry the hashes kept by the recorded run; the others are reported as not recorded', async (ctx) => {
  const records = planEscrows(await liveEvents(), IDS, { stages: STAGES });
  const proof = planProofRows(PLAN_P1, records, { reactive: new Map() });
  const missing = [];
  for (const stage of RUN.stages) {
    const mine = proof.filter((r) => r.escrowId === String(stage.escrowId));
    const lock = mine.find((r) => r.kind === 'lock');
    assert.equal(lock.hash, stage.lockTx, `lock of #${stage.escrowId} as recorded`);
    assert.equal(lock.url, proofLink({ txHash: stage.lockTx, chain: 'sepolia' }).url);
    if (stage.outcome === 'RELEASED') {
      const p = mine.find((r) => r.kind === 'proof');
      assert.equal(p.hash, stage.submitProofTx, `proof of #${stage.escrowId} as recorded`);
      assert.equal(p.url, proofLink({ txHash: stage.submitProofTx, chain: 'sepolia' }).url);
    }
    assert.equal(mine.find((r) => r.kind === 'reactive').hash, stage.reactiveTx);
    for (const field of ['releaseTx', 'refundTx']) if (!(field in stage)) missing.push(`#${stage.escrowId}.${field}`);
  }
  // The recorded run does not keep the Sepolia release / refund transactions: said, never presented as recorded.
  assert.ok(missing.length > 0);
  assert.ok(NOT_RECORDED.releaseTxHash && NOT_RECORDED.refundTxHash);
  const recorded = new Set(RUN.stages.flatMap((s) => [s.lockTx, s.submitProofTx, s.reactiveTx, s.releaseTx, s.refundTx]).filter(Boolean));
  for (const r of proof.filter((x) => x.kind === 'release' || x.kind === 'refund')) {
    const stage = RUN.stages.find((s) => String(s.escrowId) === r.escrowId);
    if (!(r.kind === 'release' ? stage.releaseTx : stage.refundTx)) assert.ok(!recorded.has(r.hash), 'a stand-in is never a recorded hash');
  }
  ctx.diagnostic(`not recorded in deployments/testnet.json: ${missing.join(', ')}`);
  assert.equal(liveRunStages(DEPLOYMENT, IDS)[String(RUN.stages[0].escrowId)].reactiveTx, RUN.stages[0].reactiveTx);
});

test('Steps / Proof of the Real run: the six escrows, lock, proof, release or refund, and the Lasna callback', async () => {
  const records = planEscrows(await liveEvents(), IDS, { stages: STAGES });
  const steps = planStepsRows(PLAN_P1, records);
  assert.deepEqual(steps.rows.map((r) => r.escrowId), [...IDS]);
  assert.equal(steps.matched, 6);
  assert.equal(steps.text, '6 of 6 steps matched');
  const proof = planProofRows(PLAN_P1, records, { reactive: new Map() });
  assert.deepEqual([...new Set(proof.map((r) => r.escrowId))], [...IDS]);
  for (const stage of RUN.stages) {
    const mine = proof.filter((r) => r.escrowId === String(stage.escrowId));
    const kinds = mine.map((r) => r.kind);
    assert.ok(kinds.includes('lock'));
    assert.ok(kinds.includes(stage.outcome === 'REFUNDED' ? 'refund' : 'release'), String(stage.escrowId));
    if (stage.outcome === 'RELEASED') assert.ok(kinds.includes('proof'));
    const reactive = mine.find((r) => r.kind === 'reactive');
    assert.equal(reactive.hash, stage.reactiveTx);
    assert.match(reactive.url, /^https:\/\/lasna\.reactscan\.net\//);
    for (const r of mine.filter((x) => x.chain === 'sepolia')) assert.match(r.url, /^https:\/\/sepolia\.etherscan\.io\//);
  }
  const heating = proof.filter((r) => r.escrowId === SECOND);
  assert.ok(heating.every((r) => r.stepLabel === 'Filtration, pump & heating'));
});

test('summary of the plan screen: per-trade payment of the re-lock and the re-locked amount', () => {
  const summaryJsx = readFileSync(new URL('../apps/web/src/components/PlanSummary.jsx', import.meta.url), 'utf8');
  assert.match(summaryJsx, /summaryLines\(totals/);
  const planJs = readFileSync(new URL('../apps/web/src/logic/plan.js', import.meta.url), 'utf8');
  assert.match(planJs, /plan\.summary\.paidTo/);
  assert.match(planJs, /plan\.summary\.relocked/);
  assert.equal(t('plan.summary.paidTo', { amount: '0.15 test USDC', trade: 'New heating installer' }), 'of which 0.15 test USDC to the New heating installer');
  assert.equal(t('plan.summary.relocked', { amount: '0.15 test USDC' }), 'then re-locked: 0.15 test USDC');
});

test('hero proof line', () => {
  assert.equal(t('home.hero.proof'), 'Tested for real on Ethereum Sepolia: 6 escrows, 5 trades paid by Reactive Network, 1 refund by the Reactive cron, re-assigned to a new trade.');
});

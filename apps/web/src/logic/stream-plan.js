// Plan P4 'I buy the kit and hire the trades' in the cockpit: pure model (no React), importable by node --test.
// What the screen shows is decided once (streamPlanShown): the recorded run (liveScenarios.P4R, logic/p4-real-run.js,
// mode 'live', badge 'Real run') as soon as it is recorded, otherwise the simulation (config/stream-scenarios.json,
// mode 'simulate', badge 'Simulated'). The flags (simulated, modes, badge) follow the mode actually rendered. The
// simulation view (streamPlanView) is always simulated data. Each step shows its payment mode ('Continuous' /
// 'Per task'), its amount or cap in test USDC, the materials the homeowner bought for it (delivered / to order), a
// counter to the second for an active stream and the state 'Paused by Reactive · no check-in' during the landscaper
// incident. Plan P1 and its screen are not touched.
import { t } from '../copy/en.js';
import { P4, sourceLabel } from './stream-scenarios.js';
import { runP4, scenarioEnd } from './stream-sim.js';
import { fromMicro, testAmount, TEST_UNIT } from './token-amount.js';
import { p4RealRunView, p4RecordOf } from './p4-real-run.js';
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json' with { type: 'json' };

// Recorded run of P4 (liveScenarios.P4R), re-exported for the screen: read only when the maintainer has recorded it.
export { p4RealRunView, p4RecordOf, p4Mode } from './p4-real-run.js';

export const STREAM_PLAN_P4 = Object.freeze({
  id: 'P4',
  kind: 'streamPlan',
  titleKey: 'plan.P4.name',
  storyKey: 'plan.P4.story',
  scenario: P4,
});

/** Plans paid partly by streams (cockpit catalog, beside the escrow plans of logic/scenarios.js). */
export const STREAM_PLANS = Object.freeze([STREAM_PLAN_P4]);

/** Stream plan by id, or null. */
export function streamPlanById(id) {
  return STREAM_PLANS.find((p) => p.id === String(id)) ?? null;
}

/**
 * What the screen of a stream plan renders, decided once from the records: the recorded run when liveScenarios.P4R
 * is recorded and declared (mode 'live', badge 'Real run', simulated false, view: p4RealRunView), otherwise the
 * simulation (mode 'simulate', badge 'Simulated', simulated true, view null: streamPlanView gives it).
 */
export function streamPlanShown({ deployment = TESTNET_DEPLOYMENT, config = LIVE_SCENARIOS } = {}) {
  const record = p4RecordOf(deployment, config);
  const view = record ? p4RealRunView(record) : null;
  return Object.freeze(view
    ? { mode: 'live', modes: Object.freeze(['live']), simulated: false, badge: view.badge, record, view }
    : { mode: 'simulate', modes: Object.freeze(['simulate']), simulated: true, badge: t('plan.P4.badge'), record: null, view: null });
}

/** Modes offered by a stream plan: the one its screen renders (streamPlanShown), never a fixed list. */
export function streamPlanModes(id, records = {}) {
  return streamPlanById(id) ? streamPlanShown(records).modes : Object.freeze([]);
}

/** Length of the simulated demo, in seconds. */
export function streamPlanDuration(plan = STREAM_PLAN_P4) {
  return scenarioEnd(plan.scenario);
}

/**
 * Step 0 'Deposit' of P4, at the head of the cockpit sequence (Simulate and Replay): the homeowner pours the budget
 * into the vault before the first trade; nobody is paid. config/stream-scenarios.json is read as it is (its 8 steps,
 * 0.45 of materials + 0.55 of labour = the budget): the deposit adds no row to it.
 */
export function p4DepositStep(scenario = P4) {
  const budget = runP4(scenario, 0).budget;
  const amount = fromMicro(budget, 2);
  return Object.freeze({
    index: 0, title: t('plan.P4.deposit.title'), from: t('plan.P4.deposit.from'), to: t('plan.P4.deposit.to'), amount,
    paid: 0, vaultBefore: 0, vaultAfter: budget, line: t('plan.P4.deposit.line', { amount, unit: TEST_UNIT }), note: t('plan.P4.deposit.note'),
  });
}

/** The cockpit sequence of P4 at time t: step 0 Deposit, then the eight steps of the view. */
export function p4CockpitSequence(plan = STREAM_PLAN_P4, at = 0) {
  return Object.freeze([p4DepositStep(plan.scenario), ...streamPlanView(plan, at).steps.map((s) => Object.freeze({ ...s, index: s.n, title: s.label }))]);
}

const materialStatus = (d) => (d.delivered ? t('plan.P4.material.delivered') : t('plan.P4.material.toOrder'));

/**
 * View of the plan at time t (seconds of the demo). Counters move to the second: t is taken down to a whole second.
 * @returns {{ id, title, badge, modes, seconds, finished, paidText, vaultText, steps: Array<object>, materials: Array<object> }}
 */
export function streamPlanView(plan = STREAM_PLAN_P4, at = 0) {
  const end = streamPlanDuration(plan);
  const seconds = Math.max(0, Math.min(end, Math.floor(Number.isFinite(at) ? at : 0)));
  const run = runP4(plan.scenario, seconds);
  const steps = run.steps.map((s) => Object.freeze({
    n: s.n,
    id: s.id,
    label: s.title,
    trade: s.artisan,
    firstTrade: s.firstArtisan,
    mode: s.mode,
    modeLabel: s.modeLabel,
    amountLabel: s.amountLabel,
    materials: s.materials.map((d) => d.label),
    materialsText: s.materials.length ? t('plan.P4.materials', { material: s.materials.map((d) => d.label).join(' · ') }) : null,
    delivered: s.materials.every((d) => d.delivered),
    state: s.state,
    stateText: s.paused ? s.statusLabel : t(`plan.P4.state.${s.state}`),
    paused: s.paused,
    flowing: s.flowing,
    paid: s.paid,
    cap: s.cap,
    counter: s.counter,
    replacedBy: s.replacedBy,
    replacedText: s.replacedBy ? t('plan.P4.replacedBy', { trade: s.replacedBy.toLowerCase() }) : null,
  }));
  const materials = run.deliveries.map((d) => Object.freeze({
    id: d.id, label: d.label, step: d.step, amountLabel: testAmount(d.amount), delivered: d.delivered, status: materialStatus(d),
  }));
  return Object.freeze({
    id: plan.id,
    title: t(plan.titleKey),
    story: t(plan.storyKey),
    // This view is the simulation (runP4): always 'Simulated', whatever is recorded; source says whether a recorded
    // run exists too (the screen then shows that one instead, streamPlanShown).
    badge: t('plan.P4.badge'),
    source: sourceLabel(plan.id),
    simulated: true,
    modes: Object.freeze(['simulate']),
    seconds,
    end,
    finished: run.finished,
    paid: run.paid,
    paidText: t('plan.P4.paid', { paid: fromMicro(run.paid + run.spent, 2), budget: fromMicro(run.budget, 2), unit: TEST_UNIT }),
    vaultText: run.vaultText,
    clockText: t('plan.P4.clock', { s: seconds, end }),
    deposit: p4DepositStep(plan.scenario),
    steps: Object.freeze(steps),
    materials: Object.freeze(materials),
  });
}

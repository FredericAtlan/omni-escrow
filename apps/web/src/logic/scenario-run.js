// Run of one scenario screen: pure helpers shared by ScenarioScreen.jsx and the tests.
// - Simulate reveals the expected steps one by one (SCENARIO_STEP_MS apart) and animates the graph for each step.
// - Real run fills the Actual column from the subgraph only (logic/sources/live-source.js).
// The caption line, the step marks and the end of a run are computed here, never in the components.
import { t } from '../copy/en.js';
import { DEFAULT_DURATION } from './animation.js';
import { COMPARISON } from './comparison.js';
import { resolveLiveEscrow, scenarioSentence } from './live-scenarios.js';
import { STEP_HERE } from './graph-model.js';
import { chapterOf, STEP_TYPES } from './scenarios.js';
import { observationEvent } from './sources/sim-source.js';

/**
 * Delay between two Simulate steps (ms): two chained edge animations (FundsReleased animates the callback then the
 * release edge) end before the next step starts, so only one edge moves at a time.
 */
export const SCENARIO_STEP_MS = 2 * DEFAULT_DURATION;

/**
 * Real run plan of a scenario: its testnet escrow from the public association table (config/live-scenarios.json,
 * passed by App.jsx). { status: 'mapped', escrowId } → the Live source reads that escrow only;
 * { status: 'not-run' } → 'Not run on testnet yet', the subgraph is never read; { status: 'sim-only' } → scenario
 * played in Simulate only (scenario.live false).
 */
export function liveRunPlan(scenario, mapping) {
  if (!scenario || !scenario.live) return Object.freeze({ status: 'sim-only' });
  return resolveLiveEscrow(scenario.id, mapping);
}

/** Run status of a scenario screen. */
export const RUN_STATUS = Object.freeze({ IDLE: 'idle', RUNNING: 'running', DONE: 'done' });

/**
 * Graph action of a step (cockpit-reducer.js): the event of a transition, a single --oe-danger pulse for a rejected
 * attempt (no event, the escrow badge stays as it is), the halo moved to a node for a step listed in STEP_HERE (the
 * deadline alert reaches the DAO), nothing for another wait or a skipped callback.
 * @returns {{type:'event', event:object} | {type:'attempt', reason:string|null} | {type:'here', node:string} | null}
 */
/** Steps whose refund the homeowner calls by hand (S5): Reactive takes no part, the graph says so. */
export const MANUAL_REFUND_STEPS = Object.freeze(new Set(['S5.refund']));

export function stepAnimation(step, obs) {
  if (!step) return null;
  if (step.type === STEP_TYPES.REJECTED) return obs ? { type: 'attempt', reason: step.reason ?? null } : null;
  if (STEP_HERE[step.id]) return { type: 'here', node: STEP_HERE[step.id] };
  const event = observationEvent(obs);
  if (event && MANUAL_REFUND_STEPS.has(step.id)) return { type: 'event', event: { ...event, args: { ...(event.args ?? {}), refundBy: 'homeowner' } } };
  return event ? { type: 'event', event } : null;
}

/**
 * Real run event for the graph: the subgraph's event carries no step, so the step-level facts are added here. S5's
 * refund is the homeowner's own call (MANUAL_REFUND_STEPS): Reactive takes no part.
 */
export function annotateLiveEvent(scenario, event) {
  if (!event || event.name === undefined) return event;
  const manual = (scenario?.steps ?? []).some((s) => MANUAL_REFUND_STEPS.has(s.id) && s.event === event.name);
  return manual ? { ...event, args: { ...(event.args ?? {}), refundBy: 'homeowner' } } : event;
}

/**
 * Graph action of a step in Real run: a refused attempt emits no event, so the subgraph has nothing for it; once its
 * row is settled as 'Not indexed' (state unchanged, the reverted transaction is in the audit), ProofVerifier shows it.
 */
export function liveStepAnimation(step, obs, rowStatus) {
  if (step?.type === STEP_TYPES.REJECTED) return rowStatus === COMPARISON.NOT_INDEXED ? { type: 'attempt', reason: step.reason ?? null } : null;
  const action = stepAnimation(step, obs);
  return action;
}

/** Simulate schedule: time (ms after Play) at which each step is revealed. */
export function simSchedule(scenario, stepMs = SCENARIO_STEP_MS) {
  return scenario.steps.map((_, i) => i * stepMs);
}

/**
 * Caption line (aria-live): 'Press Play to start.' before Play, then
 * '[Chapter n of N · title · ]Step i of N · label', and 'Done' at the end.
 * @param {number} current 0-based index of the current step, -1 before the first one
 */
export function captionFor(scenario, { status, current, mode = 'simulate', escrow = null }) {
  if (status === RUN_STATUS.IDLE || current < 0) return t('caption.idle');
  const index = Math.min(current, scenario.steps.length - 1);
  const step = scenario.steps[index];
  const parts = [];
  const chapter = chapterOf(scenario, index);
  if (scenario.chapters.length > 1 && chapter) {
    parts.push(t('caption.chapter', { n: chapter.number, total: chapter.total, title: chapter.title }));
  }
  parts.push(t('caption.step', { current: index + 1, total: scenario.steps.length }));
  // Real run: the step label never announces an amount that is not the real escrow's (live-scenarios.js).
  parts.push(scenarioSentence(step.labelKey, { mode, escrow }));
  if (status === RUN_STATUS.DONE) parts.push(t('run.status.done'));
  return parts.join(' · ');
}

/** Status text of the command bar. */
export function statusText(scenario, { status, current }) {
  if (status === RUN_STATUS.RUNNING && current >= 0) {
    return t('run.status.running', { current: Math.min(current + 1, scenario.steps.length), total: scenario.steps.length });
  }
  if (status === RUN_STATUS.DONE) return t('run.status.done');
  return t('run.status.ready');
}

/**
 * Mark of each step row: 'done', 'current' or 'next'. In Simulate it follows the revealed steps; in Real run a row
 * is done when its Actual cell is settled, and the first unsettled row is the current one.
 */
export function stepMarks(rows, { mode, status, revealed }) {
  if (mode === 'live') {
    const settled = rows.map((r) => r.status !== COMPARISON.PENDING && r.status !== COMPARISON.NOT_RUN);
    const first = settled.indexOf(false);
    return rows.map((_, i) => (settled[i] ? 'done' : status !== RUN_STATUS.IDLE && i === first ? 'current' : 'next'));
  }
  return rows.map((_, i) => {
    if (status === RUN_STATUS.DONE) return 'done';
    if (i < revealed - 1) return 'done';
    if (i === revealed - 1 && status === RUN_STATUS.RUNNING) return 'current';
    return i < revealed ? 'done' : 'next';
  });
}

/**
 * Live (Real run, Your wallet): index of the row whose event the graph is playing now (latest started animation of
 * logic/cockpit-reducer.js, matched by event name and transaction), or -1 when nothing plays. The subgraph returns a
 * whole history at once while the graph plays it step by step: the steps panel follows the graph, not the fetch.
 */
export function playingRow(rows, { activeAnimations = [], now = 0, log = [] } = {}) {
  let latest = null;
  for (const a of activeAnimations) {
    if (a.eventId !== null && a.eventId !== undefined && a.startedAt <= now && (latest === null || a.startedAt >= latest.startedAt)) latest = a;
  }
  if (latest === null) return -1;
  const ev = log.find((e) => e.id === latest.eventId);
  if (!ev) return -1;
  const tx = ev.txHash ? String(ev.txHash).toLowerCase() : null;
  const same = (r) => r.actualObs && r.actualObs.event === ev.name;
  const byTx = tx === null ? -1 : rows.findIndex((r) => same(r) && String(r.actualObs.txHash ?? '').toLowerCase() === tx);
  return byTx >= 0 ? byTx : rows.findIndex(same);
}

/** Marks with the played row as 'current' and the rows after it back to 'next' until the graph reaches them. */
export function withPlaying(marks, index) {
  if (index < 0) return marks;
  return marks.map((m, i) => (i === index ? 'current' : i > index ? 'next' : m === 'current' ? 'done' : m));
}

const isSettled = (r) => r.status !== COMPARISON.PENDING && r.status !== COMPARISON.NOT_RUN;

/** True when every step of a Live run is settled (Matched, Diverged or Not indexed): the run is done. */
export function liveSettled(rows) {
  return rows.length > 0 && rows.every(isSettled);
}

/** Number of settled rows of a Live run (the tour watchdog re-arms when it grows). */
export function settledCount(rows) {
  return rows.filter(isSettled).length;
}

/** Index of the first unsettled row of a Live run, rows.length when all are settled. */
export function firstUnsettled(rows) {
  const i = rows.findIndex((r) => !isSettled(r));
  return i < 0 ? rows.length : i;
}

/** Index of the current Live step (first unsettled row), or the last row when all are settled. */
export function liveCurrent(rows) {
  const i = rows.findIndex((r) => r.status === COMPARISON.PENDING || r.status === COMPARISON.NOT_RUN);
  return i < 0 ? rows.length - 1 : Math.max(0, i - 1);
}

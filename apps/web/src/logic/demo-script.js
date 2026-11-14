// Timed demo script, played by the tour 'Play the demo' (catalog scenarios S1 then S2 on the scenario
// screen, logic/tour.js): single source of the demo and animation durations.
// Each step: { id, label, stage, durationMs, expectedState, event }. `event` is an event name of the frozen ABI
// (packages/contracts/abi/*.json), checked by tests/demo-script.test.mjs; `expectedState` is one of the states
// LOCKED, VERIFIED, RELEASED, REFUNDED. Labels come from the copy table (copy/en.js).
// Schedule: a step appears at its time `atMs` and stays on screen `durationMs` before the next one. The first step
// is emitted on click (FIRST_STEP_MS), with no initial wait; the run ends at FIRST_STEP_MS + sum of durations.
// Opening and closing lines (docs/DEMO.md) are said outside the timer.
import { t } from '../copy/en.js';

/** Maximal duration of the demo, in seconds. */
export const DEMO_SECONDS = 90;

/** Shots outside the on-chain steps (opening and closing of the script of docs/DEMO.md). */
export const INTRO_MS = 10000;
export const OUTRO_MS = 18000;

/** Time of the first step after the click (ms): immediate. */
export const FIRST_STEP_MS = 0;

const step = (s) => Object.freeze(s);

/** Success path 'paid on merge' (scenario S1): lock → merge and signed proof → Reactive reaction → release. */
export const SUCCESS_STEPS = Object.freeze([
  step({ id: 'lock', label: t('steps.S1.lock'), stage: t('timeline.lock'), durationMs: 12000, expectedState: 'LOCKED', event: 'FundsLocked' }),
  step({ id: 'proof', label: t('steps.S1.proof'), stage: t('timeline.proof'), durationMs: 12000, expectedState: 'VERIFIED', event: 'MilestoneVerified' }),
  step({ id: 'release', label: t('steps.S1.release'), stage: t('timeline.release'), durationMs: 12000, expectedState: 'RELEASED', event: 'FundsReleased' }),
]);

/** Accelerated refund path (scenario S2): short deadline with no proof → automatic refund by the CRON. */
export const REFUND_STEPS = Object.freeze([
  step({ id: 'refund-lock', label: t('steps.S2.lock'), stage: t('timeline.refundLock'), durationMs: 12000, expectedState: 'LOCKED', event: 'FundsLocked' }),
  step({ id: 'refund', label: t('steps.S2.refund'), stage: t('timeline.refund'), durationMs: 14000, expectedState: 'REFUNDED', event: 'FundsRefunded' }),
]);

/** Both paths in a row, each step carrying its phase ('success' | 'refund'). */
export const DEMO_STEPS = Object.freeze([
  ...SUCCESS_STEPS.map((s) => Object.freeze({ ...s, phase: 'success' })),
  ...REFUND_STEPS.map((s) => Object.freeze({ ...s, phase: 'refund' })),
]);

/** Catalog scenario played by each phase of the tour (chapters and titles: logic/tour.js TOUR_CHAPTERS). */
export const PHASE_SCENARIO = Object.freeze({ success: 'S1', refund: 'S2' });

/** Sum of the durations of a list of steps (ms). */
export function totalDurationMs(steps) {
  if (!Array.isArray(steps)) throw new TypeError('step list expected');
  return steps.reduce((sum, s) => sum + s.durationMs, 0);
}

/** Shortest step of the script (ms): base of the animation durations (logic/animation.js). */
export function shortestStepMs(steps = DEMO_STEPS) {
  return Math.min(...steps.map((s) => s.durationMs));
}

/** Time (ms from the start of the steps) at which each step ends, in order. */
export function stepEndOffsets(steps = DEMO_STEPS) {
  let at = 0;
  return steps.map((s) => {
    at += s.durationMs;
    return at;
  });
}

/** Appearance time (ms after the click) of each step, in order: FIRST_STEP_MS then cumulated durations. */
export function stepStartOffsets(steps = DEMO_STEPS, firstStepMs = FIRST_STEP_MS) {
  let at = firstStepMs;
  return steps.map((s) => {
    const start = at;
    at += s.durationMs;
    return start;
  });
}

/**
 * Pure schedule of the run: [{ id, atMs, path: 'success'|'refund', stage, event, expectedState }], sorted by atMs.
 * Step durations are scaled down when they exceed the budget of demoSeconds
 * (end of the run = FIRST_STEP_MS + sum of durations ≤ demoSeconds × 1000).
 */
export function buildScriptTimeline(demoSeconds = DEMO_SECONDS, steps = DEMO_STEPS) {
  if (!(demoSeconds > 0)) throw new TypeError('demoSeconds > 0 required');
  const budget = demoSeconds * 1000 - FIRST_STEP_MS;
  const total = totalDurationMs(steps);
  const scale = total > budget ? budget / total : 1;
  let at = FIRST_STEP_MS;
  return Object.freeze(steps.map((s) => {
    const entry = Object.freeze({
      id: s.id,
      atMs: Math.round(at),
      path: s.phase,
      stage: s.stage,
      event: s.event,
      expectedState: s.expectedState,
    });
    at += s.durationMs * scale;
    return entry;
  }));
}

/** Schedule of the 90 s demo (scripted Live and Simulate): immediate first step, end ≤ 90 s. */
export const DEMO_TIMELINE = buildScriptTimeline(DEMO_SECONDS);

/** End of the run (ms after the click): the tour timer stops there in Simulate. */
export const DEMO_END_MS = FIRST_STEP_MS + totalDurationMs(DEMO_STEPS);

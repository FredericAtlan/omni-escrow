// Where the replay cursor of a recorded run opens when the 3D page names a step (#/scenario/P1/real-run?step=3).
// The 3D page numbers the steps as its right panel does (pool3d/replay.js stepIndex): P1 1 to 5 in the order of the
// plan (the re-locked heating escrow belongs to step 4), P4 0 for the deposit, then 1 to 8. The cursor opens on the
// last recorded event of that step: what the 3D was showing, finished. Pure module.

/**
 * Index of the P1 replay step (logic/replay.js timedSteps over logic/plan.js compressedTimeline events) for a step
 * number of the 3D page, or null when the step is unknown or has no recorded event yet.
 * @param {{ steps: ReadonlyArray<{ key: string }> }} plan
 * @param {ReadonlyArray<{ stepKey: string }>} events
 */
export function planCursorForStep(plan, events, step) {
  const n = Number(step);
  if (!Number.isInteger(n) || n < 1) return null;
  const key = plan?.steps?.[n - 1]?.key;
  if (!key || !Array.isArray(events)) return null;
  for (let i = events.length - 1; i >= 0; i -= 1) if (events[i]?.stepKey === key) return i;
  return null;
}

/**
 * Cursor of the P4 replay (components/StreamPlanScreen.jsx: index 0 = the deposit, index i = after the event i - 1 of
 * logic/p4-replay.js p4ReplayEvents) for a step number of the 3D page, or null when unknown or not recorded.
 * @param {ReadonlyArray<{ step: number }>} events
 */
export function p4CursorForStep(events, step) {
  const n = Number(step);
  if (!Number.isInteger(n) || n < 0) return null;
  if (n === 0) return 0;
  if (!Array.isArray(events)) return null;
  for (let i = events.length - 1; i >= 0; i -= 1) if (Number(events[i]?.step) === n) return i + 1;
  return null;
}

// Titles of the pool project's steps as the 3D page numbers them (1 to 5) and as the audit names them.
const P1_STEP_TITLES = Object.freeze(['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']);

/** True when an audit link is Reactive's own transaction (its decision on Lasna or its callback on Sepolia). */
export const isReactiveLink = (l) => l?.actor === 'Reactive';

/**
 * Steps of the audit window (logic/run-audit.js runAudit steps) to bring into view when it opens: the step named by the
 * 3D page (P1: by its title, the re-locked heating escrow included; P4: by its number), otherwise the first step after
 * the deposit that Reactive settled. Indexes into audit.steps; empty when nothing matches.
 */
export function auditFocus(audit, scenarioId, step = null) {
  const steps = Array.isArray(audit?.steps) ? audit.steps : [];
  const reactive = (s) => (s.links ?? []).some(isReactiveLink);
  const n = Number(step);
  if (step !== null && step !== undefined && Number.isInteger(n)) {
    const match = scenarioId === 'P1'
      ? (s) => s.title === P1_STEP_TITLES[n - 1]
      : (s) => Number(s.n) === n;
    const hits = steps.map((s, i) => (match(s) ? i : -1)).filter((i) => i >= 0);
    if (hits.length) return Object.freeze(hits);
  }
  const first = steps.findIndex((s) => s.title !== 'Deposit' && reactive(s));
  return Object.freeze(first >= 0 ? [first] : []);
}

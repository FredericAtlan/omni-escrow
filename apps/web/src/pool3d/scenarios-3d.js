// The two scenarios of the 3D page, offered by the card "How do you build it?", ranked by degree of freedom: pure
// module (no three, no DOM), importable by node --test. P1 is the recorded run of run-data.js, unchanged; P4 comes from
// config/stream-scenarios.json and is always marked Simulated (no recorded run of it is wired here).
import { poolRun } from './run-data.js';
import { groupsForStep } from './plan-groups.js';
import { P4, sourceLabel } from '../logic/stream-scenarios.js';
import { replacementStream, runP4, scenarioEnd, stepStream } from '../logic/stream-sim.js';

export const OPENING_TITLE = 'How do you build it?';
export const CHANGE_SCENARIO = 'Change scenario';
export const SIMULATED = 'Simulated';

export const SCENARIOS_3D = Object.freeze({
  P1: Object.freeze({ id: 'P1', choiceLabel: 'One pool builder does it all', freedomRank: 1, simulated: false, note: 'Our real testnet run' }),
  P4: Object.freeze({ id: 'P4', choiceLabel: 'I buy the kit and hire the trades', freedomRank: 2, simulated: true, note: SIMULATED }),
});

/** Choices of the opening card, by degree of freedom (rank 1 first). */
export function choices() {
  return Object.values(SCENARIOS_3D).slice().sort((a, b) => a.freedomRank - b.freedomRank);
}

/** Source badge of a scenario: 'Simulated' for P4 (as long as no run P4R is recorded), the real run for P1. */
export function sourceBadge(id) {
  // P4 has no real-run path on this page: it stays Simulated even once a run is recorded (sourceLabel tells which).
  if (id === 'P4') return SIMULATED;
  return 'Real testnet run';
}

const FINAL = new Set(['RELEASED', 'REFUNDED', 'done']);

/** Step of P1 as the 3D page plays it, with the plan groups it lights. */
const p1Step = (s) => Object.freeze({
  id: s.id, title: s.replaces ? 'Heating · new installer' : s.title, trade: s.trade, state: s.outcome,
  refundedBy: s.refundedBy, replaces: s.replaces, groups: groupsForStep('P1', s.replaces ? 'Heating · new installer' : s.title),
});

/** Timeline of P4 for the 3D page: the events in time order (deliveries, stream start and end, payments, incident). */
export function p4Timeline(scenario = P4) {
  const events = [];
  for (const m of scenario.materials) events.push({ at: m.at, kind: 'delivery', step: m.step, materialId: m.id, material: m.label });
  for (const s of scenario.steps) {
    if (s.mode === 'by-the-day') {
      const stream = stepStream(s, scenario.dayLength);
      events.push({ at: stream.startAt, kind: 'streamStart', stepId: s.id, trade: s.artisan });
      events.push({ at: stream.endAt, kind: 'streamEnd', stepId: s.id, trade: s.artisan });
    } else events.push({ at: s.payAt, kind: 'paid', stepId: s.id, trade: s.artisan });
  }
  const inc = scenario.incident;
  const incStep = inc ? scenario.steps.find((s) => s.n === inc.step) : null;
  if (inc) {
    events.push({ at: inc.pausedAt, kind: 'paused', stepId: incStep.id, trade: inc.artisan });
    events.push({ at: inc.stoppedAt, kind: 'stopped', stepId: incStep.id, trade: inc.artisan });
    events.push({ at: inc.replacementStartAt, kind: 'replacement', stepId: incStep.id, trade: inc.replacementLabel });
  }
  // The stream end of a stopped stream never happens: the replacement ends it.
  const filtered = events.filter((e) => !(inc && e.kind === 'streamEnd' && e.stepId === incStep.id));
  if (inc) {
    const next = replacementStream(stepStream(incStep, scenario.dayLength), inc);
    filtered.push({ at: next.endAt, kind: 'streamEnd', stepId: incStep.id, trade: inc.replacementLabel });
  }
  return Object.freeze(filtered.sort((a, b) => a.at - b.at).map((e) => Object.freeze(e)));
}

/**
 * Plays a scenario to its end, without DOM: every step in a final state.
 * @returns {{ id, finished: boolean, steps: Array<object>, simulated: boolean, landscapers?: number }}
 */
export function playToEnd(id) {
  if (id === 'P1') {
    const steps = poolRun.map(p1Step);
    return Object.freeze({ id, simulated: false, finished: steps.length > 0 && steps.every((s) => FINAL.has(s.state)), steps: Object.freeze(steps) });
  }
  if (id === 'P4') {
    const end = runP4(P4, scenarioEnd(P4));
    return Object.freeze({
      id, simulated: true, source: sourceBadge('P4'), finished: end.finished && end.steps.every((s) => FINAL.has(s.state)),
      steps: end.steps, deliveries: end.deliveries, landscapers: end.landscapers, paid: end.paid, spent: end.spent,
      vaultLeft: end.vaultLeft, budget: end.budget,
    });
  }
  throw new Error(`unknown 3D scenario ${id}`);
}

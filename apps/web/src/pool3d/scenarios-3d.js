// The two scenarios of the 3D page, offered by the card "How do you build it?", ranked by degree of freedom: pure
// module (no three, no DOM), importable by node --test. P1 is the recorded run of run-data.js, unchanged; P4 plays the
// timeline of config/stream-scenarios.json and is marked by its source: 'Real testnet run' once liveScenarios.P4R is
// recorded (p4Run of run-data.js, its proofs shown by plan-view.js), 'Simulated' otherwise.
import { p4Run, poolRun } from './run-data.js';
import { groupsForStep } from './plan-groups.js';
import { P4 } from '../logic/stream-scenarios.js';
import { replacementStream, runP4, scenarioEnd, stepStream } from '../logic/stream-sim.js';

export const OPENING_TITLE = 'How do you build it?';
export const CHANGE_SCENARIO = 'Change scenario';
export const SIMULATED = 'Simulated';
export const REAL_RUN = 'Real testnet run';
/** The two ways to pay, with the words of the cockpit's home cards (copy/en.js pay.perTask, pay.continuous). */
export const PAY_LABELS = Object.freeze({ perTask: '⏹ PAY PER TASK', continuous: '⏱ CONTINUOUS PAYMENT' });
/** Source of P4 on this page: the recorded run when there is one, the simulation otherwise. */
export const P4_SOURCE = p4Run.simulated ? SIMULATED : REAL_RUN;

export const SCENARIOS_3D = Object.freeze({
  P1: Object.freeze({
    id: 'P1', choiceLabel: 'I pay each trade when its step is done', freedomRank: 1, simulated: false, note: 'Our real testnet run',
    payLabel: PAY_LABELS.perTask, payLine: 'One escrow per step, paid when the step is approved',
    // The narration before Play (also the text of pool-3d.html): main.js puts it back when this project is chosen.
    idleText: 'Six escrows: five locked at once, one locked again. Press “Replay the real run”, or tap a stage.',
  }),
  P4: Object.freeze({
    id: 'P4', choiceLabel: 'I buy the kit and hire the trades', freedomRank: 2, simulated: p4Run.simulated, note: p4Run.simulated ? SIMULATED : 'Our real testnet run',
    payLabel: PAY_LABELS.continuous, payLine: 'Trades paid while they work, paused by Reactive if they stop checking in',
    idleText: 'You buy the kit and hire seven trades: five paid per task, two paid continuously. Press Play to replay the run.',
  }),
});

/** Choices of the opening card, by degree of freedom (rank 1 first). */
export function choices() {
  return Object.values(SCENARIOS_3D).slice().sort((a, b) => a.freedomRank - b.freedomRank);
}

/** Source badge of a scenario: P4 'Simulated' as long as no run P4R is recorded, the real run otherwise (and for P1). */
export function sourceBadge(id) {
  if (id === 'P4') return P4_SOURCE;
  return REAL_RUN;
}

const FINAL = new Set(['RELEASED', 'REFUNDED', 'done']);

/** Step of P1 as the 3D page plays it, with the plan groups it lights. */
const p1Step = (s) => Object.freeze({
  id: s.id, title: s.replaces ? 'Heating · new installer' : s.title, trade: s.trade, state: s.outcome,
  refundedBy: s.refundedBy, replaces: s.replaces, groups: groupsForStep('P1', s.replaces ? 'Heating · new installer' : s.title),
});

/**
 * Sequence of P4 in 3D, step by step: step 0 'Deposit' first (the homeowner pours the whole budget into the vault,
 * the vault goes from 0 to the budget, nobody is paid), then the eight steps of config/stream-scenarios.json.
 */
export function p4Sequence3d(scenario = P4) {
  const budget = runP4(scenario, 0).budget;
  const amount = (budget / 1e6).toFixed(2);
  const deposit = Object.freeze({ index: 0, title: 'Deposit', from: 'Homeowner', to: 'vault', amount, vaultFrom: '0.00', vaultTo: amount, pays: 0 });
  return Object.freeze([deposit, ...scenario.steps.map((s) => Object.freeze({
    index: s.n, title: s.title, from: 'vault', to: s.artisan, mode: s.mode, groups: Object.freeze([...s.groups]),
  }))]);
}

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
      id, simulated: p4Run.simulated, source: sourceBadge('P4'), finished: end.finished && end.steps.every((s) => FINAL.has(s.state)),
      steps: end.steps, deliveries: end.deliveries, landscapers: end.landscapers, paid: end.paid, spent: end.spent,
      vaultLeft: end.vaultLeft, budget: end.budget,
    });
  }
  throw new Error(`unknown 3D scenario ${id}`);
}

// Payments of the scenario 'I buy the kit and hire the trades' (P4), in simulation: pure logic, no DOM, no three,
// importable by node --test, the cockpit and the 3D page. All sums are integer micro-units of the test token (6
// decimals). An artisan paid 'By the day' receives a stream (a rate per day up to a cap); an artisan paid 'By the task'
// is paid once when the task is done. Each material the homeowner buys leaves the vault when it is delivered, before
// its step. Times are seconds from the start of the demo (one day lasts dayLength seconds). The landscaper incident:
// he stops checking in on day 2, the stream is paused by Reactive, then stopped (he keeps what flowed), and a second
// landscaper takes over the rest of the cap as a stream and finishes.
import { stepCapMicro } from './stream-scenarios.js';
import { streamCounter, testAmount, toMicro, vaultText } from './token-amount.js';

export const PAUSE_LABEL = 'Paused by Reactive · no check-in';
export const MODE_LABELS = Object.freeze({ 'by-the-day': 'By the day', 'by-the-task': 'By the task' });
export const STREAM_STATES = Object.freeze(['pending', 'working', 'flowing', 'paused', 'stopped', 'done']);

const num = (v) => (typeof v === 'number' && !Number.isNaN(v) ? v : 0);

/** Label of the pause shown on screen. */
export function pauseLabel() {
  return PAUSE_LABEL;
}

/** 'By the day' | 'By the task' from the mode of a step. */
export function modeLabel(mode) {
  if (!Object.prototype.hasOwnProperty.call(MODE_LABELS, mode)) throw new Error(`unknown payment mode: ${mode}`);
  return MODE_LABELS[mode];
}

/** Stream of a step paid by the day: { rate, cap } in micro-units per day and in total, start and end in seconds. */
export function stepStream(step, dayLength) {
  if (step?.mode !== 'by-the-day') return null;
  const day = num(dayLength) || 1;
  return Object.freeze({
    rate: toMicro(step.ratePerDay), cap: toMicro(step.cap), startAt: num(step.startAt), endAt: num(step.startAt) + step.days * day, day,
  });
}

/**
 * Micro-units streamed at time t: 0 before startAt, rate × days elapsed (rounded down) while it flows, never above the
 * cap, monotone in t. With an incident, the amount is frozen at the pause.
 */
export function streamedAt(stream, t, incident = null) {
  if (!stream) return 0;
  let at = num(t);
  if (incident && Number.isFinite(incident.pausedAt)) at = Math.min(at, incident.pausedAt);
  if (at <= stream.startAt) return 0;
  const elapsed = Math.min(at, stream.endAt) - stream.startAt;
  return Math.min(stream.cap, Math.floor((stream.rate * elapsed) / stream.day));
}

/**
 * State of a stream at time t: 'pending' before it starts, 'flowing' while it runs, 'done' at its end. With an
 * incident: 'paused' from pausedAt, 'stopped' from stoppedAt.
 */
export function streamState(stream, t, incident = null) {
  const at = num(t);
  if (incident && Number.isFinite(incident.pausedAt) && incident.pausedAt < stream.endAt && at >= incident.pausedAt) {
    return at >= num(incident.stoppedAt ?? incident.pausedAt) ? 'stopped' : 'paused';
  }
  if (at < stream.startAt) return 'pending';
  if (at >= stream.endAt) return 'done';
  return 'flowing';
}

/** Stream of the second artisan after an incident: the same rate, on the rest of the cap of the stopped stream. */
export function replacementStream(stream, incident) {
  if (!stream || !incident) return null;
  const kept = streamedAt(stream, Number.POSITIVE_INFINITY, incident);
  const rest = Math.max(0, stream.cap - kept);
  const startAt = num(incident.replacementStartAt);
  return Object.freeze({ rate: stream.rate, cap: rest, startAt, endAt: startAt + (rest * stream.day) / stream.rate, day: stream.day, kept });
}

/** Time at which the scenario is over (last payment, last delivery, end of the last stream). */
export function scenarioEnd(scenario) {
  const day = num(scenario?.dayLength) || 1;
  let end = 0;
  for (const s of scenario?.steps ?? []) {
    end = Math.max(end, num(s.payAt), s.mode === 'by-the-day' ? num(s.startAt) + s.days * day : 0);
  }
  for (const m of scenario?.materials ?? []) end = Math.max(end, num(m.at));
  const inc = scenario?.incident;
  if (inc) {
    const step = scenario.steps.find((s) => s.n === inc.step);
    const next = replacementStream(stepStream(step, day), inc);
    if (next) end = Math.max(end, next.endAt);
  }
  return Math.ceil(end);
}

/** Number of landscapers who worked on the site up to time t (2 once the second one has been hired). */
export function landscapersAt(scenario, t) {
  const inc = scenario?.incident;
  if (!inc) return 1;
  return num(t) >= num(inc.replacementStartAt) ? 2 : 1;
}

/** Counter shown for a stream: '0.0737 / 0.10 test USDC'. */
export function counterText(paidMicro, capMicro) {
  return streamCounter(paidMicro, capMicro);
}

/** Amount of a step as listed: '2 days × 0.05 · cap 0.10 test USDC' or '0.07 test USDC'. */
export function stepAmountLabel(step) {
  if (step.mode === 'by-the-day') return `${step.days} days × ${step.ratePerDay} · cap ${testAmount(toMicro(step.cap))}`;
  return testAmount(toMicro(step.amount));
}

/**
 * Compact state of a stream scenario at time t (shape shared with the cockpit tests):
 * { steps: [{ n, state, flowedUnits, capUnits, paused }], materials: [{ label, status: 'delivered'|'to order' }],
 * vaultLeftUnits }, with flowedUnits ≤ capUnits at any time.
 */
export function simulateStream(scenario, tSeconds) {
  const run = runP4(scenario, tSeconds);
  return Object.freeze({
    steps: Object.freeze(run.steps.map((s) => Object.freeze({ n: s.n, state: s.state, flowedUnits: s.paid, capUnits: s.cap, paused: s.paused }))),
    materials: Object.freeze(run.deliveries.map((d) => Object.freeze({ label: d.label, status: d.delivered ? 'delivered' : 'to order' }))),
    vaultLeftUnits: run.vaultLeft,
  });
}

/**
 * State of P4 at time t, step by step, with the materials and the vault.
 * @returns {{ steps: Array<object>, deliveries: Array<object>, finished: boolean, paid: number, spent: number,
 *   vaultLeft: number, budget: number, vaultText: string, landscapers: number, t: number }}
 */
export function runP4(scenario, t) {
  const at = num(t);
  const day = num(scenario?.dayLength) || 1;
  const inc = scenario?.incident ?? null;
  const deliveries = (scenario?.materials ?? []).map((m) => Object.freeze({
    id: m.id, label: m.label, amount: toMicro(m.amount), step: m.step, at: num(m.at), delivered: at >= num(m.at),
  }));
  const steps = (scenario?.steps ?? []).map((s) => {
    const cap = stepCapMicro(s);
    let state;
    let paid;
    let artisan = s.artisan;
    let replacedBy = null;
    let kept = null;
    if (s.mode === 'by-the-day') {
      const stream = stepStream(s, day);
      const own = inc && inc.step === s.n ? inc : null;
      paid = streamedAt(stream, at, own);
      state = streamState(stream, at, own);
      if (own && state === 'stopped') {
        kept = paid;
        const next = replacementStream(stream, own);
        if (at >= next.startAt) {
          replacedBy = own.replacementLabel;
          artisan = own.replacementLabel;
          paid += at >= next.endAt ? next.cap : streamedAt(next, at);
          state = at >= next.endAt ? 'done' : streamState(next, at);
        }
      }
      if (own && state === 'done' && replacedBy === null && at >= num(own.replacementStartAt)) replacedBy = own.replacementLabel;
    } else {
      const done = at >= num(s.payAt);
      paid = done ? cap : 0;
      state = done ? 'done' : at >= num(s.startAt) ? 'working' : 'pending';
    }
    paid = Math.min(cap, paid);
    const paused = state === 'paused';
    const materials = deliveries.filter((d) => d.step === s.n);
    return Object.freeze({
      n: s.n, id: s.id, title: s.title, label: s.title, artisan, trade: artisan, firstArtisan: s.artisan, mode: s.mode,
      modeLabel: modeLabel(s.mode), state, paid, cap, kept, flowing: state === 'flowing', paused,
      statusLabel: paused ? PAUSE_LABEL : null, started: at >= num(s.startAt), replacedBy,
      groups: Object.freeze([...(s.groups ?? [])]), materials: Object.freeze(materials),
      counter: s.mode === 'by-the-day' ? counterText(paid, cap) : null, amountLabel: stepAmountLabel(s),
    });
  });
  const finished = steps.length > 0 && steps.every((s) => s.state === 'done') && deliveries.every((d) => d.delivered);
  const paid = steps.reduce((a, s) => a + s.paid, 0);
  const spent = deliveries.filter((d) => d.delivered).reduce((a, d) => a + d.amount, 0);
  const budget = toMicro(scenario?.budget ?? '0');
  const vaultLeft = Math.max(0, budget - paid - spent);
  return Object.freeze({
    steps: Object.freeze(steps), deliveries: Object.freeze(deliveries), finished, paid, spent, budget, vaultLeft,
    vaultText: vaultText(vaultLeft, budget), landscapers: landscapersAt(scenario, at), t: at,
  });
}

// Pure Expected / Actual comparison per step.
// observeSteps turns a list of normalised events (from a fixture in Simulate, from the subgraph in Real run) into
// one observation per expected step; compareStep gives the status of one step:
// 'matched' | 'pending' | 'diverged' | 'not_indexed' | 'not_run'. Displayed labels come from the copy table.
import { t } from '../copy/en.js';
import { applyTarget, stateName, toState } from './escrow-states.js';
import { EVENT_TO_STATE } from './graph-model.js';
import { STEP_TYPES } from './scenarios.js';

export const COMPARISON = Object.freeze({
  MATCHED: 'matched',
  PENDING: 'pending',
  DIVERGED: 'diverged',
  NOT_INDEXED: 'not_indexed',
  NOT_RUN: 'not_run',
  LIVE_UNAVAILABLE: 'live_unavailable',
});

/**
 * State of the Live run that fills the Actual column: 'notStarted' (no Real run yet),
 * 'unavailable' (Live cannot be read and no Live data arrived), 'running' or 'done'. Without Live data (the first
 * two), no step is ever Matched: the Simulate replay alone is never a match.
 */
export const LIVE_STATUS = Object.freeze({
  NOT_STARTED: 'notStarted',
  UNAVAILABLE: 'unavailable',
  RUNNING: 'running',
  DONE: 'done',
});
const NO_LIVE_DATA = new Set([LIVE_STATUS.NOT_STARTED, LIVE_STATUS.UNAVAILABLE]);

export const COMPARISON_LABEL_KEY = Object.freeze({
  matched: 'compare.matched',
  pending: 'compare.pending',
  diverged: 'compare.diverged',
  not_indexed: 'compare.notIndexed',
  not_run: 'compare.notRun',
  live_unavailable: 'compare.liveUnavailable',
});

/** Icon of each status (never colour alone: icon + word). */
export const COMPARISON_ICON = Object.freeze({
  matched: 'check',
  pending: 'pending',
  diverged: 'help',
  not_indexed: 'dot',
  not_run: 'dot',
  live_unavailable: 'dot',
});

function stateMatches(expected, actual) {
  if (expected.state === null || expected.state === undefined) return true;
  return toState(actual.state) === toState(expected.state);
}

/**
 * Status of one step.
 * @param {{id:string, event?:string|null, state?:string|null, type?:string, reason?:string}} expected
 * @param {{event:string|null, state?:number|string|null, txHash?:string|null, rejected?:boolean, reason?:string|null}|null} actual
 * @param {{mode:'simulate'|'live', ran:boolean, liveIndexed?:boolean, attemptsFromReceipts?:boolean}} ctx
 *   attemptsFromReceipts (Your wallet): a rejected step is Matched by the visitor's reverted receipt and its decoded
 *   reason; it stays Pending until then. A reverted receipt whose reason the wallet hid reads like Real run
 *   ('Not indexed · state unchanged').
 */
export function compareStep(expected, actual, ctx) {
  if (!ctx || !ctx.ran) return COMPARISON.NOT_RUN;
  if (expected.type === STEP_TYPES.REJECTED) {
    if (ctx.mode === 'live' && actual && actual.rejected && actual.reason) {
      // Your wallet: the visitor's own reverted transaction (receipt status 0x0, reason from an eth_call replay).
      return actual.reason === expected.reason && stateMatches(expected, actual) ? COMPARISON.MATCHED : COMPARISON.DIVERGED;
    }
    // Your wallet, before the visitor's attempt has a receipt: the step waits for it (never 'Not indexed' by itself).
    if (ctx.mode === 'live' && ctx.attemptsFromReceipts && !(actual && actual.rejected)) return COMPARISON.PENDING;
    if (ctx.mode === 'live') {
      // A reverted call emits no event: the subgraph has nothing to index. 'Not indexed' only when a later read
      // confirms that the state did not change; otherwise the step stays pending.
      if (!actual || !ctx.liveIndexed) return COMPARISON.PENDING;
      if (actual.event) return COMPARISON.DIVERGED;
      return stateMatches(expected, actual) ? COMPARISON.NOT_INDEXED : COMPARISON.DIVERGED;
    }
    if (!actual) return COMPARISON.PENDING;
    return actual.rejected && actual.reason === expected.reason && stateMatches(expected, actual)
      ? COMPARISON.MATCHED
      : COMPARISON.DIVERGED;
  }
  if (!actual) return COMPARISON.PENDING;
  if ((actual.event ?? null) !== (expected.event ?? null)) return COMPARISON.DIVERGED;
  // Your wallet (S5): the expected caller is the visitor (the DAO's own refund); the same event sent by someone else
  // (the Reactive CRON was faster) is not this step.
  if (actual.caller === 'other') return COMPARISON.DIVERGED;
  return stateMatches(expected, actual) ? COMPARISON.MATCHED : COMPARISON.DIVERGED;
}

/** Displayed label of a status. */
export function comparisonLabel(status) {
  return t(COMPARISON_LABEL_KEY[status]);
}

/** Actual-cell note of a rejected attempt in Real run: 'Not indexed · state unchanged (LOCKED)'. */
export function liveRejectedNote(expected) {
  return t('step.attemptRejected.liveNote', { state: expected.state ?? t('common.unknown') });
}

const MATCHABLE = new Set([STEP_TYPES.TRANSITION, STEP_TYPES.SKIPPED]);

/**
 * One observation per expected step, from normalised events in chain order
 * ({ name, escrowId, txHash, timestamp, args, contract, chain }).
 * - transition / skipped steps match, in order, the next event with the expected name;
 * - wait and rejected steps read the state of the current escrow just before the next matched step, or at the end
 *   of the events when `confirmed` (the whole story is known: a fixture, or a later Live read);
 * - a rejected step is marked rejected only when `attempts` (fixture annotation, or the visitor's reverted receipt in
 *   Your wallet; never an ABI event) holds it. An attempt with a block time reads the state at that time: a later
 *   close (S3: the CRON refund after the forged attempt) is not the state the attempt left;
 * - `held` (Your wallet, S4): wait steps that only the engine's checkpoint can observe (`attempts` entries with
 *   `checkpoint: true` and the time of the check). Until it exists they stay unobserved (Pending); then the state is
 *   read at that time, so the CRON refund after the new deadline does not overwrite what the check saw. Never rejected.
 * - `callerSteps` (Your wallet, S5): transition steps whose caller must be the visitor. The subgraph keeps no caller:
 *   the engine settles it from the visitor's receipt (`attempts` entries with `caller: true` and the visitor's
 *   txHash, or null when the CRON was faster). Until then the step stays unobserved (Pending); then the observation
 *   carries `caller: 'visitor'` (the indexed event is the visitor's transaction) or 'other'.
 * @returns {Record<string, object|null>}
 */
export function observeSteps(steps, events, { attempts = [], confirmed = false, held = [], callerSteps = [] } = {}) {
  const states = {};
  let last = null;
  let cursor = 0;
  const heldSet = new Set(held);
  const callerSet = new Set(callerSteps);
  const attemptOf = (step) => {
    if (step.type === STEP_TYPES.REJECTED) return attempts.find((a) => a.step === step.id && !a.checkpoint && !a.caller) ?? null;
    if (step.type === STEP_TYPES.WAIT && heldSet.has(step.id)) return attempts.find((a) => a.step === step.id && a.checkpoint) ?? null;
    return null;
  };
  const apply = (until) => {
    for (; cursor < until; cursor += 1) {
      const ev = events[cursor];
      if (ev.escrowId === undefined || ev.escrowId === null) continue;
      last = String(ev.escrowId);
      const target = EVENT_TO_STATE[ev.name];
      if (target) states[last] = applyTarget(states[last] ?? null, toState(target)).state;
    }
  };

  const matchAt = [];
  let search = 0;
  // Two steps in a row expecting the same event are two moments (E5: three CRON ticks, each refunding several escrows
  // in one block, one transaction each): the next step only matches an event of a later block than the step before.
  let prev = null;
  const timeOf = (ev) => (Number.isFinite(Number(ev?.timestamp)) && ev?.timestamp !== null ? Number(ev.timestamp) : null);
  for (const step of steps) {
    if (!MATCHABLE.has(step.type)) {
      matchAt.push(null);
      continue;
    }
    const sameMoment = (ev) => prev !== null && prev.name === step.event && prev.time !== null && timeOf(ev) !== null && timeOf(ev) <= prev.time;
    const j = search === Infinity ? -1 : events.findIndex((ev, k) => k >= search && ev.name === step.event && !sameMoment(ev));
    matchAt.push(j);
    if (j >= 0) prev = { name: events[j].name, time: timeOf(events[j]) };
    search = j >= 0 ? j + 1 : Infinity; // an unseen step blocks the next ones: order is part of the story
  }

  const out = {};
  steps.forEach((step, i) => {
    if (MATCHABLE.has(step.type)) {
      const j = matchAt[i];
      if (j < 0) {
        out[step.id] = null;
        return;
      }
      const claim = callerSet.has(step.id) ? attempts.find((a) => a.step === step.id && a.caller) ?? null : null;
      if (callerSet.has(step.id) && !claim) {
        out[step.id] = null;
        return;
      }
      apply(j + 1);
      const ev = events[j];
      const caller = claim
        ? (claim.txHash && String(ev.txHash ?? '').toLowerCase() === String(claim.txHash).toLowerCase() ? 'visitor' : 'other')
        : null;
      out[step.id] = Object.freeze({
        ...(caller ? { caller } : {}),
        event: ev.name,
        state: states[String(ev.escrowId)] ?? null,
        escrowId: String(ev.escrowId),
        txHash: ev.txHash ?? null,
        timestamp: ev.timestamp ?? null,
        contract: ev.contract ?? null,
        chain: ev.chain ?? 'sepolia',
        args: ev.args ?? {},
        // Seen by a direct read of the chain, not indexed yet (logic/subgraph-lag.js): no hash, no time of its own.
        ...(ev.chainOnly ? { chainOnly: true } : {}),
      });
      return;
    }
    // A wait or a rejected attempt is read only once every earlier step was seen: before the lock is indexed, there
    // is no state to confirm, so the step stays unobserved (Pending), never Diverged.
    if (matchAt.some((j, k) => k < i && j !== null && j < 0)) {
      out[step.id] = null;
      return;
    }
    // S4 in Your wallet: a held wait step waits for the engine's checkpoint, whatever the subgraph already shows.
    if (heldSet.has(step.id) && step.type === STEP_TYPES.WAIT && !attemptOf(step)) {
      out[step.id] = null;
      return;
    }
    const next = matchAt.findIndex((j, k) => k > i && j !== null && j >= 0);
    const blocked = matchAt.some((j, k) => k > i && j !== null && j < 0) && next < 0;
    if (next >= 0) {
      // Stop before the whole transaction of the next step (claimFallback emits FundsReleased then FallbackClaimed).
      let stop = matchAt[next];
      const tx = events[stop].txHash;
      while (tx && stop - 1 >= cursor && events[stop - 1].txHash === tx) stop -= 1;
      apply(stop);
    }
    // A receipt of the visitor (Your wallet) is observed at once: the state is read at its block time, so later
    // steps not seen yet do not block it.
    else if (confirmed && (!blocked || attemptOf(step))) {
      const at = Number(attemptOf(step)?.timestamp);
      const after = Number.isFinite(at) && at > 0
        ? events.findIndex((ev, k) => k >= cursor && Number(ev.timestamp) > at) : -1;
      apply(after >= 0 ? after : events.length);
    }
    else {
      out[step.id] = null;
      return;
    }
    const attempt = attemptOf(step);
    out[step.id] = Object.freeze({
      event: null,
      state: last !== null ? states[last] ?? null : null,
      escrowId: last,
      txHash: attempt ? attempt.txHash ?? null : null,
      timestamp: attempt ? attempt.timestamp : null,
      contract: attempt ? attempt.contract : null,
      chain: 'sepolia',
      args: {},
      rejected: Boolean(attempt) && step.type === STEP_TYPES.REJECTED,
      reason: attempt ? attempt.reason : null,
    });
  });
  return out;
}

/**
 * Live status of a screen from its Live run: 'unavailable' only when Live cannot be read and no Live data arrived
 * (rows already received keep their Actual); otherwise 'notStarted', 'running' or 'done'.
 * @param {{ ran:boolean, indexed?:boolean }|null} live
 * @param {{ unavailable?:boolean, done?:boolean }} [opts]
 */
export function liveStatusOf(live, { unavailable = false, done = false } = {}) {
  if (!live || !live.ran) return unavailable ? LIVE_STATUS.UNAVAILABLE : LIVE_STATUS.NOT_STARTED;
  return done ? LIVE_STATUS.DONE : LIVE_STATUS.RUNNING;
}

/** Expected state of a step: ABI code (logic/escrow-states.js) and ABI name, never an event name. */
export function expectedStateOf(step) {
  const code = toState(step.state);
  return Object.freeze({ code, name: stateName(code), event: step.event ?? null });
}

/**
 * Rows of the steps panel. Expected column: the Simulate observations revealed so far; Actual column: the Real run
 * observations only (never simulated data). The status always compares Expected with Actual, whatever the mode:
 * before Real run (or when Live is unavailable with no Live data) it is 'not_run' (or 'live_unavailable'), never
 * 'matched'.
 * @param {object} scenario catalog entry (logic/scenarios.js)
 * @param {{ mode:'simulate'|'live',
 *   sim: { ran:boolean, observations:Record<string, object|null>, revealed:number },
 *   live: { ran:boolean, observations:Record<string, object|null>, indexed:boolean },
 *   liveStatus?: 'notStarted'|'unavailable'|'running'|'done',
 *   expectedObservations?: Record<string, object|null>|null,
 *   notRunOnTestnet?: boolean, attemptsFromReceipts?: boolean }} runs
 * - expectedObservations: observations of the scenario fixture (sim-source.js simulateScenario). In Real run, the
 *   Expected column is the whole fixture, exactly the one Simulate shows once Done, whatever the subgraph returns;
 *   in Simulate it is revealed step by step (sim.revealed).
 * - notRunOnTestnet: the scenario has no testnet escrow (config/live-scenarios.json): Actual reads
 *   'Not run on testnet yet' and nothing from Live is used.
 * - attemptsFromReceipts (Your wallet): rejected steps come from the visitor's receipts (compareStep).
 * @returns {Array<{ step, stepId, index, expectedObs, actualObs, status, expected, actual:{status,label} }>}
 */
export function buildRows(scenario, { mode, sim, live, liveStatus, expectedObservations, notRunOnTestnet = false, attemptsFromReceipts = false }) {
  const status0 = liveStatus ?? liveStatusOf(live);
  return scenario.steps.map((step, i) => {
    const expectedObs = mode === 'live' && expectedObservations !== undefined
      ? (expectedObservations ? expectedObservations[step.id] ?? null : null)
      : (sim && sim.ran && i < sim.revealed ? sim.observations[step.id] ?? null : null);
    const actualObs = !notRunOnTestnet && live && live.ran ? live.observations[step.id] ?? null : null;
    if (notRunOnTestnet && scenario.live) {
      return Object.freeze({
        step,
        stepId: step.id,
        index: i,
        mode,
        expectedObs,
        actualObs: null,
        status: COMPARISON.NOT_RUN,
        notRunOnTestnet: true,
        expected: expectedStateOf(step),
        actual: Object.freeze({ status: COMPARISON.NOT_RUN, label: t('live.notRunOnTestnet') }),
      });
    }
    let status;
    if (!scenario.live) status = COMPARISON.NOT_RUN;
    else if (status0 === LIVE_STATUS.UNAVAILABLE) status = COMPARISON.LIVE_UNAVAILABLE;
    else if (status0 === LIVE_STATUS.NOT_STARTED || !live || !live.ran) status = COMPARISON.NOT_RUN;
    else status = compareStep(step, actualObs, { mode: 'live', ran: true, liveIndexed: live.indexed, attemptsFromReceipts });
    // Guard: no Live data, no match.
    if (NO_LIVE_DATA.has(status0) && status === COMPARISON.MATCHED) status = COMPARISON.NOT_RUN;
    // Live unavailable: 'Live is unavailable' is shown once, in the Actual column; the status column stays neutral
    // (null = empty cell), never a second copy of the same label.
    const rowStatus = status === COMPARISON.LIVE_UNAVAILABLE ? null : status;
    return Object.freeze({
      step,
      stepId: step.id,
      index: i,
      mode,
      expectedObs,
      actualObs,
      status: rowStatus,
      expected: expectedStateOf(step),
      actual: Object.freeze({ status, label: comparisonLabel(status) }),
    });
  });
}

/** Rows of a comparison (contract name): same as buildRows. */
export const compareSteps = buildRows;

/**
 * Footer of the steps panel. 'n of N steps matched' only once Live data exists (liveStatus 'running' or 'done');
 * Not indexed counts as matched (it is the expected Live outcome of a revert).
 * liveStatus is required (second argument, as a string or as `{ liveStatus }`): it is never deduced from the rows.
 * @param {Array<object>} rows
 * @param {string|{ liveStatus:string }} liveStatusArg
 * @returns {{ kind:'notRun'|'liveUnavailable'|'partial'|'allMatched', matched:number, total:number, text:string }}
 */
export function summarize(rows, liveStatusArg) {
  const status0 = liveStatusArg !== null && typeof liveStatusArg === 'object' ? liveStatusArg.liveStatus : liveStatusArg;
  if (status0 === undefined || status0 === null) {
    throw new TypeError('summarize(rows, liveStatus): liveStatus is required');
  }
  if (!Object.values(LIVE_STATUS).includes(status0)) {
    throw new TypeError(`summarize(rows, liveStatus): unknown liveStatus "${String(status0)}"`);
  }
  const total = rows.length;
  if (status0 === LIVE_STATUS.UNAVAILABLE) {
    return Object.freeze({ kind: 'liveUnavailable', matched: 0, total, text: t('compare.summary.liveUnavailable') });
  }
  if (status0 === LIVE_STATUS.NOT_STARTED) {
    return Object.freeze({ kind: 'notRun', matched: 0, total, text: t('compare.summary.notRun') });
  }
  const matched = rows.filter((r) => r.status === COMPARISON.MATCHED || r.status === COMPARISON.NOT_INDEXED).length;
  const kind = total > 0 && matched === total ? 'allMatched' : 'partial';
  return Object.freeze({ kind, matched, total, text: t('compare.summary', { matched, total }) });
}

/** Summary of a comparison (contract name): same as summarize. */
export const summarizeComparison = summarize;

/** First diverged row, or null. */
export function firstDiverged(rows) {
  return rows.find((r) => r.status === COMPARISON.DIVERGED) ?? null;
}

/** ABI state name of an observation (for compact badges), or null. */
export function observedStateName(obs) {
  return obs ? stateName(toState(obs.state)) : null;
}

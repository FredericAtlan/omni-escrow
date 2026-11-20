// Typical time of each step of a 'Your wallet' run, shown next to the step in the panel's checklist, and the stopwatch
// of the step in progress. Ranges in seconds [typical low, typical high], from the scenario's own timings
// (logic/wallet.js) and the runs measured on testnet (Reactive pays 12 to 40 s after the proof; the CRON ticks about
// every 2 minutes and can be late on testnet). Pure module (node --test).
import {
  CRON_PERIOD_S, EXTEND_FIRST_DEADLINE_S, FORGED_REFUND_DEADLINE_S, HOLD_AFTER_OLD_S, REFUND_DEADLINE_S, STALL_AFTER_S,
} from './wallet.js';

/** One confirmation in the wallet, then one Sepolia block (about 12 s). */
const ONE_TX = Object.freeze([10, 30]);
/** Reactive's release after an accepted proof (callback from Lasna). */
const REACTIVE_PAYS = Object.freeze([15, 180]);
/** From a passed deadline to the CRON's refund: at most one period, more when the testnet is slow. */
const NEXT_TICK = Object.freeze([10, CRON_PERIOD_S + 60]);

const BY_ACTION = Object.freeze({
  approve: ONE_TX, lock: ONE_TX, reapprove: ONE_TX, relock: ONE_TX, submit: ONE_TX, forge: ONE_TX, extend: ONE_TX,
  refund: ONE_TX, record: ONE_TX, claim: ONE_TX, resync: ONE_TX, late: ONE_TX, topup: ONE_TX,
  sign: Object.freeze([3, 15]),
  batch: Object.freeze([15, 180]),
  faucet: Object.freeze([60, 180]),
  release: REACTIVE_PAYS,
  expire: Object.freeze([60, 60 + NEXT_TICK[1]]),
  hold: Object.freeze([EXTEND_FIRST_DEADLINE_S + HOLD_AFTER_OLD_S - 60, EXTEND_FIRST_DEADLINE_S + HOLD_AFTER_OLD_S]),
  delay: Object.freeze([300, 330]),
  stall: Object.freeze([STALL_AFTER_S - 60, STALL_AFTER_S]),
  watch: REACTIVE_PAYS,
});

/** The final wait ('watch') depends on what the scenario waits for. */
const WATCH_BY_SCENARIO = Object.freeze({
  S2: Object.freeze([REFUND_DEADLINE_S + NEXT_TICK[0], REFUND_DEADLINE_S + NEXT_TICK[1]]),
  S3: Object.freeze([FORGED_REFUND_DEADLINE_S - 30, FORGED_REFUND_DEADLINE_S + NEXT_TICK[1]]),
  S4: Object.freeze([60, 240]),
  S5: ONE_TX,
  E1: ONE_TX,
  E4: Object.freeze([60, 240]),
  E5: Object.freeze([3 * CRON_PERIOD_S, 3 * CRON_PERIOD_S + 240]),
});

/** Typical range of a step of a scenario, in seconds, or null for an unknown step. */
export function typicalRange(scenarioId, action) {
  if (action === 'watch' && WATCH_BY_SCENARIO[scenarioId]) return WATCH_BY_SCENARIO[scenarioId];
  return BY_ACTION[action] ?? null;
}

/**
 * Typical duration of a whole run, in minutes [low, high]: the sum of the typical ranges of its steps, the low end
 * rounded to the nearest minute, the high end rounded up. So the announced range never undercuts its own steps.
 * @param {string} scenarioId
 * @param {string[]} actions the steps of the run, in order (logic/wallet-scripts.js)
 */
export function runMinutes(scenarioId, actions) {
  let lo = 0, hi = 0;
  for (const a of actions) {
    const r = typicalRange(scenarioId, a);
    if (r) { lo += r[0]; hi += r[1]; }
  }
  return Object.freeze([Math.round(lo / 60), Math.ceil(hi / 60)]);
}

const minutes = (s) => {
  const m = s / 60;
  return Number.isInteger(m) ? String(m) : m.toFixed(1).replace(/\.0$/, '');
};

/** '~15 s', '10–30 s', '1–4 min', '~5 min': the typical time of a step, short. */
export function typicalLabel(range) {
  if (!range) return '';
  const [lo, hi] = range;
  if (hi < 60) return lo === hi ? `~${hi} s` : `${lo}–${hi} s`;
  if (lo < 60) return `${lo} s–${minutes(hi)} min`;
  const a = minutes(Math.round(lo / 30) * 30);
  const b = minutes(Math.round(hi / 30) * 30);
  return a === b ? `~${a} min` : `${a}–${b} min`;
}

/** Stopwatch text: '0:07', '2:45', '12:03'. */
export function stopwatch(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** True once the step has taken longer than its typical high bound (the panel then says it is slower than usual). */
export function overTypical(range, seconds) {
  return Boolean(range) && Number(seconds) > range[1];
}

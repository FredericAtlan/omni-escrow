// Deadline passed, refund not seen yet: the honest 'waiting for the cron' state of a step and the time elapsed since
// its deadline. Pure module (node --test): no React, no implicit clock; `now` is always passed in (seconds).
// The refund logic itself is unchanged: the Reactive CRON refunds an expired LOCKED escrow, usually within a few
// minutes, sometimes up to 30 on testnet. This module only words the wait.
import { STATE, toState } from './escrow-states.js';
import { t } from '../copy/en.js';

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

const NOT_WAITING = Object.freeze({ waiting: false, elapsedSec: 0 });

/**
 * Is an escrow past its deadline and still open (not released, not refunded)?
 * waiting is true if and only if the state is LOCKED (1) or VERIFIED (4) and now > deadline; false for RELEASED (2) and
 * REFUNDED (3), and false before or at the deadline. deadline and now are Unix seconds (number, numeric string or bigint).
 * @param {{ state: number|string|null, deadline: number|string|bigint|null, now: number }} input
 * @returns {{ waiting: boolean, elapsedSec: number }}
 */
export function deadlineWait({ state, deadline, now } = {}) {
  const code = toState(state);
  if (code !== STATE.LOCKED && code !== STATE.VERIFIED) return NOT_WAITING;
  const d = Number(deadline);
  const n = Number(now);
  if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(n) || n <= d) return NOT_WAITING;
  return Object.freeze({ waiting: true, elapsedSec: Math.floor(n - d) });
}

/**
 * Time since the deadline, in English: seconds under a minute, whole minutes (rounded down) under an hour, then hours,
 * then days. '7 min since deadline', '2 h since deadline'.
 */
export function formatSinceDeadline(elapsedSec) {
  const s = Math.max(0, Math.floor(Number(elapsedSec) || 0));
  if (s < MINUTE) return t('cron.since.sec', { n: s });
  if (s < HOUR) return t('cron.since.min', { n: Math.floor(s / MINUTE) });
  if (s < DAY) return t('cron.since.h', { n: Math.floor(s / HOUR) });
  return t('cron.since.d', { n: Math.floor(s / DAY) });
}

/** ABI state of a plan step card, from its status (logic/plan.js STEP_STATUS) when the step carries no state code. */
const STATE_OF_STATUS = Object.freeze({
  LOCKED: STATE.LOCKED, DEADLINE_PASSED: STATE.LOCKED, APPROVED: STATE.VERIFIED, PAID: STATE.RELEASED, REFUNDED: STATE.REFUNDED,
});

/**
 * Cron wait of a plan step card at `nowSec`. The status (possibly merged with the chain state, 'Your wallet') wins over
 * the indexed state code: a step already PAID or REFUNDED never waits. Only a LOCKED step (no approval) is shown as
 * waiting for the cron: an approved step past its deadline is not refunded, it waits for its release.
 * @returns {{ waiting: boolean, elapsedSec: number, text: string|null, since: string|null }}
 */
export function stepCronWait(step, nowSec) {
  const fromStatus = step?.status ? STATE_OF_STATUS[step.status] ?? null : null;
  const state = fromStatus ?? toState(step?.state ?? null);
  if (state !== STATE.LOCKED) return Object.freeze({ ...NOT_WAITING, text: null, since: null });
  const wait = deadlineWait({ state, deadline: step?.deadline ?? null, now: nowSec });
  if (!wait.waiting) return Object.freeze({ ...NOT_WAITING, text: null, since: null });
  return Object.freeze({ ...wait, text: t('cron.waiting'), since: formatSinceDeadline(wait.elapsedSec) });
}

/**
 * Copy key of the cron delay sentence for a page that follows a plan: set as soon as one step is past its deadline
 * and still waits for its refund, null otherwise.
 */
export function planCronNoteKey(steps, nowSec) {
  return (Array.isArray(steps) ? steps : []).some((s) => stepCronWait(s, nowSec).waiting) ? 'cron.delay' : null;
}

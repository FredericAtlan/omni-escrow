// Timeline of a signed plan (pure logic: no React, no window, no network, importable by node --test).
// The timeline lays out, in minutes after the lock, every escrow of the plan (principal and penalty tranches) and the
// stretches where the amount still due to the Trade shrinks as tranches go back to the Homeowner. Ladder and penalty
// rules: signed-plan contract, sections 4.1 and 4.2. Every text is a copy key (component).
import { normalizeSignedPlan, validateSignedPlan } from './signed-plan.js';
import { ladderEscrows } from './signed-plan-ladder.js';
import { ROLES } from './signed-plan-sign.js';
import { PLAN_CAP_BASE_UNITS } from './plan-builder.js';
import { t } from '../copy/en.js';

/** Escrow status (STEP_STATUS of logic/plan.js) to point state. Other statuses (LOCKED, DEADLINE_PASSED, none) are 'planned'. */
const STATE_BY_STATUS = Object.freeze({ PAID: 'done', REFUNDED: 'late', APPROVED: 'now' });

const SIGN_KEYS = Object.freeze({
  homeowner: 'signed.timeline.sign.homeowner',
  trade: 'signed.timeline.sign.trade',
  approver: 'signed.timeline.sign.approver',
});

/** Number of tranches of one step already due at a minute: tranche j (1..K) is due at plannedMinutes + (j − 1) × everyMinutes. */
function tranchesDueBy(step, penalty, minute) {
  let count = 0;
  for (let j = 0; j < penalty.tranches; j += 1) {
    if (step.plannedMinutes + j * penalty.everyMinutes <= minute) count += 1;
  }
  return count;
}

/**
 * Timeline of a plan. Returns null when the plan is not valid (same rule as the form).
 * Result (frozen): { before: [{ id, kind: 'sign'|'lock', role?, label }],
 *   axis: { endMinute, points: [{ id, minute, kind: 'tranche'|'main', n, label, amountBaseUnits, state }],
 *           segments: [{ fromMinute, toMinute, lostPercent, label }] } }
 * - statuses: null, or one status per escrow in ladderEscrows order ('LOCKED' | 'APPROVED' | 'PAID' | 'REFUNDED' |
 *   'DEADLINE_PASSED' | null). State: PAID → 'done', REFUNDED → 'late', APPROVED → 'now', otherwise 'planned'.
 * - n: 1-based position of the escrow in ladderEscrows order (the same index as statuses).
 * - Points are sorted by minute (ties keep the ladder order). endMinute: the latest final date of the steps.
 * - Segments: from 0 to the first tranche date, lostPercent 0 ('paid in full'); then one segment between two
 *   consecutive tranche dates, lostPercent = share of the step already returned at its start (the largest one over the
 *   steps); the last one runs up to endMinute ('final date'). A plan without tranches has two segments: paid in full up
 *   to the planned date, then up to the final date.
 * @param {object} plan SignedPlan (contract section 4.1)
 * @param {number} decimals token decimals
 * @param {{ statuses?: Array<string|null>|null }} [opts]
 */
export function planTimeline(plan, decimals, { statuses = null } = {}) {
  const p = normalizeSignedPlan(plan);
  if (!p || !validateSignedPlan(p, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }).ok) return null;

  const before = Object.freeze([
    ...ROLES.map((role) => Object.freeze({ id: `sign.${role}`, kind: 'sign', role, label: t(SIGN_KEYS[role]) })),
    Object.freeze({ id: 'lock', kind: 'lock', label: t('signed.timeline.lock') }),
  ]);

  const escrows = ladderEscrows(p, decimals);
  const points = escrows
    .map((e, i) => {
      const status = Array.isArray(statuses) ? (statuses[i] ?? null) : null;
      return Object.freeze({
        id: `escrow-${i + 1}`,
        minute: e.deadlineMinutes,
        kind: e.kind === 'main' ? 'main' : 'tranche',
        n: i + 1,
        label: e.label,
        amountBaseUnits: e.amountBaseUnits,
        state: STATE_BY_STATUS[status] ?? 'planned',
      });
    })
    .sort((a, b) => a.minute - b.minute || a.n - b.n);

  const endMinute = Math.max(...p.steps.map((s) => s.finalMinutes));
  const firstPlanned = Math.min(...p.steps.map((s) => s.plannedMinutes));
  const { penalty } = p;
  const lostAt = (minute) => (penalty.tranches === 0
    ? 0
    : Math.max(...p.steps.map((s) => penalty.percent * tranchesDueBy(s, penalty, minute))));

  // Cut minutes: the distinct tranche dates, in order.
  const cuts = [...new Set(escrows.filter((e) => e.kind === 'tranche').map((e) => e.deadlineMinutes))].sort((a, b) => a - b);
  const segments = [];
  segments.push({
    fromMinute: 0,
    toMinute: cuts.length ? cuts[0] : firstPlanned,
    lostPercent: 0,
    label: t('signed.timeline.segment.paid'),
  });
  if (cuts.length === 0) {
    segments.push({ fromMinute: firstPlanned, toMinute: endMinute, lostPercent: 0, label: t('signed.timeline.segment.final') });
  } else {
    cuts.forEach((minute, k) => {
      const last = k === cuts.length - 1;
      segments.push({
        fromMinute: minute,
        toMinute: last ? endMinute : cuts[k + 1],
        lostPercent: lostAt(minute),
        label: last ? t('signed.timeline.segment.final') : t('signed.timeline.segment.lost', { percent: lostAt(minute) }),
      });
    });
  }

  return Object.freeze({
    before,
    axis: Object.freeze({
      endMinute,
      points: Object.freeze(points),
      segments: Object.freeze(segments.map((s) => Object.freeze(s))),
    }),
  });
}

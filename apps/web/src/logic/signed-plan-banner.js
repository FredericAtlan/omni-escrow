// Banner of a signed plan on the tracking page (pure logic: no React, no window, no network, importable by node --test).
// The banner shows that the three parties signed the plan and, step by step, what is paid, given back or still locked.
// Contract: signed-plan contract, sections 4.1 to 4.3 and 5 (row bannerView). Every text is a copy key (component).
import { normalizeSignedPlan, planHash } from './signed-plan.js';
import { ROLES, signatureStatus } from './signed-plan-sign.js';
import { ladderEscrows, ladderOutcome } from './signed-plan-ladder.js';

/**
 * Units of the token as a decimal text, without float and without useless zeros: 500000n with 6 decimals → '0.5'.
 * @param {bigint|number|string} units base units
 * @param {number} decimals token decimals
 */
export function formatBaseUnits(units, decimals) {
  const value = BigInt(units);
  const unit = 10n ** BigInt(decimals);
  const whole = value / unit;
  const frac = (value % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Short form of a hexadecimal text or an address: '0x1234…abcd'. The full text stays in the caller's title. */
export function shortHex(value, head = 6, tail = 4) {
  const text = String(value ?? '');
  return text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text;
}

/**
 * input = { agreement, decimals, escrows }
 *   agreement : { plan, signatures } read from the tracking link (may be null)
 *   escrows   : the rows of the page, in blocking order: [{ escrowId, status }]
 * Returns null when agreement is null. Otherwise a frozen view:
 * {
 *   hash,                       // planHash(plan)
 *   revision,                   // revision of the plan shown
 *   status,                     // signatureStatus(plan, hash, signatures)
 *   matches,                    // escrows.length === ladderEscrows(plan, decimals).length
 *   outcome,                    // ladderOutcome(plan, decimals, escrows.map(e => e.status)) ; null when !matches
 *   parties: [{ role, address, signed: boolean }],
 * }
 */
export function bannerView(input = {}) {
  const { agreement, decimals, escrows = [] } = input;
  if (!agreement) return null;
  const plan = normalizeSignedPlan(agreement.plan);
  if (!plan) return null;
  const hash = planHash(plan);
  const status = signatureStatus(plan, hash, agreement.signatures ?? {});
  const matches = escrows.length === ladderEscrows(plan, decimals).length;
  const outcome = matches
    ? ladderOutcome(plan, decimals, escrows.map((e) => e?.status ?? null))
    : null;
  const parties = ROLES.map((role) => Object.freeze({
    role,
    address: plan[role],
    signed: status[role] === 'valid',
  }));
  return Object.freeze({
    hash,
    revision: plan.revision,
    status,
    matches,
    outcome,
    parties: Object.freeze(parties),
  });
}

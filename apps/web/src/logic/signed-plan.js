// Signed plan, data model (pure logic: no React, no window, no network, importable by node --test). A plan is the
// schedule of a home project agreed by three parties (homeowner, trade, approver) before any money is locked. Its
// shape, its validation rules and its fingerprint follow the signed-plan contract (
// sections 4.1 and 4.2). Amounts are decimal texts in token units here; base units (bigint) appear only in results.
import { keccakHex, parseAmount } from './plan-builder.js';

export const SIGNED_PLAN_VERSION = 1;
export const MAX_SIGNED_STEPS = 4;
export const MAX_TRANCHES = 3;
export const MIN_ESCROW_BASE_UNITS = 10_000n;
export const MAX_NAME_LENGTH = 60;
export const MAX_STEP_LABEL_LENGTH = 40;

/** Most escrows of a plan: steps × (1 + tranches) (one principal and one escrow per tranche, contract section 4.2). */
const MAX_ESCROWS = 10;
/** tranches × percent may not exceed this share (in percent): the artisan always keeps at least half of a step. */
const MAX_PENALTY_SHARE = 50;
const MAX_PERCENT = 20;
const MAX_REVISION = 99;
const DEFAULT_CHAIN_ID = 11155111;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string';
const lowerText = (s) => s.trim().toLowerCase();

function normalizeStep(s) {
  if (!isObject(s) || !isStr(s.label) || !isStr(s.amount) || !isNum(s.plannedMinutes) || !isNum(s.finalMinutes)) return null;
  return Object.freeze({
    label: s.label.trim(),
    amount: s.amount.trim(),
    plannedMinutes: s.plannedMinutes,
    finalMinutes: s.finalMinutes,
  });
}

function normalizePenalty(p) {
  if (!isObject(p) || !isNum(p.tranches) || !isNum(p.percent) || !isNum(p.everyMinutes)) return null;
  return Object.freeze({ tranches: p.tranches, percent: p.percent, everyMinutes: p.everyMinutes });
}

/** Plan with nothing missing: one empty step, two tranches of 5 % every 10 minutes, revision 1, no previous version. */
export function emptySignedPlan({ escrow = '', chainId = DEFAULT_CHAIN_ID, homeowner = '' } = {}) {
  return normalizeSignedPlan({
    v: SIGNED_PLAN_VERSION,
    chainId,
    escrow,
    name: '',
    homeowner,
    trade: '',
    approver: '',
    steps: [{ label: '', amount: '', plannedMinutes: 30, finalMinutes: 60 }],
    penalty: { tranches: 2, percent: 5, everyMinutes: 10 },
    revision: 1,
    previous: null,
  });
}

/**
 * Puts any object into the shape of the contract (section 4.1): keys in canonical order, addresses in lower case,
 * texts trimmed, numbers as JavaScript numbers. Returns null when a key is missing or has the wrong type. Business
 * rules are not checked here (validateSignedPlan). The result is frozen, with its steps and penalty.
 */
export function normalizeSignedPlan(input) {
  if (!isObject(input)) return null;
  if (!isNum(input.v) || !isNum(input.chainId) || !isNum(input.revision)) return null;
  if (!isStr(input.escrow) || !isStr(input.name) || !isStr(input.homeowner) || !isStr(input.trade) || !isStr(input.approver)) return null;
  if (!(input.previous === null || isStr(input.previous))) return null;
  if (!Array.isArray(input.steps)) return null;
  const steps = input.steps.map(normalizeStep);
  if (steps.some((s) => s === null)) return null;
  const penalty = normalizePenalty(input.penalty);
  if (!penalty) return null;
  return Object.freeze({
    v: input.v,
    chainId: input.chainId,
    escrow: lowerText(input.escrow),
    name: input.name.trim(),
    homeowner: lowerText(input.homeowner),
    trade: lowerText(input.trade),
    approver: lowerText(input.approver),
    steps: Object.freeze(steps),
    penalty,
    revision: input.revision,
    previous: input.previous === null ? null : lowerText(input.previous),
  });
}

/**
 * Validation of a plan. errors: [{ field, index?, code }]; totalBaseUnits: sum of the valid amounts (bigint).
 * opts = { decimals, capBaseUnits }. Codes: those of the contract, plus INVALID_SHAPE when the input is not a plan.
 */
export function validateSignedPlan(plan, { decimals, capBaseUnits } = {}) {
  const p = normalizeSignedPlan(plan);
  if (!p) return Object.freeze({ ok: false, errors: Object.freeze([Object.freeze({ field: 'plan', code: 'INVALID_SHAPE' })]), totalBaseUnits: 0n });
  const errors = [];
  const err = (field, code, index) => errors.push(Object.freeze(index === undefined ? { field, code } : { field, index, code }));

  for (const field of ['escrow', 'homeowner', 'trade', 'approver']) {
    if (!ADDRESS.test(p[field])) err(field, 'INVALID_ADDRESS');
    else if (ZERO.test(p[field])) err(field, 'ZERO_ADDRESS');
  }
  const parties = [p.homeowner, p.trade, p.approver].filter((a) => ADDRESS.test(a));
  if (new Set(parties).size !== parties.length) err('parties', 'PARTIES_NOT_DISTINCT');

  if (p.name === '') err('name', 'EMPTY_NAME');
  else if (p.name.length > MAX_NAME_LENGTH) err('name', 'NAME_TOO_LONG');

  if (!Number.isInteger(p.revision) || p.revision < 1 || p.revision > MAX_REVISION) err('revision', 'INVALID_REVISION');
  else if (p.revision > 1 && !HASH.test(p.previous ?? '')) err('revision', 'INVALID_REVISION');
  else if (p.revision === 1 && p.previous !== null) err('revision', 'INVALID_REVISION');

  const count = p.steps.length;
  if (count === 0) err('steps', 'NO_STEPS');
  else if (count > MAX_SIGNED_STEPS) err('steps', 'TOO_MANY_STEPS');

  const K = p.penalty.tranches;
  const percent = p.penalty.percent;
  const every = p.penalty.everyMinutes;
  const tranchesOk = Number.isInteger(K) && K >= 0 && K <= MAX_TRANCHES;
  const penaltyOk = tranchesOk
    && (K === 0 || (Number.isInteger(percent) && percent >= 1 && percent <= MAX_PERCENT && Number.isInteger(every) && every >= 1));
  if (!penaltyOk) err('penalty', 'INVALID_PENALTY');
  else if (K * percent > MAX_PENALTY_SHARE) err('penalty', 'PENALTY_OVER_HALF');
  if (tranchesOk && count * (1 + K) > MAX_ESCROWS) err('steps', 'TOO_MANY_ESCROWS');

  let total = 0n;
  p.steps.forEach((s, index) => {
    if (s.label === '') err('steps', 'EMPTY_LABEL', index);
    else if (s.label.length > MAX_STEP_LABEL_LENGTH) err('steps', 'LABEL_TOO_LONG', index);

    const amount = parseAmount(s.amount, decimals);
    if (amount.code) err('steps', amount.code, index);
    else total += amount.value;

    const datesOk = Number.isInteger(s.plannedMinutes) && s.plannedMinutes >= 2 && Number.isInteger(s.finalMinutes);
    if (!datesOk) err('steps', 'INVALID_DATES', index);
    else if (penaltyOk) {
      const late = K === 0
        ? s.plannedMinutes > s.finalMinutes
        : s.plannedMinutes + (K - 1) * every >= s.finalMinutes;
      if (late) err('steps', 'FINAL_BEFORE_LAST_TRANCHE', index);
    }

    if (!amount.code && penaltyOk) {
      const A = amount.value;
      const tranche = K === 0 ? 0n : (A * BigInt(percent)) / 100n;
      const principal = A - BigInt(K) * tranche;
      if (principal < MIN_ESCROW_BASE_UNITS || (K > 0 && tranche < MIN_ESCROW_BASE_UNITS)) err('steps', 'PART_BELOW_MINIMUM', index);
    }
  });

  if (capBaseUnits !== undefined && capBaseUnits !== null && total > BigInt(capBaseUnits)) err('steps', 'OVER_CAP');

  return Object.freeze({ ok: errors.length === 0, errors: Object.freeze(errors), totalBaseUnits: total });
}

/**
 * JSON without spaces, keys in canonical order (section 4.1: steps label, amount, plannedMinutes, finalMinutes;
 * penalty tranches, percent, everyMinutes). Two equal plans give the same text. Throws on an input that is not a plan.
 */
export function canonicalJson(plan) {
  const p = normalizeSignedPlan(plan);
  if (!p) throw new TypeError('canonicalJson: not a signed plan');
  return JSON.stringify({
    v: p.v,
    chainId: p.chainId,
    escrow: p.escrow,
    name: p.name,
    homeowner: p.homeowner,
    trade: p.trade,
    approver: p.approver,
    steps: p.steps.map((s) => ({ label: s.label, amount: s.amount, plannedMinutes: s.plannedMinutes, finalMinutes: s.finalMinutes })),
    penalty: { tranches: p.penalty.tranches, percent: p.penalty.percent, everyMinutes: p.penalty.everyMinutes },
    revision: p.revision,
    previous: p.previous,
  });
}

/** Fingerprint of a plan: keccak-256 of its canonical text, '0x' + 64 hex. Throws on an input that is not a plan. */
export function planHash(plan) {
  return keccakHex(canonicalJson(normalizeSignedPlan(plan)));
}

/**
 * New version of a plan: revision + 1, previous = fingerprint of the replaced version, then normalized. The keys v,
 * chainId, escrow, revision and previous of `changes` are ignored. Returns null when the plan or the result is not a plan.
 */
export function reviseSignedPlan(plan, changes = {}) {
  const base = normalizeSignedPlan(plan);
  if (!base) return null;
  const allowed = {};
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (!['v', 'chainId', 'escrow', 'revision', 'previous'].includes(key)) allowed[key] = value;
  }
  return normalizeSignedPlan({ ...base, ...allowed, revision: base.revision + 1, previous: planHash(base) });
}

/** Sum of the step amounts in base units (bigint); 0n when an amount is invalid or the plan has no steps. */
export function planTotalBaseUnits(plan, decimals) {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  let total = 0n;
  for (const s of steps) {
    const amount = parseAmount(s?.amount, decimals);
    if (amount.code) return 0n;
    total += amount.value;
  }
  return total;
}

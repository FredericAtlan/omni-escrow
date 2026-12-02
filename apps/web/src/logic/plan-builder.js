// 'Plan your own' (mode 'Your wallet'): pure logic of the plan form. No React, no network, importable by
// node --test. The visitor composes steps (label, amount, deadline in minutes after the lock, address of the trade);
// Who approves is another wallet than the one that locks (third version: lock refuses it, SignerIsPayer; checked here
// as APPROVER_IS_PAYER before anything is sent), empty by default; the total is capped at 1 test USDC, the same cap as the other wallet
// scenarios (logic/wallet.js TRY_AMOUNT, never redefined here).
// Calls: approve(escrow, total) on the token first (ERC-20 encoder of logic/wallet.js), then one
// lock(beneficiary, amount, signer, deadline) per step, in step order. lock and FundsLocked are checked against the
// frozen ABI (packages/contracts/abi/DAOEscrow.json, single source); the selectors are compared with the ABI by
// tests/cockpit-plan-builder.test.mjs. The tracking URL holds only the plan name, step labels and escrow ids.
import { keccak_256 } from '@noble/hashes/sha3.js';
import DAO_ESCROW_ABI from '../../../../packages/contracts/abi/DAOEscrow.json' with { type: 'json' };
import { eventEntries, eventSignature } from './abi-events.js';
import { calls, TRY_AMOUNT } from './wallet.js';
import { readToken } from './token-amount.js';
import { t } from '../copy/en.js';

/** keccak-256 of a text, 0x-prefixed hex (selectors and event topics computed from the frozen ABI). */
export function keccakHex(text) {
  return `0x${[...keccak_256(new TextEncoder().encode(String(text)))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** topic0 of FundsLocked, computed from its signature in the frozen ABI (packages/contracts/abi/DAOEscrow.json). */
export function fundsLockedTopic() {
  const sig = eventSignature(Array.isArray(DAO_ESCROW_ABI) ? DAO_ESCROW_ABI : DAO_ESCROW_ABI?.abi ?? [], 'FundsLocked');
  if (!sig) throw new Error('FundsLocked is not in the frozen DAOEscrow ABI');
  return keccakHex(sig);
}

/** Cap of a visitor plan in base units: the 1 test USDC of every wallet scenario. */
export const PLAN_CAP_BASE_UNITS = TRY_AMOUNT;
/** Most steps of a visitor plan (one lock each; a batch stays readable in the wallet). */
export const MAX_STEPS = 10;
/** Default deadline of a new step, in minutes after the lock. */
export const DEFAULT_DEADLINE_MINUTES = 60;
/** Longest step label (characters): the label travels in the tracking URL. */
export const MAX_LABEL_LENGTH = 80;
/** Longest plan name (n) of a tracking address, same bound as a step label; a longer name refuses the link. */
export const MAX_PLAN_NAME_LENGTH = MAX_LABEL_LENGTH;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/;
const AMOUNT = /^\d+(\.\d+)?$/;
const LOCK_SIGNATURE = 'lock(address,uint256,address,uint64)';

const abiArray = (abi) => (Array.isArray(abi) ? abi : abi?.abi ?? []);

/** Canonical signature of a function of an ABI, or null. */
export function functionSignature(abi, name) {
  const entry = abiArray(abi).find((e) => e && e.type === 'function' && e.name === name);
  return entry ? `${entry.name}(${(entry.inputs ?? []).map((i) => i.type).join(',')})` : null;
}

/** Number of topics of an event of the ABI (topic0 + indexed inputs), or null. */
export function eventTopicCount(abi, name) {
  const entry = eventEntries(abiArray(abi)).find((e) => e.name === name);
  return entry ? 1 + (entry.inputs ?? []).filter((i) => i.indexed).length : null;
}

/** A new step (empty label, no amount, default deadline). */
export function emptyStep() {
  return Object.freeze({ label: '', amount: '', deadlineMinutes: DEFAULT_DEADLINE_MINUTES, trade: '' });
}

/**
 * Empty plan: no name, one step, and the homeowner approves themselves (approval 'self': a key created in this tab
 * at the lock, logic/plan-approver.js). approval 'third': a trusted third party approves from the wallet typed in
 * approver (never the visitor's own wallet: SignerIsPayer).
 */
export function emptyPlan() {
  return Object.freeze({ name: '', approval: APPROVAL_SELF, approver: '', steps: Object.freeze([emptyStep()]) });
}

/** The homeowner approves (stand-in key of this tab) / a trusted third party approves (its wallet). */
export const APPROVAL_SELF = 'self';
export const APPROVAL_THIRD = 'third';

/** True when Who approves is a wallet typed in the form (a trusted third party, or a plan made before the choice). */
export function approverTyped(plan) {
  return plan?.approval !== APPROVAL_SELF;
}

/** Plan with the approval choice: 'self' (the homeowner, from this tab) or 'third' (a trusted third party). */
export function setApproval(plan, approval) {
  return Object.freeze({ ...plan, approval: approval === APPROVAL_THIRD ? APPROVAL_THIRD : APPROVAL_SELF });
}

/** Plan with one more step at the end (at most MAX_STEPS). */
export function addStep(plan) {
  if (plan.steps.length >= MAX_STEPS) return plan;
  return Object.freeze({ ...plan, steps: Object.freeze([...plan.steps, emptyStep()]) });
}

/** Plan without the step at `index` (the last step is never removed). */
export function removeStep(plan, index) {
  if (plan.steps.length <= 1 || !Number.isInteger(index) || index < 0 || index >= plan.steps.length) return plan;
  return Object.freeze({ ...plan, steps: Object.freeze(plan.steps.filter((_, i) => i !== index)) });
}

/** Plan with one field of a step changed. */
export function updateStep(plan, index, field, value) {
  if (!['label', 'amount', 'deadlineMinutes', 'trade'].includes(field) || !plan.steps[index]) return plan;
  const steps = plan.steps.map((s, i) => (i === index ? Object.freeze({ ...s, [field]: value }) : s));
  return Object.freeze({ ...plan, steps: Object.freeze(steps) });
}

/**
 * Plan with the 'Test alone' choice on or off (M15). On: the visitor plays the homeowner and every trade with test
 * tokens, like the catalog presets (logic/plan-preset.js), so TRADE_IS_APPROVER is lifted on purpose, and the empty
 * trade fields take the visitor's address. Who approves stays another wallet (a second account of theirs): the
 * deployed contract refuses the wallet that locks (SignerIsPayer). Off: the guard applies again; the addresses typed stay as they are.
 * @param {object} plan
 * @param {boolean} on
 * @param {string|null} [visitorAddress]
 */
export function setSelfTest(plan, on, visitorAddress = null) {
  const me = typeof visitorAddress === 'string' && ADDRESS.test(visitorAddress) ? visitorAddress : '';
  if (!on) return Object.freeze({ ...plan, selfTest: false });
  const steps = plan.steps.map((s) => (String(s.trade ?? '').trim() || !me ? s : Object.freeze({ ...s, trade: me })));
  return Object.freeze({ ...plan, selfTest: true, steps: Object.freeze(steps) });
}

/**
 * Decimal input → base units (bigint), with the token decimals. { value } or { code } (INVALID_AMOUNT, ZERO_AMOUNT,
 * TOO_MANY_DECIMALS). No float arithmetic.
 */
export function parseAmount(text, decimals) {
  const s = String(text ?? '').trim();
  if (!AMOUNT.test(s) || !Number.isInteger(decimals) || decimals < 0) return { code: 'INVALID_AMOUNT' };
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) return { code: 'TOO_MANY_DECIMALS' };
  const value = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  return value === 0n ? { code: 'ZERO_AMOUNT' } : { value };
}

/** Absolute deadline (uint64 seconds) of a step: nowSec plus its minutes. */
export function absoluteDeadline(deadlineMinutes, nowSec) {
  return Math.floor(Number(nowSec)) + Math.round(Number(deadlineMinutes) * 60);
}

/**
 * Validation of the form. errors: [{ field: 'name'|'approver'|'steps', index?, code }]. Codes of the contract, plus
 * NO_STEPS (a plan without any step), LABEL_TOO_LONG (more than MAX_LABEL_LENGTH characters) and APPROVER_IS_PAYER
 * (Who approves is the wallet that locks, payer: the deployed contract refuses it, SignerIsPayer).
 * totalBaseUnits: sum of the VALID amounts only (bigint); a step whose amount is invalid adds nothing and carries its
 * own error, so the total shown is never taken for the total of an invalid plan (ok is then false). ok when there is
 * no error (the total is then the exact total of the plan, at most the cap).
 */
export function validatePlan(plan, { decimals, capBaseUnits = PLAN_CAP_BASE_UNITS, nowSec, payer = null }) {
  const errors = [];
  if (!String(plan?.name ?? '').trim()) errors.push({ field: 'name', code: 'EMPTY_NAME' });
  // approval 'self': the key is created at the lock (logic/plan-approver.js), so nothing to check here yet; once set
  // (the plan sent), it is still checked like any address.
  const typed = approverTyped(plan) || String(plan?.approver ?? '') !== '';
  const approver = typed ? String(plan?.approver ?? '') : '';
  if (typed && !ADDRESS.test(approver)) errors.push({ field: 'approver', code: 'INVALID_ADDRESS' });
  else if (typed && ZERO.test(approver)) errors.push({ field: 'approver', code: 'ZERO_ADDRESS' });
  else if (typed && isPayer(approver, payer)) errors.push({ field: 'approver', code: 'APPROVER_IS_PAYER' });
  let total = 0n;
  (plan?.steps ?? []).forEach((s, index) => {
    const label = String(s.label ?? '').trim();
    if (!label) errors.push({ field: 'steps', index, code: 'EMPTY_LABEL' });
    else if (label.length > MAX_LABEL_LENGTH) errors.push({ field: 'steps', index, code: 'LABEL_TOO_LONG' });
    const amount = parseAmount(s.amount, decimals);
    if (amount.code) errors.push({ field: 'steps', index, code: amount.code });
    else total += amount.value;
    const trade = String(s.trade ?? '');
    if (!ADDRESS.test(trade)) errors.push({ field: 'steps', index, code: 'INVALID_ADDRESS' });
    else if (ZERO.test(trade)) errors.push({ field: 'steps', index, code: 'ZERO_ADDRESS' });
    else if (!plan?.selfTest && ADDRESS.test(approver) && trade.toLowerCase() === approver.toLowerCase()) {
      // selfTest: a preset where the visitor plays every role with test tokens (logic/plan-preset.js) on purpose.
      errors.push({ field: 'steps', index, code: 'TRADE_IS_APPROVER' });
    }
    const minutes = Number(s.deadlineMinutes);
    if (!Number.isFinite(minutes) || absoluteDeadline(minutes, nowSec) <= Math.floor(Number(nowSec))) {
      errors.push({ field: 'steps', index, code: 'DEADLINE_IN_PAST' });
    }
  });
  if ((plan?.steps ?? []).length === 0) errors.push({ field: 'steps', code: 'NO_STEPS' });
  if (total > BigInt(capBaseUnits)) errors.push({ field: 'steps', code: 'OVER_CAP' });
  return Object.freeze({ ok: errors.length === 0, totalBaseUnits: total, errors: Object.freeze(errors) });
}

const FIELD_ERROR = (code) => t(`builder.error.${code}`);
/** True when the address is the wallet that locks (payer): SignerIsPayer on the deployed contract. */
function isPayer(address, payer) {
  return typeof payer === 'string' && ADDRESS.test(payer) && String(address).toLowerCase() === payer.toLowerCase();
}

/**
 * Validation of ONE field, for the blur of the form: independent of the wallet (works with wallet === null).
 * Names: 'name', 'approver', 'label', 'amount', 'deadlineMinutes', 'trade', 'total' (the cap, from context.plan).
 * @param {string} name field name
 * @param {*} value value of the field
 * @param {{ decimals?: number, capBaseUnits?: bigint, approver?: string, payer?: string|null, selfTest?: boolean, plan?: object, nowSec?: number, wallet?: * }} [context]
 * @returns {string|null} English message of copy/en.js, or null when the field is fine
 */
export function validateField(name, value, context = {}) {
  // Token decimals of the caller, else those of config/token.json (never a number written here).
  const decimals = Number.isInteger(context.decimals) ? context.decimals : readToken()?.decimals;
  const v = String(value ?? '');
  switch (name) {
    case 'name':
      return v.trim() ? null : FIELD_ERROR('EMPTY_NAME');
    case 'approver':
      if (!ADDRESS.test(v)) return FIELD_ERROR('INVALID_ADDRESS');
      if (ZERO.test(v)) return FIELD_ERROR('ZERO_ADDRESS');
      return isPayer(v, context.payer) ? FIELD_ERROR('APPROVER_IS_PAYER') : null;
    case 'label': {
      const label = v.trim();
      if (!label) return FIELD_ERROR('EMPTY_LABEL');
      return label.length > MAX_LABEL_LENGTH ? FIELD_ERROR('LABEL_TOO_LONG') : null;
    }
    case 'amount': {
      const amount = parseAmount(v, decimals);
      return amount.code ? FIELD_ERROR(amount.code) : null;
    }
    case 'deadlineMinutes': {
      const minutes = Number(value);
      return Number.isFinite(minutes) && Math.round(minutes * 60) > 0 ? null : FIELD_ERROR('DEADLINE_IN_PAST');
    }
    case 'trade': {
      if (!ADDRESS.test(v)) return FIELD_ERROR('INVALID_ADDRESS');
      if (ZERO.test(v)) return FIELD_ERROR('ZERO_ADDRESS');
      const approver = String(context.approver ?? '');
      if (!context.selfTest && ADDRESS.test(approver) && v.toLowerCase() === approver.toLowerCase()) return FIELD_ERROR('TRADE_IS_APPROVER');
      return null;
    }
    case 'total': {
      const cap = BigInt(context.capBaseUnits ?? PLAN_CAP_BASE_UNITS);
      let total = 0n;
      for (const s of context.plan?.steps ?? []) {
        const amount = parseAmount(s.amount, decimals);
        if (!amount.code) total += amount.value;
      }
      return total > cap ? FIELD_ERROR('OVER_CAP') : null;
    }
    default:
      return null;
  }
}

/**
 * Calls of the lock of a valid plan: approve(escrow, total) on the token, then one lock per step (beneficiary = the
 * trade, signer = the approver, deadline = nowSec + minutes). Throws on an invalid plan (never a partial list).
 * lockValue: value of each lock, the v3 callback fee (logic/abi-v3.js lockValue); 0 on v2, where lock is not payable.
 * @returns {Array<{ to: string, data: string, value: bigint }>} N + 1 calls
 */
export function buildLockCalls(plan, { escrowAddress, tokenAddress, decimals, nowSec, capBaseUnits = PLAN_CAP_BASE_UNITS, lockValue = 0n, payer = null }) {
  if (typeof lockValue !== 'bigint' || lockValue < 0n) throw new Error('lock value must be a non-negative bigint');
  if (functionSignature(DAO_ESCROW_ABI, 'lock') !== LOCK_SIGNATURE) throw new Error('lock is not in the frozen DAOEscrow ABI');
  if (!ADDRESS.test(String(escrowAddress)) || !ADDRESS.test(String(tokenAddress))) throw new Error('escrow and token addresses required');
  const check = validatePlan(plan, { decimals, capBaseUnits, nowSec, payer });
  if (!check.ok) {
    const err = new Error(`invalid plan: ${check.errors.map((e) => e.code).join(', ')}`);
    err.errors = check.errors;
    throw err;
  }
  const out = [Object.freeze({ to: tokenAddress, data: calls.approve(escrowAddress, check.totalBaseUnits), value: 0n })];
  for (const s of plan.steps) {
    const amount = parseAmount(s.amount, decimals).value;
    out.push(Object.freeze({
      to: escrowAddress, data: calls.lock(s.trade, amount, plan.approver, absoluteDeadline(s.deadlineMinutes, nowSec)), value: lockValue,
    }));
  }
  return Object.freeze(out);
}

/**
 * Escrow ids of the FundsLocked logs of these receipts, in log order (= step order), without duplicates. A log counts
 * only when its topic0 is the FundsLocked topic computed from the frozen ABI (fundsLockedTopic) and its topic count
 * matches the ABI (escrowId, dao, beneficiary indexed): another event with four topics is never read as a lock.
 * Option escrowAddress: only the logs of DAOEscrow.
 */
export function escrowIdsFromReceipts(receipts, { escrowAddress = null } = {}) {
  const topics = eventTopicCount(DAO_ESCROW_ABI, 'FundsLocked');
  if (topics === null) throw new Error('FundsLocked is not in the frozen DAOEscrow ABI');
  const topic0 = fundsLockedTopic();
  const ids = [];
  for (const receipt of receipts ?? []) {
    for (const log of receipt?.logs ?? []) {
      if (!Array.isArray(log?.topics) || log.topics.length !== topics) continue;
      if (String(log.topics[0]).toLowerCase() !== topic0) continue;
      if (escrowAddress && String(log.address).toLowerCase() !== escrowAddress.toLowerCase()) continue;
      const id = Number(BigInt(log.topics[1]));
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/**
 * Tracking address of a locked plan: '#/plan/yours?n=<name>&s=<id>:<label>…' (no address, only labels and ids). The
 * label is percent-encoded inside the value (encodeURIComponent), so ':', '&', a line break or any non-ASCII text
 * round-trips; labels are bounded to MAX_LABEL_LENGTH characters (validatePlan, planFromHash).
 */
export function planToHash(plan, escrowIds) {
  const params = new URLSearchParams();
  params.set('n', String(plan?.name ?? '').trim());
  (plan?.steps ?? []).forEach((s, i) => {
    if (escrowIds?.[i] !== undefined && escrowIds[i] !== null) {
      params.append('s', `${Number(escrowIds[i])}:${encodeURIComponent(String(s.label ?? '').trim())}`);
    }
  });
  return `#/plan/yours?${params.toString()}`;
}

/**
 * Catalog-shaped plan (kind 'plan', as logic/scenarios.js) of a visitor plan read from its URL, so that the plan
 * screen and logic/plan.js planView work on it: step labels are the visitor's own text (label), not copy keys.
 */
export function yourPlanCatalog(yours) {
  return Object.freeze({
    id: 'yours',
    kind: 'plan',
    titleKey: 'plan.yours.title',
    name: yours?.name ?? '',
    escrowIds: Object.freeze((yours?.steps ?? []).map((s) => String(s.escrowId))),
    steps: Object.freeze((yours?.steps ?? []).map((s, i) => Object.freeze({
      key: `step-${i + 1}`, label: s.label, labelKey: null, trade: null, share: 0, expected: null, deadlineWeeks: 0,
    }))),
  });
}

/**
 * 'Re-lock for another trade' after a refund: a one-step plan with the same label and the refunded amount (decimal
 * text in token units), the trade's address left empty for the visitor to type, the approver = the visitor. Pure:
 * nothing is sent; the visitor still clicks 'Lock the plan'.
 * @param {{ stageLabel: string, refundedAmount: bigint|string|number, trade?: string, decimals: number, approver?: string }} input
 */
export function buildRelockPlan({ stageLabel, refundedAmount, trade = '', decimals, approver = '' }) {
  const label = String(stageLabel ?? '').trim().slice(0, MAX_LABEL_LENGTH);
  let raw = 0n;
  try {
    raw = BigInt(refundedAmount ?? 0);
  } catch {
    raw = 0n;
  }
  // Token decimals of the caller (config/token.json); unknown decimals leave the amount for the visitor to type.
  const d = Number.isInteger(decimals) && decimals >= 0 ? decimals : null;
  let amount = '';
  if (d !== null) {
    const unit = 10n ** BigInt(d);
    const frac = d === 0 ? '' : (raw % unit).toString().padStart(d, '0').replace(/0+$/, '');
    amount = `${raw / unit}${frac ? `.${frac}` : ''}`;
  }
  return Object.freeze({
    name: label,
    approver: approver ?? '',
    steps: Object.freeze([Object.freeze({ ...emptyStep(), label, amount, trade: String(trade ?? '') })]),
  });
}

/**
 * 'Re-lock for another trade' offer of a step on the tracking page: null unless the step was refunded. The plan is
 * prepared only when prepare() runs (the visitor's click); neither the offer nor prepare() talks to a wallet: the
 * re-lock plan opens in the form, which still needs the click on 'Lock the plan'.
 * @param {{ status?: string, label?: string|null, amount?: bigint|null }} step tracking-page step (planView + chain)
 * @param {{ decimals?: number, approver?: string }} [options]
 * @returns {{ labelKey: string, hintKey: string, prepare: () => object }|null}
 */
export function relockOffer(step, { decimals, approver = '' } = {}) {
  if (!step || step.status !== 'REFUNDED') return null;
  return Object.freeze({
    labelKey: 'plan.yours.relock',
    hintKey: 'plan.yours.relock.hint',
    prepare: () => buildRelockPlan({
      stageLabel: step.label ?? '', refundedAmount: step.amount ?? 0n, trade: '', decimals, approver: approver ?? '',
    }),
  });
}

/** Plan of a tracking address, or null when it is not one: { name, steps: [{ label, escrowId }] }. */
export function planFromHash(hash) {
  const m = /^#?\/plan\/yours\?(.*)$/.exec(String(hash ?? ''));
  if (!m) return null;
  const params = new URLSearchParams(m[1]);
  const steps = [];
  for (const raw of params.getAll('s')) {
    const sm = /^(\d{1,15}):([^:]*)$/.exec(raw);
    if (!sm) return null;
    let label;
    try {
      label = decodeURIComponent(sm[2]);
    } catch {
      return null;
    }
    if (label.length > MAX_LABEL_LENGTH) return null;
    steps.push(Object.freeze({ label, escrowId: Number(sm[1]) }));
  }
  if (steps.length === 0 || steps.length > MAX_STEPS) return null;
  const name = params.get('n') ?? '';
  if (name.length > MAX_PLAN_NAME_LENGTH) return null;
  return Object.freeze({ name, steps: Object.freeze(steps) });
}

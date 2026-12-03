// Penalty ladder of a signed plan (contract §4.2): pure logic, no React, no network, importable by node --test.
// Input: plans already normalised by logic/signed-plan.js (this module does not import it). Each step becomes one
// principal escrow plus K penalty tranches; every escrow is one lock of its own, so the output feeds the existing
// form logic (logic/plan-builder.js) unchanged. Copy: copy/signed/ladder.js (prefix signed.ladder.).
import { keccak_256 } from '@noble/hashes/sha3.js';
import { parseAmount, APPROVAL_THIRD } from './plan-builder.js';
import { STEP_STATUS } from './plan.js';
import { t } from '../copy/en.js';

/** Most escrows of one signed plan (the lock batch of the form: MAX_STEPS of plan-builder.js). */
const LADDER_MAX_ESCROWS = 10;
/** Most steps of a signed plan (contract §4.1). */
const LADDER_MAX_STEPS = 4;
/** Most penalty tranches per step (contract §4.1). */
const LADDER_MAX_TRANCHES = 3;

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const UINT256_LIMIT = 1n << 256n;

/** Bytes of a 0x-prefixed or bare hexadecimal text. */
function hexBytes(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** 0x-prefixed lowercase hexadecimal of bytes. */
function bytesHex(bytes) {
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Decimal text without useless zeros of a base-unit amount ('0.025', '0.45', '2'). No float arithmetic. */
function formatAmount(baseUnits, decimals) {
  const unit = 10n ** BigInt(decimals);
  const whole = baseUnits / unit;
  const frac = decimals === 0 ? '' : (baseUnits % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Principal and penalty tranches of one step (§4.2). The tranche is amount × percent / 100 (integer division), K
 * tranches of that size; the principal is what remains. Without tranches the principal is the whole amount.
 * @param {bigint} amountBaseUnits
 * @param {{ tranches: number, percent: number }} penalty
 * @returns {{ main: bigint, tranches: bigint[] }}
 */
export function stepLadder(amountBaseUnits, penalty) {
  const amount = BigInt(amountBaseUnits);
  const k = Number(penalty?.tranches ?? 0);
  if (!Number.isInteger(k) || k < 0) throw new Error('penalty.tranches must be a non-negative integer');
  if (k === 0) return Object.freeze({ main: amount, tranches: Object.freeze([]) });
  const tranche = (amount * BigInt(penalty.percent)) / 100n;
  return Object.freeze({
    main: amount - tranche * BigInt(k),
    tranches: Object.freeze(Array.from({ length: k }, () => tranche)),
  });
}

/**
 * Every escrow of the plan, in blocking order: for each step its principal, then its tranches 1..K.
 * Each element (frozen): { stepIndex, kind: 'main' | 'tranche', tranche (0 for the principal, else 1..K), label,
 * amountBaseUnits (bigint), deadlineMinutes }. Principal deadline = finalMinutes; tranche j = plannedMinutes +
 * (j − 1) × everyMinutes.
 * @param {object} plan SignedPlan (contract §4.1)
 * @param {number} decimals token decimals
 */
export function ladderEscrows(plan, decimals) {
  const out = [];
  plan.steps.forEach((step, stepIndex) => {
    const amount = parseAmount(step.amount, decimals);
    if (amount.code) throw new Error(`invalid amount on step ${stepIndex}: ${amount.code}`);
    const { penalty } = plan;
    const ladder = stepLadder(amount.value, penalty);
    const k = ladder.tranches.length;
    out.push(Object.freeze({
      stepIndex,
      kind: 'main',
      tranche: 0,
      label: step.label,
      amountBaseUnits: ladder.main,
      deadlineMinutes: step.finalMinutes,
    }));
    ladder.tranches.forEach((value, j) => {
      out.push(Object.freeze({
        stepIndex,
        kind: 'tranche',
        tranche: j + 1,
        label: t('signed.ladder.tranche', { label: step.label, n: j + 1, total: k }),
        amountBaseUnits: value,
        deadlineMinutes: step.plannedMinutes + j * penalty.everyMinutes,
      }));
    });
  });
  return Object.freeze(out);
}

/**
 * The plan in the format of the existing form (logic/plan-builder.js), accepted as is by validatePlan and
 * buildLockCalls: { name, approval: 'third', approver, steps: [{ label, amount, deadlineMinutes, trade }] }, one
 * step per escrow of ladderEscrows, every trade = plan.trade. Amounts are exact decimal texts.
 * @param {object} plan SignedPlan (contract §4.1)
 * @param {number} decimals token decimals
 */
export function ladderToBuilderPlan(plan, decimals) {
  const steps = ladderEscrows(plan, decimals).map((e) => Object.freeze({
    label: e.label,
    amount: formatAmount(e.amountBaseUnits, decimals),
    deadlineMinutes: e.deadlineMinutes,
    trade: plan.trade,
  }));
  return Object.freeze({
    name: plan.name,
    approval: APPROVAL_THIRD,
    approver: plan.approver,
    steps: Object.freeze(steps),
  });
}

/**
 * Proof fingerprint anchored when an escrow is approved: keccak-256 of abi.encode(bytes32 planHash, uint256 escrowId),
 * that is 64 bytes (the 32-byte fingerprint, then the escrow id as a big-endian 32-byte word). '0x' + 64 hex.
 * @param {string} planHash 0x + 64 hex
 * @param {number|bigint|string} escrowId
 */
export function stepProofHash(planHash, escrowId) {
  if (!HEX32.test(String(planHash))) throw new Error('planHash must be 0x followed by 64 hex characters');
  const id = BigInt(escrowId);
  if (id < 0n || id >= UINT256_LIMIT) throw new Error('escrowId out of uint256 range');
  const bytes = new Uint8Array(64);
  bytes.set(hexBytes(String(planHash)), 0);
  bytes.set(hexBytes(id.toString(16).padStart(64, '0')), 32);
  return bytesHex(keccak_256(bytes));
}

/**
 * Outcome of a signed plan from the status of each escrow (statuses in the order of ladderEscrows; a missing or null
 * status counts as pending). PAID adds to paid, REFUNDED to returned, anything else to pending.
 * Per step: lateTranches = tranches REFUNDED or DEADLINE_PASSED; closed = no escrow of the step still pending.
 * @returns {{ steps: object[], paid: bigint, returned: bigint, pending: bigint }} frozen
 */
export function ladderOutcome(plan, decimals, statuses = []) {
  const escrows = ladderEscrows(plan, decimals);
  const rows = new Map();
  let paid = 0n;
  let returned = 0n;
  let pending = 0n;
  escrows.forEach((e, index) => {
    const status = statuses[index] ?? null;
    if (!rows.has(e.stepIndex)) {
      rows.set(e.stepIndex, { stepIndex: e.stepIndex, label: e.label, paid: 0n, returned: 0n, pending: 0n, lateTranches: 0, open: 0 });
    }
    const row = rows.get(e.stepIndex);
    if (e.kind === 'main') row.label = e.label;
    if (status === STEP_STATUS.PAID) {
      row.paid += e.amountBaseUnits;
      paid += e.amountBaseUnits;
    } else if (status === STEP_STATUS.REFUNDED) {
      row.returned += e.amountBaseUnits;
      returned += e.amountBaseUnits;
    } else {
      row.pending += e.amountBaseUnits;
      pending += e.amountBaseUnits;
      row.open += 1;
    }
    if (e.kind === 'tranche' && (status === STEP_STATUS.REFUNDED || status === STEP_STATUS.DEADLINE_PASSED)) {
      row.lateTranches += 1;
    }
  });
  const steps = [...rows.values()].map((row) => Object.freeze({
    stepIndex: row.stepIndex,
    label: row.label,
    paid: row.paid,
    returned: row.returned,
    pending: row.pending,
    lateTranches: row.lateTranches,
    closed: row.open === 0,
  }));
  return Object.freeze({ steps: Object.freeze(steps), paid, returned, pending });
}

/** Most penalty tranches for this number of steps: the largest K from 0 to 3 with stepCount × (1 + K) ≤ 10. */
export function maxTranchesFor(stepCount) {
  for (let k = LADDER_MAX_TRANCHES; k > 0; k -= 1) {
    if (stepCount * (1 + k) <= LADDER_MAX_ESCROWS) return k;
  }
  return 0;
}

/** Most steps for this number of tranches: min(4, floor(10 / (1 + tranches))). */
export function maxStepsFor(tranches) {
  return Math.min(LADDER_MAX_STEPS, Math.floor(LADDER_MAX_ESCROWS / (1 + tranches)));
}

/**
 * Approval order of the escrows of ONE step, for the Approve button.
 * entries: [{ escrowId, kind: 'main' | 'tranche', deadline (Unix seconds), status }].
 * Returns (frozen) { send, skipped }: only LOCKED escrows are kept; skipped holds those whose deadline is less than
 * marginSec away (too late or too close: not tried); send holds the others, tranches first by increasing deadline,
 * the principal last.
 */
export function approvalQueue(entries, nowSec, marginSec = 30) {
  const send = [];
  const skipped = [];
  for (const entry of entries) {
    if (entry.status !== STEP_STATUS.LOCKED) continue;
    const copy = Object.freeze({ ...entry });
    if (entry.deadline - nowSec < marginSec) skipped.push(copy);
    else send.push(copy);
  }
  send.sort((a, b) => (a.kind === 'main') - (b.kind === 'main') || a.deadline - b.deadline);
  return Object.freeze({ send: Object.freeze(send), skipped: Object.freeze(skipped) });
}

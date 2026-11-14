// Escrow states: uint8 codes of the frozen ABI (escrowState / getEscrow), taken from the subgraph's reference
// table (packages/subgraph/shared/transitions.mjs, a pure module) instead of being duplicated here.
import { STATUS_CODES, STATUS_BY_CODE, transition } from '../../../../packages/subgraph/shared/transitions.mjs';
import { t } from '../copy/en.js';

export const STATE = Object.freeze({
  LOCKED: STATUS_CODES.LOCKED,
  RELEASED: STATUS_CODES.RELEASED,
  REFUNDED: STATUS_CODES.REFUNDED,
  VERIFIED: STATUS_CODES.VERIFIED,
});

const CODES = new Set(Object.values(STATE));

/**
 * Normalises a state coming from the subgraph (enum 'LOCKED'…), the mock or a contract call (1|'1'…)
 * to the ABI code 1|2|3|4, or null when unknown (0 = no escrow → null).
 */
export function toState(raw) {
  if (typeof raw === 'number') return CODES.has(raw) ? raw : null;
  if (typeof raw === 'bigint') return toState(Number(raw));
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (/^\d+$/.test(text)) return toState(Number(text));
  const code = STATUS_CODES[text.toUpperCase()];
  return CODES.has(code) ? code : null;
}

/** ABI name of the state ('LOCKED'…) or null. */
export function stateName(code) {
  return CODES.has(code) ? STATUS_BY_CODE[code] : null;
}

/** Readable label of a state code, from the copy table ('—' when unknown). */
export function stateLabel(code) {
  const name = stateName(code);
  return name ? t(`state.${name}.label`) : t('common.none');
}

/** True when the escrow is closed (open padlock). */
export function isClosed(code) {
  return code === STATE.RELEASED || code === STATE.REFUNDED;
}

/**
 * Applies a target state to a current state (null = unknown escrow, code 0).
 * { state, applied, rejected }: rejected = forbidden transition (e.g. release after refund).
 */
export function applyTarget(current, target) {
  const from = current ?? STATUS_CODES.NONE;
  const res = transition(from, target);
  if (res.ok) return { state: res.next, applied: true, rejected: false };
  if (res.reason === 'noop') return { state: current, applied: false, rejected: false };
  return { state: current, applied: false, rejected: true, reason: res.reason };
}

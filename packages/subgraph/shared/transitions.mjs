// Pure reference function for escrow transitions (JS).
// Same table as src/state.ts (parity checked by tests/subgraph-transitions.test.mjs and
// tests/subgraph-manifest.test.mjs). Used by the tests and by the mock (mock/store.mjs).
// Location: shared/ rather than lib/ (lib/ is reserved for dependencies in the build workspace).
//
// State codes = uint8 codes of the frozen DAOEscrow ABI (escrowState, getEscrow, CallbackSkipped.state):
// 0 none, 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED (packages/contracts/src/DAOEscrow.sol).

export const STATUSES = Object.freeze(['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED']);

/** Initial state of an escrow not yet known to the index. */
export const NONE = 'NONE';

/** Single name ↔ ABI code (uint8) mapping. */
export const STATUS_CODES = Object.freeze({
  NONE: 0,
  LOCKED: 1,
  RELEASED: 2,
  REFUNDED: 3,
  VERIFIED: 4,
});

/** State name for an ABI code (index = code). */
export const STATUS_BY_CODE = Object.freeze(['NONE', 'LOCKED', 'RELEASED', 'REFUNDED', 'VERIFIED']);

export const TRANSITIONS = Object.freeze({
  NONE: Object.freeze(['LOCKED']),
  LOCKED: Object.freeze(['VERIFIED', 'RELEASED', 'REFUNDED']),
  VERIFIED: Object.freeze(['RELEASED']),
  RELEASED: Object.freeze([]),
  REFUNDED: Object.freeze([]),
});

/** Allowed [from, to] pairs, as ABI codes (derived from TRANSITIONS). */
export const ALLOWED = Object.freeze(
  Object.entries(TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => Object.freeze([STATUS_CODES[from], STATUS_CODES[to]]))),
);

function normalize(from) {
  return from === null || from === undefined ? NONE : from;
}

/** True if from → to is an allowed transition (X → X is not one). */
export function canTransition(from, to) {
  const current = normalize(from);
  if (!Object.prototype.hasOwnProperty.call(TRANSITIONS, current)) return false;
  return TRANSITIONS[current].includes(to);
}

/**
 * Attempts from → to (state names) without ever throwing.
 * - allowed:   { status: to, applied: true }
 * - X → X:     { status: X, applied: false } (accepted no-op)
 * - forbidden: { status: from, applied: false, reason }
 */
export function nextStatus(from, to) {
  const current = normalize(from);
  if (current === to) return { status: current, applied: false };
  if (canTransition(current, to)) return { status: to, applied: true };
  return {
    status: current,
    applied: false,
    reason: `forbidden transition ${current} -> ${to}`,
  };
}

function isCode(c) {
  return Number.isInteger(c) && c >= 0 && c < STATUS_BY_CODE.length;
}

/**
 * Transition on ABI codes (0..4), pure and never throwing.
 * - allowed: { ok: true, next: to }
 * - same state: { ok: false, next: from, reason: 'noop' }
 * - forbidden or unknown code: { ok: false, next: from, reason }
 */
export function transition(from, to) {
  if (!isCode(from) || !isCode(to)) {
    return { ok: false, next: from, reason: `unknown state code ${from} -> ${to}` };
  }
  if (from === to) return { ok: false, next: from, reason: 'noop' };
  if (canTransition(STATUS_BY_CODE[from], STATUS_BY_CODE[to])) return { ok: true, next: to };
  return { ok: false, next: from, reason: `forbidden transition ${STATUS_BY_CODE[from]} -> ${STATUS_BY_CODE[to]}` };
}

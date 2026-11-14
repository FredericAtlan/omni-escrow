// Escrow transition table (AssemblyScript), exact mirror of shared/transitions.mjs.
// The lines between the codes:* and transitions:* markers are read by the parity tests
// (tests/subgraph-transitions.test.mjs, tests/subgraph-manifest.test.mjs): keep one
// literal line per state. applyTransition is the ONLY place that writes escrow.status.
import { log } from '@graphprotocol/graph-ts';
import { Escrow } from '../generated/schema';

export const STATUS_NONE = 'NONE';
export const STATUS_LOCKED = 'LOCKED';
export const STATUS_VERIFIED = 'VERIFIED';
export const STATUS_RELEASED = 'RELEASED';
export const STATUS_REFUNDED = 'REFUNDED';

// uint8 codes of the frozen DAOEscrow ABI (escrowState, getEscrow, CallbackSkipped.state).
// codes:begin
export const CODE_NONE: i32 = 0;
export const CODE_LOCKED: i32 = 1;
export const CODE_RELEASED: i32 = 2;
export const CODE_REFUNDED: i32 = 3;
export const CODE_VERIFIED: i32 = 4;
// codes:end

// transitions:begin
const TRANSITIONS_NONE: Array<string> = ['LOCKED'];
const TRANSITIONS_LOCKED: Array<string> = ['VERIFIED', 'RELEASED', 'REFUNDED'];
const TRANSITIONS_VERIFIED: Array<string> = ['RELEASED'];
const TRANSITIONS_RELEASED: Array<string> = [];
const TRANSITIONS_REFUNDED: Array<string> = [];
// transitions:end

function allowedFrom(from: string): Array<string> {
  if (from == STATUS_NONE) return TRANSITIONS_NONE;
  if (from == STATUS_LOCKED) return TRANSITIONS_LOCKED;
  if (from == STATUS_VERIFIED) return TRANSITIONS_VERIFIED;
  if (from == STATUS_RELEASED) return TRANSITIONS_RELEASED;
  if (from == STATUS_REFUNDED) return TRANSITIONS_REFUNDED;
  return new Array<string>(0);
}

export function canTransition(from: string, to: string): boolean {
  return allowedFrom(from).includes(to);
}

/**
 * State after an attempted move from `from` to `to`.
 * X → X is an accepted no-op; a forbidden transition returns `from` unchanged
 * (the calling handler emits log.warning without failing indexing).
 */
export function nextStatus(from: string, to: string): string {
  if (from == to) return from;
  if (canTransition(from, to)) return to;
  return from;
}

/** State name (EscrowStatus enum value) for an ABI code; NONE if unknown. */
export function statusName(code: i32): string {
  if (code == CODE_LOCKED) return STATUS_LOCKED;
  if (code == CODE_RELEASED) return STATUS_RELEASED;
  if (code == CODE_REFUNDED) return STATUS_REFUNDED;
  if (code == CODE_VERIFIED) return STATUS_VERIFIED;
  return STATUS_NONE;
}

/** Current status of the entity; NONE for a new entity whose status is not written yet. */
export function currentStatus(escrow: Escrow): string {
  const value = escrow.get('status');
  if (!value) return STATUS_NONE;
  return value.toString();
}

/**
 * Applies the transition to the ABI code `to`. Writes escrow.status only if the
 * transition is allowed, and returns true. Otherwise status is unchanged and false is returned:
 * log.info for a no-op (X → X), log.warning for a forbidden transition. Never throws.
 */
export function applyTransition(escrow: Escrow, to: i32, event: string): bool {
  const from = currentStatus(escrow);
  const target = statusName(to);
  if (target == STATUS_NONE) {
    log.warning('Escrow {}: unknown state code {} ({}); status unchanged', [escrow.id, to.toString(), event]);
    return false;
  }
  if (from == target) {
    log.info('Escrow {}: {} -> {} no-op ({})', [escrow.id, from, target, event]);
    return false;
  }
  const next = nextStatus(from, target);
  if (next != target) {
    log.warning('Escrow {}: transition {} -> {} rejected ({}); status unchanged', [escrow.id, from, target, event]);
    return false;
  }
  escrow.status = next;
  return true;
}

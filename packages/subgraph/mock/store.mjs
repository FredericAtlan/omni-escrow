// Builds Escrow entities from a sequence of events (simulation mode).
// Same semantics as the AssemblyScript mappings (src/dao-escrow.ts, src/proof-verifier.ts):
// every status change goes through transition() from shared/transitions.mjs (ABI codes 0..4).
// Values use The Graph response format: BigInt as a decimal string, Bytes as lowercase hex.
import { STATUS_CODES, STATUS_BY_CODE, transition } from '../shared/transitions.mjs';

export const HANDLED_EVENTS = Object.freeze({
  FundsLocked: 'DAOEscrow',
  EscrowTermsSet: 'DAOEscrow',
  FundsReleased: 'DAOEscrow',
  FundsRefunded: 'DAOEscrow',
  EscrowVerified: 'DAOEscrow',
  DeadlineExtended: 'DAOEscrow',
  FallbackClaimed: 'DAOEscrow',
  CallbackSkipped: 'DAOEscrow',
  MilestoneRegistered: 'ProofVerifier',
  MilestoneVerified: 'ProofVerifier',
});

export const ESCROW_FIELDS = Object.freeze([
  'id', 'escrowId', 'dao', 'beneficiary', 'amount', 'signer', 'deadline', 'status', 'proofHash',
  'lockTxHash', 'proofTxHash', 'releaseTxHash', 'refundTxHash', 'lockedAt', 'verifiedAt', 'closedAt',
  'updatedAtBlock', 'verifyTxHash', 'claimableAt', 'releasePath', 'releasedAmount',
  'callbackSkippedCount', 'deadlineExtensionCount', 'deadlineExtensions', 'callbackSkips', 'stack',
  'resyncCount', 'lastResyncAt', 'resyncTxHash', 'deployment', 'creditedTo', 'creditedAmount', 'creditTxHash',
]);

/** Fields of the (immutable) log entities, in schema order. */
export const DEADLINE_EXTENSION_FIELDS = Object.freeze([
  'id', 'escrow', 'oldDeadline', 'newDeadline', 'txHash', 'logIndex', 'blockNumber', 'timestamp',
]);
export const CALLBACK_SKIP_FIELDS = Object.freeze([
  'id', 'escrow', 'action', 'stateCode', 'txHash', 'logIndex', 'blockNumber', 'timestamp',
]);

export const PATH_REACTIVE = 'REACTIVE';
export const PATH_FALLBACK = 'FALLBACK';

function bigInt(value, name) {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) return value;
  if (typeof value === 'string' && /^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value).toString();
  throw new TypeError(`${name}: non-negative integer expected`);
}

function bytes(value, name, size) {
  if (typeof value !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(value)) {
    throw new TypeError(`${name}: 0x… hexadecimal value expected`);
  }
  if (size !== undefined && value.length !== 2 + size * 2) {
    throw new TypeError(`${name}: ${size} bytes expected`);
  }
  return value.toLowerCase();
}

function uint8(value, name) {
  const n = Number(bigInt(value, name));
  if (n > 255) throw new TypeError(`${name}: uint8 expected`);
  return n;
}

function emptyEscrow(id) {
  const e = {};
  for (const f of ESCROW_FIELDS) e[f] = null;
  e.id = id;
  e.escrowId = id;
  // The simulation plays the v2 main stack (no context in the mapping: deployment v2).
  e.deployment = 'v2';
  e.callbackSkippedCount = '0';
  e.deadlineExtensionCount = '0';
  e.deadlineExtensions = [];
  e.callbackSkips = [];
  return e;
}

/**
 * Equivalent of applyTransition (src/state.ts): current status (NONE if the escrow does not exist),
 * transition() on ABI codes; writes status only if the transition is allowed.
 * Forbidden transition → warnings (log.warning); no-op → no warning entry (log.info).
 * @returns {{ applied: boolean, noop: boolean }}
 */
function applyTransition(entity, toName, ctx) {
  const fromName = entity && entity.status ? entity.status : 'NONE';
  const res = transition(STATUS_CODES[fromName], STATUS_CODES[toName]);
  if (res.ok) {
    entity.status = STATUS_BY_CODE[res.next];
    return { applied: true, noop: false };
  }
  if (res.reason === 'noop') return { applied: false, noop: true };
  ctx.warnings.push({ escrowId: ctx.id, event: ctx.event, reason: res.reason });
  return { applied: false, noop: false };
}

/** Equivalent of log.info: event with no known escrow, ignored for the Escrow entity. */
function notYetLocked(options, id, eventName) {
  if (Array.isArray(options.ignored)) options.ignored.push({ escrowId: id, event: eventName });
}

/**
 * @param {Array<{event: string, args: object, txHash: string, blockNumber: number, logIndex?: number, timestamp: number}>} events
 * @param {{ warnings?: Array<object>, ignored?: Array<object>, fallbackDelay?: string|number }} [options]
 *   warnings receives the rejected transitions (equivalent of log.warning); fallbackDelay (seconds) is used to
 *   compute claimableAt = verifiedAt + fallbackDelay, like the contract's claimableAt(escrowId).
 * @returns {Map<string, object>} Escrow entities keyed by id (decimal escrowId)
 */
export function buildStore(events, options = {}) {
  if (!Array.isArray(events)) throw new TypeError('buildStore: array of events expected');
  const warnings = options.warnings ?? [];
  const fallbackDelay = options.fallbackDelay === undefined || options.fallbackDelay === null
    ? null : bigInt(options.fallbackDelay, 'fallbackDelay');
  const store = new Map();
  for (const [i, ev] of events.entries()) {
    const at = `event ${i} (${ev?.event})`;
    if (!ev || !Object.prototype.hasOwnProperty.call(HANDLED_EVENTS, ev.event)) {
      throw new TypeError(`${at}: event not indexed`);
    }
    const a = ev.args ?? {};
    const id = bigInt(a.escrowId, `${at}.escrowId`);
    const tx = bytes(ev.txHash, `${at}.txHash`, 32);
    const block = bigInt(ev.blockNumber, `${at}.blockNumber`);
    const logIndex = bigInt(ev.logIndex ?? 0, `${at}.logIndex`);
    const ts = bigInt(ev.timestamp, `${at}.timestamp`);
    const ctx = { warnings, id, event: ev.event };
    const current = store.get(id);

    switch (ev.event) {
      case 'FundsLocked': {
        // Only event that creates an escrow: NONE -> LOCKED. A known escrow is never overwritten.
        const e = current ?? emptyEscrow(id);
        if (!applyTransition(current ?? e, 'LOCKED', ctx).applied) break;
        store.set(id, e);
        e.dao = bytes(a.dao, `${at}.dao`, 20);
        e.beneficiary = bytes(a.beneficiary, `${at}.beneficiary`, 20);
        e.amount = bigInt(a.amount, `${at}.amount`);
        e.lockTxHash = tx;
        e.lockedAt = ts;
        e.updatedAtBlock = block;
        break;
      }
      case 'EscrowTermsSet': {
        if (!current) { notYetLocked(options, id, ev.event); break; }
        current.signer = bytes(a.signer, `${at}.signer`, 20);
        current.deadline = bigInt(a.deadline, `${at}.deadline`);
        current.updatedAtBlock = block;
        break;
      }
      case 'MilestoneRegistered': {
        // Emitted by lock() before FundsLocked: ignored if the escrow does not exist yet.
        if (!current) { notYetLocked(options, id, ev.event); break; }
        current.signer = bytes(a.signer, `${at}.signer`, 20);
        current.updatedAtBlock = block;
        break;
      }
      case 'MilestoneVerified': {
        if (!current) { warnings.push({ escrowId: id, event: ev.event, reason: 'forbidden transition NONE -> VERIFIED' }); break; }
        if (!applyTransition(current, 'VERIFIED', ctx).applied) break;
        current.proofHash = bytes(a.proofHash, `${at}.proofHash`, 32);
        current.proofTxHash = tx;
        if (current.verifyTxHash === null) current.verifyTxHash = tx;
        current.verifiedAt = ts;
        current.updatedAtBlock = block;
        break;
      }
      case 'EscrowVerified': {
        // LOCKED -> VERIFIED, or no-op after MilestoneVerified: the fields are enriched in both cases.
        if (!current) { warnings.push({ escrowId: id, event: ev.event, reason: 'forbidden transition NONE -> VERIFIED' }); break; }
        const r = applyTransition(current, 'VERIFIED', ctx);
        if (!r.applied && current.status !== 'VERIFIED') break;
        current.proofHash = bytes(a.proofHash, `${at}.proofHash`, 32);
        current.verifiedAt = bigInt(a.verifiedAt, `${at}.verifiedAt`);
        current.verifyTxHash = tx;
        // Equivalent of claimableAt(escrowId) at the event's block: verifiedAt + fallbackDelay.
        if (fallbackDelay !== null) current.claimableAt = (BigInt(current.verifiedAt) + BigInt(fallbackDelay)).toString();
        current.updatedAtBlock = block;
        break;
      }
      case 'FundsReleased': {
        if (!current) { warnings.push({ escrowId: id, event: ev.event, reason: 'forbidden transition NONE -> RELEASED' }); break; }
        if (!applyTransition(current, 'RELEASED', ctx).applied) break;
        const fallbackSameTx = current.releasePath === PATH_FALLBACK && current.releaseTxHash === tx;
        if (!fallbackSameTx) current.releasePath = PATH_REACTIVE;
        current.proofHash = bytes(a.proofHash, `${at}.proofHash`, 32);
        current.releaseTxHash = tx;
        current.releasedAmount = bigInt(a.amount, `${at}.amount`);
        current.closedAt = ts;
        current.updatedAtBlock = block;
        break;
      }
      case 'FallbackClaimed': {
        // claimFallback emits FundsReleased then FallbackClaimed (same transaction): RELEASED no-op,
        // FALLBACK path. On REFUNDED, or on a release from another transaction: nothing changes.
        if (!current) { warnings.push({ escrowId: id, event: ev.event, reason: 'forbidden transition NONE -> RELEASED' }); break; }
        const r = applyTransition(current, 'RELEASED', ctx);
        if (!r.applied) {
          if (!(current.status === 'RELEASED' && current.releaseTxHash === tx)) {
            if (current.status === 'RELEASED') {
              warnings.push({ escrowId: id, event: ev.event, reason: 'release already indexed from another transaction' });
            }
            break;
          }
        }
        current.releasePath = PATH_FALLBACK;
        if (current.proofHash === null) current.proofHash = bytes(a.proofHash, `${at}.proofHash`, 32);
        current.releaseTxHash = tx;
        current.releasedAmount = bigInt(a.amount, `${at}.amount`);
        if (current.closedAt === null) current.closedAt = ts;
        current.updatedAtBlock = block;
        break;
      }
      case 'FundsRefunded': {
        if (!current) { warnings.push({ escrowId: id, event: ev.event, reason: 'forbidden transition NONE -> REFUNDED' }); break; }
        if (!applyTransition(current, 'REFUNDED', ctx).applied) break;
        current.refundTxHash = tx;
        current.closedAt = ts;
        current.updatedAtBlock = block;
        break;
      }
      case 'DeadlineExtended': {
        // The log is always kept; status is never changed.
        const entry = {
          id: `${tx}-${logIndex}`,
          escrow: id,
          oldDeadline: bigInt(a.oldDeadline, `${at}.oldDeadline`),
          newDeadline: bigInt(a.newDeadline, `${at}.newDeadline`),
          txHash: tx,
          logIndex,
          blockNumber: block,
          timestamp: ts,
        };
        if (!current) { notYetLocked(options, id, ev.event); break; }
        current.deadlineExtensions.push(entry);
        current.deadline = entry.newDeadline;
        current.deadlineExtensionCount = (BigInt(current.deadlineExtensionCount) + 1n).toString();
        current.updatedAtBlock = block;
        break;
      }
      case 'CallbackSkipped': {
        // Log of skipped callbacks; status is never changed.
        const entry = {
          id: `${tx}-${logIndex}`,
          escrow: id,
          action: bytes(a.action, `${at}.action`, 4),
          stateCode: uint8(a.state, `${at}.state`),
          txHash: tx,
          logIndex,
          blockNumber: block,
          timestamp: ts,
        };
        if (!current) { notYetLocked(options, id, ev.event); break; }
        current.callbackSkips.push(entry);
        current.callbackSkippedCount = (BigInt(current.callbackSkippedCount) + 1n).toString();
        current.updatedAtBlock = block;
        break;
      }
      default:
        break;
    }
  }
  return store;
}

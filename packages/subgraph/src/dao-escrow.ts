// DAOEscrow handlers: FundsLocked, EscrowTermsSet, FundsReleased, FundsRefunded,
// EscrowVerified, DeadlineExtended, FallbackClaimed, CallbackSkipped, and EscrowResynced (v2 contracts).
// Every status change goes through applyTransition (src/state.ts). No addresses here:
// the contract read for claimableAt is the one that emitted the event (event.address).
import { BigInt, Bytes } from '@graphprotocol/graph-ts';
import {
  CallbackSkipped,
  DAOEscrow,
  DeadlineExtended,
  EscrowResynced,
  EscrowTermsSet,
  EscrowVerified,
  FallbackClaimed,
  FundsLocked,
  FundsRefunded,
  FundsReleased,
} from '../generated/DAOEscrow/DAOEscrow';
import { CallbackSkip, DeadlineExtension, Escrow } from '../generated/schema';
import {
  escrowEntityId,
  infoNotYetLocked,
  loadEscrow,
  logEntryId,
  newEscrow,
  PATH_FALLBACK,
  PATH_REACTIVE,
  warnRejected,
} from './escrow-entity';
import {
  applyTransition,
  CODE_LOCKED,
  CODE_REFUNDED,
  CODE_RELEASED,
  CODE_VERIFIED,
  STATUS_NONE,
  STATUS_REFUNDED,
  STATUS_RELEASED,
  STATUS_VERIFIED,
} from './state';

/** True if the already indexed release comes from transaction `hash` (null check without overloading). */
function sameTransaction(escrow: Escrow, hash: Bytes): bool {
  const tx = escrow.releaseTxHash;
  if (!tx) return false;
  return tx.toHexString() == hash.toHexString();
}

export function handleFundsLocked(event: FundsLocked): void {
  // Only handler allowed to create an escrow: NONE -> LOCKED via applyTransition.
  // An already known escrow (LOCKED -> LOCKED no-op, or any other state) is never overwritten.
  const existing = loadEscrow(event.params.escrowId);
  let escrow: Escrow;
  if (existing == null) escrow = newEscrow(event.params.escrowId);
  else escrow = existing as Escrow;
  if (!applyTransition(escrow, CODE_LOCKED, 'FundsLocked')) return;
  escrow.dao = event.params.dao;
  escrow.beneficiary = event.params.beneficiary;
  escrow.amount = event.params.amount;
  escrow.lockTxHash = event.transaction.hash;
  escrow.lockedAt = event.block.timestamp;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleEscrowTermsSet(event: EscrowTermsSet): void {
  // Fills in signer and deadline without changing state (or creating an escrow).
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    infoNotYetLocked(event.params.escrowId, 'EscrowTermsSet');
    return;
  }
  escrow.signer = event.params.signer;
  escrow.deadline = event.params.deadline;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleFundsReleased(event: FundsReleased): void {
  // LOCKED | VERIFIED -> RELEASED. REACTIVE path, unless a FallbackClaimed from the same
  // transaction already marked FALLBACK (claimFallback emits FundsReleased then FallbackClaimed).
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    warnRejected(event.params.escrowId, STATUS_NONE, STATUS_RELEASED, 'FundsReleased');
    return;
  }
  if (!applyTransition(escrow, CODE_RELEASED, 'FundsReleased')) return;
  const path = escrow.releasePath;
  let fallbackSameTx = false;
  if (path && path == PATH_FALLBACK) fallbackSameTx = sameTransaction(escrow, event.transaction.hash);
  if (!fallbackSameTx) escrow.releasePath = PATH_REACTIVE;
  escrow.proofHash = event.params.proofHash;
  escrow.releaseTxHash = event.transaction.hash;
  escrow.releasedAmount = event.params.amount;
  escrow.closedAt = event.block.timestamp;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleFundsRefunded(event: FundsRefunded): void {
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    warnRejected(event.params.escrowId, STATUS_NONE, STATUS_REFUNDED, 'FundsRefunded');
    return;
  }
  if (!applyTransition(escrow, CODE_REFUNDED, 'FundsRefunded')) return;
  escrow.refundTxHash = event.transaction.hash;
  escrow.closedAt = event.block.timestamp;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleEscrowVerified(event: EscrowVerified): void {
  // LOCKED -> VERIFIED (no-op if MilestoneVerified already did it: the fields are still
  // enriched). verifiedAt = on-chain timestamp that starts the fallback claim delay.
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    warnRejected(event.params.escrowId, STATUS_NONE, STATUS_VERIFIED, 'EscrowVerified');
    return;
  }
  const applied = applyTransition(escrow, CODE_VERIFIED, 'EscrowVerified');
  if (!applied && escrow.status != STATUS_VERIFIED) return;
  escrow.proofHash = event.params.proofHash;
  escrow.verifiedAt = event.params.verifiedAt;
  escrow.verifyTxHash = event.transaction.hash;
  // claimableAt is read from the contract at the event's block (reflects the current fallbackDelay).
  // Revert or 0 (escrow not VERIFIED on the contract side): claimableAt stays unchanged (null).
  const contract = DAOEscrow.bind(event.address);
  const claimable = contract.try_claimableAt(event.params.escrowId);
  if (!claimable.reverted && claimable.value.gt(BigInt.zero())) {
    escrow.claimableAt = claimable.value;
  }
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleDeadlineExtended(event: DeadlineExtended): void {
  // The log entry is always recorded; the escrow (if known) receives the new deadline.
  // The status is never changed.
  const entry = new DeadlineExtension(logEntryId(event.transaction.hash, event.logIndex));
  entry.escrow = escrowEntityId(event.params.escrowId);
  entry.oldDeadline = event.params.oldDeadline;
  entry.newDeadline = event.params.newDeadline;
  entry.txHash = event.transaction.hash;
  entry.logIndex = event.logIndex;
  entry.blockNumber = event.block.number;
  entry.timestamp = event.block.timestamp;
  entry.save();

  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    infoNotYetLocked(event.params.escrowId, 'DeadlineExtended');
    return;
  }
  escrow.deadline = event.params.newDeadline;
  escrow.deadlineExtensionCount = escrow.deadlineExtensionCount.plus(BigInt.fromI32(1));
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleFallbackClaimed(event: FallbackClaimed): void {
  // Beneficiary's fallback claim. claimFallback emits FundsReleased then FallbackClaimed in the
  // same transaction: the second attempt -> RELEASED is a no-op, and the path becomes FALLBACK.
  // On a REFUNDED escrow (or one released by another transaction), nothing is changed.
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    warnRejected(event.params.escrowId, STATUS_NONE, STATUS_RELEASED, 'FallbackClaimed');
    return;
  }
  const applied = applyTransition(escrow, CODE_RELEASED, 'FallbackClaimed');
  if (!applied) {
    const sameTx = sameTransaction(escrow, event.transaction.hash);
    if (escrow.status != STATUS_RELEASED || !sameTx) {
      if (escrow.status == STATUS_RELEASED) {
        warnRejected(event.params.escrowId, escrow.status, STATUS_RELEASED, 'FallbackClaimed');
      }
      return;
    }
  }
  escrow.releasePath = PATH_FALLBACK;
  if (!escrow.proofHash) escrow.proofHash = event.params.proofHash;
  escrow.releaseTxHash = event.transaction.hash;
  escrow.releasedAmount = event.params.amount;
  if (!escrow.closedAt) escrow.closedAt = event.block.timestamp;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleCallbackSkipped(event: CallbackSkipped): void {
  // Log of callbacks skipped by the contract; the status is never changed.
  const entry = new CallbackSkip(logEntryId(event.transaction.hash, event.logIndex));
  entry.escrow = escrowEntityId(event.params.escrowId);
  entry.action = event.params.action;
  entry.stateCode = event.params.state;
  entry.txHash = event.transaction.hash;
  entry.logIndex = event.logIndex;
  entry.blockNumber = event.block.number;
  entry.timestamp = event.block.timestamp;
  entry.save();

  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    infoNotYetLocked(event.params.escrowId, 'CallbackSkipped');
    return;
  }
  escrow.callbackSkippedCount = escrow.callbackSkippedCount.plus(BigInt.fromI32(1));
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

/**
 * Re-announcement of an open escrow to the reactive contract (v2 contracts, DAOEscrow.resyncTerms): count, time and
 * transaction. The status is never changed (a resync moves no funds).
 */
export function handleEscrowResynced(event: EscrowResynced): void {
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    infoNotYetLocked(event.params.escrowId, 'EscrowResynced');
    return;
  }
  const count = escrow.resyncCount;
  escrow.resyncCount = count ? count.plus(BigInt.fromI32(1)) : BigInt.fromI32(1);
  escrow.lastResyncAt = event.block.timestamp;
  escrow.resyncTxHash = event.transaction.hash;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

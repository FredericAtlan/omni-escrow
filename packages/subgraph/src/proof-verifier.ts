// ProofVerifier handlers: MilestoneRegistered, MilestoneVerified.
// Every status change goes through applyTransition (src/state.ts). No addresses here.
import { MilestoneRegistered, MilestoneVerified } from '../generated/ProofVerifier/ProofVerifier';
import { infoNotYetLocked, loadEscrow, warnRejected } from './escrow-entity';
import { applyTransition, CODE_VERIFIED, STATUS_NONE, STATUS_VERIFIED } from './state';

export function handleMilestoneRegistered(event: MilestoneRegistered): void {
  // Fills in the signer without changing state or creating an escrow. Emitted by lock() before
  // FundsLocked: ignored in that case, the signer then arrives with EscrowTermsSet.
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    infoNotYetLocked(event.params.escrowId, 'MilestoneRegistered');
    return;
  }
  escrow.signer = event.params.signer;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

export function handleMilestoneVerified(event: MilestoneVerified): void {
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    warnRejected(event.params.escrowId, STATUS_NONE, STATUS_VERIFIED, 'MilestoneVerified');
    return;
  }
  // LOCKED -> VERIFIED (proof accepted). verifyTxHash is set here only if absent:
  // EscrowVerified (recordVerification) later replaces it with its own transaction.
  if (!applyTransition(escrow, CODE_VERIFIED, 'MilestoneVerified')) return;
  escrow.proofHash = event.params.proofHash;
  escrow.proofTxHash = event.transaction.hash;
  if (!escrow.verifyTxHash) escrow.verifyTxHash = event.transaction.hash;
  escrow.verifiedAt = event.block.timestamp;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

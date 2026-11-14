// Shared access to the Escrow entity for the DAOEscrow and ProofVerifier handlers.
// No addresses here: addresses live only in networks.json / subgraph.yaml.
import { BigInt, Bytes, dataSource, log } from '@graphprotocol/graph-ts';
import { Escrow } from '../generated/schema';

/** Release paths (values of the schema's ReleasePath enum). */
export const PATH_REACTIVE = 'REACTIVE';
export const PATH_FALLBACK = 'FALLBACK';

/** Id of an immutable log entity: txHash-logIndex. */
export function logEntryId(txHash: Bytes, logIndex: BigInt): string {
  return txHash.toHexString() + '-' + logIndex.toString();
}

/**
 * Dedicated stacks (scenarios E1, E4): same contract, different address. The data source context (subgraph.yaml)
 * provides an id offset (1,000,000 for E1, 2,000,000 for E4) and the stack name, so escrows from these stacks do
 * not mix with those of the main stack, whose ids stay unchanged (no context).
 */
export function escrowIdOffset(): BigInt {
  const v = dataSource.context().get('escrowIdOffset');
  return v == null ? BigInt.zero() : v.toBigInt();
}

export function stackName(): string | null {
  const v = dataSource.context().get('stack');
  return v == null ? null : v.toString();
}

/** Contract escrowId → indexed escrowId (offset on a dedicated stack). */
export function indexedEscrowId(escrowId: BigInt): BigInt {
  return escrowId.plus(escrowIdOffset());
}

export function escrowEntityId(escrowId: BigInt): string {
  return indexedEscrowId(escrowId).toString();
}

/** Loads the existing escrow, or null (never creates one). */
export function loadEscrow(escrowId: BigInt): Escrow | null {
  return Escrow.load(escrowEntityId(escrowId));
}

/**
 * New entity WITHOUT a status: the FundsLocked handler (the only event allowed to
 * create an escrow) applies applyTransition(NONE -> LOCKED) before saving it.
 */
export function newEscrow(escrowId: BigInt): Escrow {
  const escrow = new Escrow(escrowEntityId(escrowId));
  escrow.escrowId = indexedEscrowId(escrowId);
  escrow.stack = stackName();
  escrow.callbackSkippedCount = BigInt.zero();
  escrow.deadlineExtensionCount = BigInt.zero();
  return escrow;
}

/**
 * EscrowTermsSet / MilestoneRegistered never change the state: on an escrow that is not
 * known yet (MilestoneRegistered is emitted by lock() before FundsLocked), the event is
 * ignored; signer and deadline are filled in by EscrowTermsSet, emitted after FundsLocked.
 */
export function infoNotYetLocked(escrowId: BigInt, eventName: string): void {
  log.info('Escrow {}: {} before FundsLocked, ignored (no state change)', [
    escrowId.toString(),
    eventName,
  ]);
}

/** Logs a forbidden transition without interrupting indexing. */
export function warnRejected(escrowId: BigInt, from: string, to: string, eventName: string): void {
  log.warning('Escrow {}: transition {} -> {} rejected ({}); event ignored for the status', [
    escrowId.toString(),
    from,
    to,
    eventName,
  ]);
}

// DAOEscrow handlers of the v3 deployment (source DAOEscrowV3). The nine events shared with v2 keep the same
// signatures (tests/subgraph-manifest.test.mjs compares the two ABIs): their v2 handlers are reused as they are, and
// the source's context (stack v3, offset, deployment) keeps the v3 escrows apart. Only the events added in v3 have
// their own handler here. No addresses here.
import {
  CallbackFeeSet,
  EscrowCreditWithdrawn,
  EscrowGasToppedUp,
  EscrowPaymentCredited,
} from '../generated/DAOEscrowV3/DAOEscrow';
import { CallbackFeeChange, CreditWithdrawal, GasTopUp } from '../generated/schema';
import { deploymentName, infoNotYetLocked, loadEscrow, logEntryId } from './escrow-entity';

export {
  handleCallbackSkipped,
  handleDeadlineExtended,
  handleEscrowResynced,
  handleEscrowTermsSet,
  handleEscrowVerified,
  handleFallbackClaimed,
  handleFundsLocked,
  handleFundsRefunded,
  handleFundsReleased,
} from './dao-escrow';

/**
 * The token refused the push of a release or a refund: the amount is credited to `to` instead (emitted just before
 * FundsReleased / FundsRefunded, same transaction). The status is never changed here: the closing event that follows
 * applies it. The escrow keeps who was credited and how much, so the cockpit can say "credited, to withdraw".
 */
export function handleEscrowPaymentCredited(event: EscrowPaymentCredited): void {
  const escrow = loadEscrow(event.params.escrowId);
  if (escrow == null) {
    infoNotYetLocked(event.params.escrowId, 'EscrowPaymentCredited');
    return;
  }
  const before = escrow.creditedAmount;
  escrow.creditedTo = event.params.to;
  escrow.creditedAmount = before ? before.plus(event.params.amount) : event.params.amount;
  escrow.creditTxHash = event.transaction.hash;
  escrow.updatedAtBlock = event.block.number;
  escrow.save();
}

/** Credit withdrawn (withdrawCredit / withdrawCreditTo): per account, logged as it is. */
export function handleEscrowCreditWithdrawn(event: EscrowCreditWithdrawn): void {
  const entry = new CreditWithdrawal(logEntryId(event.transaction.hash, event.logIndex));
  entry.deployment = deploymentName();
  entry.account = event.params.account;
  entry.to = event.params.to;
  entry.amount = event.params.amount;
  entry.txHash = event.transaction.hash;
  entry.logIndex = event.logIndex;
  entry.blockNumber = event.block.number;
  entry.timestamp = event.block.timestamp;
  entry.save();
}

/** Callback gas deposited with depositGas on the DAOEscrow. */
export function handleEscrowGasToppedUp(event: EscrowGasToppedUp): void {
  const entry = new GasTopUp(logEntryId(event.transaction.hash, event.logIndex));
  entry.deployment = deploymentName();
  entry.contract = 'DAOEscrow';
  entry.contractAddress = event.address;
  entry.from = event.params.from;
  entry.amount = event.params.amount;
  entry.balance = event.params.balance;
  entry.txHash = event.transaction.hash;
  entry.logIndex = event.logIndex;
  entry.blockNumber = event.block.number;
  entry.timestamp = event.block.timestamp;
  entry.save();
}

/** Callback fee changed by the owner: lock() then requires the new fee as value. */
export function handleCallbackFeeSet(event: CallbackFeeSet): void {
  const entry = new CallbackFeeChange(logEntryId(event.transaction.hash, event.logIndex));
  entry.deployment = deploymentName();
  entry.oldFee = event.params.oldFee;
  entry.newFee = event.params.newFee;
  entry.txHash = event.transaction.hash;
  entry.logIndex = event.logIndex;
  entry.blockNumber = event.block.number;
  entry.timestamp = event.block.timestamp;
  entry.save();
}


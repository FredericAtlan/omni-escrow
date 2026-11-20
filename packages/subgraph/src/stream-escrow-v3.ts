// StreamEscrow handler of the v3 deployment (source StreamEscrowV3): only the callback gas deposits (GasToppedUp),
// logged with those of the DAOEscrow (GasTopUp). The streams themselves are not indexed. No addresses here.
import { GasToppedUp } from '../generated/StreamEscrowV3/StreamEscrow';
import { GasTopUp } from '../generated/schema';
import { deploymentName, logEntryId } from './escrow-entity';

export function handleGasToppedUp(event: GasToppedUp): void {
  const entry = new GasTopUp(logEntryId(event.transaction.hash, event.logIndex));
  entry.deployment = deploymentName();
  entry.contract = 'StreamEscrow';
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

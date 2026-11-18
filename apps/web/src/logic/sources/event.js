// Event type shared by the Live and Simulate sources:
// { id, name, contract, chain, escrowId, txHash, blockTimestamp, args }.
import { EVENT_CONTRACT, EVENT_RANK, READ_EVENT_CONTRACT } from '../graph-model.js';
import { isTxHash } from '../explorers.js';

export const EVENT_KEYS = Object.freeze(['id', 'name', 'contract', 'chain', 'escrowId', 'txHash', 'blockTimestamp', 'args']);

function toSeconds(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Builds a typed event. The subgraph indexes Ethereum Sepolia: the events of DAOEscrow and ProofVerifier are
 * emitted on 'sepolia' (the Lasna callback ends in a Sepolia transaction of DAOEscrow).
 */
export function makeEvent({ name, escrowId, txHash, blockTimestamp, args = {}, chain = 'sepolia' }) {
  const hash = isTxHash(txHash) ? txHash.toLowerCase() : null;
  const id = String(escrowId);
  return {
    id: `${hash ?? 'nohash'}-${name}-${id}`,
    name,
    contract: EVENT_CONTRACT[name] ?? READ_EVENT_CONTRACT[name],
    chain,
    escrowId: id,
    txHash: hash,
    blockTimestamp: toSeconds(blockTimestamp),
    args: { ...args },
  };
}

// An event outside the life cycle (CallbackSkipped) comes after the others of the same second.
const rankOf = (name) => EVENT_RANK[name] ?? Object.keys(EVENT_RANK).length;

/** Stable chronological sort: timestamp, then life-cycle rank, then escrow. */
export function compareEvents(a, b) {
  return (a.blockTimestamp - b.blockTimestamp)
    || (rankOf(a.name) - rankOf(b.name))
    || (Number(a.escrowId) - Number(b.escrowId));
}

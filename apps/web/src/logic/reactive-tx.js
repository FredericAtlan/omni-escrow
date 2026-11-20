// What stages[].reactiveTx of a recorded run (deployments/testnet.json liveScenarios.<run>) points to. The same field
// holds two kinds of transaction, checked on-chain by reading each hash on both networks:
// - P1 and P1R: the Reactive decision, a transaction of the Lasna network (to its system contract): Reactscan;
// - P4R: the Reactive callback, sent on Sepolia by the callback proxy to the escrow: Etherscan.
// Every reader (audit, plan proofs, 3D) takes the chain from here, never from a guess of its own. A stage may declare
// its own (reactiveTxChain: 'lasna' | 'sepolia'), which wins. Pure module (node --test).
import { isTxHash } from './explorers.js';

/** Kind of the reactiveTx of each recorded run: 'decision' on Lasna, 'callback' on Sepolia. */
export const REACTIVE_TX_KIND = Object.freeze({ P1: 'decision', P1R: 'decision', P4R: 'callback' });

const CHAIN_OF_KIND = Object.freeze({ decision: 'lasna', callback: 'sepolia' });
const KIND_OF_CHAIN = Object.freeze({ lasna: 'decision', sepolia: 'callback' });

/**
 * The reactiveTx of a stage as { hash, chain, kind }, or null without a well-formed hash or a known chain.
 * @param {string} runKey key of the run in liveScenarios ('P1', 'P1R', 'P4R')
 * @param {object} stage one entry of its stages[] (reactiveTx: a hash, or { hash, event })
 */
export function reactiveTxOf(runKey, stage) {
  const raw = stage?.reactiveTx;
  const hash = typeof raw === 'string' ? raw : raw?.hash;
  if (!isTxHash(hash)) return null;
  const declared = CHAIN_OF_KIND[KIND_OF_CHAIN[stage?.reactiveTxChain]] ? stage.reactiveTxChain : null;
  const kind = declared ? KIND_OF_CHAIN[declared] : REACTIVE_TX_KIND[runKey] ?? null;
  if (!kind) return null;
  return Object.freeze({ hash, chain: CHAIN_OF_KIND[kind], kind });
}

/** Chain of the reactiveTx of a run's stages ('lasna' | 'sepolia'), or null for an unknown run. */
export const reactiveTxChain = (runKey) => CHAIN_OF_KIND[REACTIVE_TX_KIND[runKey]] ?? null;

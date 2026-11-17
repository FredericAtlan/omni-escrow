// Reactive decisions on Lasna of a scenario run on testnet: pure logic, importable by node --test.
// The subgraph indexes Ethereum Sepolia only, so the Lasna transactions of the reactive loop (ReleaseRequested,
// RefundRequested) are read from the public deployment record, deployments/testnet.json
// (liveScenarios.<id>.stages[].reactiveTx, checked on-chain when recorded), the same way logic/token-amount.js reads
// config/token.json. No hash is written in this module: every value comes from that file.
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import { isTxHash } from './explorers.js';

/** Event emitted on Lasna by the reactive contract, from the final outcome of the escrow. */
const EVENT_BY_OUTCOME = Object.freeze({ RELEASED: 'ReleaseRequested', REFUNDED: 'RefundRequested' });
export const REACTIVE_EVENTS = Object.freeze(['ReleaseRequested', 'RefundRequested']);

function decisionOf(stage) {
  const raw = stage?.reactiveTx;
  const hash = typeof raw === 'string' ? raw : raw?.hash;
  if (!isTxHash(hash)) return null;
  const declared = typeof raw === 'object' && raw !== null ? raw.event : stage.reactiveEvent;
  const event = REACTIVE_EVENTS.includes(declared) ? declared : EVENT_BY_OUTCOME[stage.outcome] ?? null;
  return Object.freeze({ hash, event });
}

/**
 * Map escrowId → { hash, event } of the Lasna decisions recorded for a scenario. Empty when the scenario or its
 * stages are missing; an escrow without a well-formed reactiveTx is simply absent.
 * @param {string} scenarioId e.g. 'P1'
 * @param {object} [deployment] deployment record (injectable for the tests)
 * @returns {Map<number, { hash: string, event: 'ReleaseRequested'|'RefundRequested'|null }>}
 */
export function reactiveDecisionsFor(scenarioId, deployment = TESTNET_DEPLOYMENT) {
  const out = new Map();
  const stages = deployment?.liveScenarios?.[scenarioId]?.stages;
  if (!Array.isArray(stages)) return out;
  for (const stage of stages) {
    const id = Number(stage?.escrowId);
    if (!Number.isSafeInteger(id)) continue;
    const decision = decisionOf(stage);
    if (decision) out.set(id, decision);
  }
  return out;
}

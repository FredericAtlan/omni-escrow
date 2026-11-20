// Reactive decisions on Lasna of a scenario run on testnet: pure logic, importable by node --test.
// The subgraph indexes Ethereum Sepolia only, so the Lasna transactions of the reactive loop (ReleaseRequested,
// RefundRequested) are read from the public deployment record, deployments/testnet.json
// (liveScenarios.<id>.stages[].reactiveTx, checked on-chain when recorded), the same way logic/token-amount.js reads
// config/token.json. No hash is written in this module: every value comes from that file.
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import { reactiveTxOf } from './reactive-tx.js';

/** Event emitted on Lasna by the reactive contract, from the final outcome of the escrow. */
const EVENT_BY_OUTCOME = Object.freeze({ RELEASED: 'ReleaseRequested', REFUNDED: 'RefundRequested' });

/**
 * Decision the reactive contract takes for each of its events (EscrowReactiveRelay / OmniEscrowReactive): pay the
 * trade, refund the homeowner, ignore a log (duplicate or dust), retry a callback that did not land, remove an
 * escrow from the list once its attempts are spent.
 */
export const DECISION_BY_EVENT = Object.freeze({
  ReleaseRequested: 'pay',
  RefundRequested: 'refund',
  DuplicateLogIgnored: 'ignore',
  GasTopUpIgnored: 'ignore',
  ReleaseRetried: 'retry',
  EntryUnlisted: 'unlist',
});
/** The five decisions, in the order the cockpit lists them. */
export const REACTIVE_DECISIONS = Object.freeze(['pay', 'refund', 'ignore', 'retry', 'unlist']);
export const REACTIVE_EVENTS = Object.freeze(Object.keys(DECISION_BY_EVENT));
const DECISION_BY_OUTCOME = Object.freeze({ RELEASED: 'pay', REFUNDED: 'refund' });

/**
 * Decision of a reactive row: from its Lasna event when known, otherwise from the final state of the escrow
 * ('RELEASED' → pay, 'REFUNDED' → refund); null when neither says anything.
 */
export function decisionOfEvent(event, outcome = null) {
  return DECISION_BY_EVENT[event] ?? DECISION_BY_OUTCOME[outcome] ?? null;
}

/**
 * Key of the recorded run of a scenario in deployments/testnet.json: the cockpit plays P1 and P4 from their real runs
 * P1R and P4R (the escrow ids of config/live-scenarios.json). Same mapping as logic/run-audit.js.
 */
export const RUN_KEYS = Object.freeze({ P1: 'P1R', P4: 'P4R' });

// Only a reactiveTx that is a decision on Lasna (logic/reactive-tx.js): a run whose reactiveTx is the Sepolia callback
// (P4R) gives no Lasna decision, never a Sepolia hash shown as one.
function decisionOf(stage, scenarioId) {
  const r = reactiveTxOf(scenarioId, stage);
  if (!r || r.chain !== 'lasna') return null;
  const { hash } = r;
  const raw = stage?.reactiveTx;
  const declared = typeof raw === 'object' && raw !== null ? raw.event : stage.reactiveEvent;
  const event = REACTIVE_EVENTS.includes(declared) ? declared : EVENT_BY_OUTCOME[stage.outcome] ?? null;
  return Object.freeze({ hash, event });
}

/**
 * Map escrowId → { hash, event } of the Lasna decisions recorded for a scenario. Empty when the scenario or its
 * stages are missing; an escrow without a well-formed reactiveTx is simply absent.
 * @param {string} scenarioId e.g. 'P1' (read from its recorded run 'P1R', see RUN_KEYS)
 * @param {object} [deployment] deployment record (injectable for the tests)
 * @returns {Map<number, { hash: string, event: 'ReleaseRequested'|'RefundRequested'|null }>}
 */
export function reactiveDecisionsFor(scenarioId, deployment = TESTNET_DEPLOYMENT) {
  const out = new Map();
  const runs = deployment?.liveScenarios;
  // The recorded run (P1R) when the record has it, else the scenario's own entry (older records, tests).
  const key = runs?.[RUN_KEYS[scenarioId]] ? RUN_KEYS[scenarioId] : scenarioId;
  const stages = runs?.[key]?.stages;
  if (!Array.isArray(stages)) return out;
  for (const stage of stages) {
    const id = Number(stage?.escrowId);
    if (!Number.isSafeInteger(id)) continue;
    const decision = decisionOf(stage, scenarioId);
    if (decision) out.set(id, decision);
  }
  return out;
}

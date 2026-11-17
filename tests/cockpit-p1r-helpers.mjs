// Shared data of the Pool project real run (deployments/testnet.json liveScenarios.P1R), served by a simulated
// subgraph answer. The transaction hashes the recorded run keeps (lockTx, submitProofTx, reactiveTx) are used AS
// RECORDED. The subgraph alone knows the Sepolia transaction of the release or of the refund and the block times: the
// recorded run does not keep them, so they are listed in NOT_RECORDED and replaced by readable fictitious stand-ins
// (counters), which the tests never present as recorded values.
import { readFileSync } from 'node:fs';
import { escrowIdsFor, liveRunStages } from '../apps/web/src/logic/live-scenarios.js';
import { createPlanLiveSource } from '../apps/web/src/logic/plan.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';

export const DEPLOYMENT = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
export const CONFIG = JSON.parse(readFileSync(new URL('../config/live-scenarios.json', import.meta.url), 'utf8'));
export const RUN = DEPLOYMENT.liveScenarios.P1R;
export const IDS = escrowIdsFor('P1', CONFIG);
export const STAGES = liveRunStages(DEPLOYMENT, IDS);

/** Fields of the simulated subgraph answer that the recorded run does not hold (name → reason). */
export const NOT_RECORDED = Object.freeze({
  releaseTxHash: 'Sepolia transaction of the reactive release: indexed by the subgraph, not kept in deployments/testnet.json',
  refundTxHash: 'Sepolia transaction of the cron refund: indexed by the subgraph, not kept in deployments/testnet.json',
  timestamps: 'block times of the run: indexed by the subgraph, not kept in deployments/testnet.json',
});

const standIn = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const recordedOrNull = (v) => (typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v) ? v : null);

export const S = RUN.until - 30 * 60;
// Times of the simulated real run (seconds after S), per escrow: lock, deadline, verification, closing.
const TIMES = {
  180: { lock: 0, deadline: 1500, verified: 150 },
  181: { lock: 20, deadline: 1500, verified: 210 },
  182: { lock: 40, deadline: 1500, verified: 270 },
  183: { lock: 60, deadline: 500, verified: null, refunded: 600 },
  185: { lock: 700, deadline: 1700, verified: 800 },
  184: { lock: 80, deadline: 1600, verified: 900 },
};
export const AT = Object.freeze({ beforeRefund: S + 550, afterRefund: S + 650, relocked: S + 750, paid: S + 860, end: S + 1000 });

/** Simulated subgraph answer of the six escrows: recorded hashes where the run keeps them. */
export function p1rLiveResponse() {
  const escrows = RUN.stages.map((s, i) => {
    const tm = TIMES[s.escrowId];
    const refunded = s.outcome === 'REFUNDED';
    const verifiedAt = refunded ? null : S + tm.verified;
    const closedAt = refunded ? S + tm.refunded : verifiedAt + 45;
    const proofTx = refunded ? null : recordedOrNull(s.submitProofTx);
    return {
      id: String(s.escrowId), escrowId: String(s.escrowId), status: refunded ? 'REFUNDED' : 'RELEASED', dao: null, beneficiary: null,
      amount: s.amount, deadline: String(S + tm.deadline), proofHash: refunded ? null : recordedOrNull(s.proofHash),
      lockTxHash: recordedOrNull(s.lockTx),
      proofTxHash: proofTx, verifyTxHash: null,
      releaseTxHash: refunded ? null : (recordedOrNull(s.releaseTx) ?? standIn(s.escrowId * 100 + 3)),
      refundTxHash: refunded ? (recordedOrNull(s.refundTx) ?? standIn(s.escrowId * 100 + 4)) : null,
      releasePath: refunded ? null : 'REACTIVE', releasedAmount: null,
      lockedAt: String(S + tm.lock), verifiedAt: verifiedAt === null ? null : String(verifiedAt), closedAt: String(closedAt),
      updatedAtBlock: String(1000 + i), deadlineExtensions: [],
    };
  });
  return { data: { escrows } };
}

/** Typed events of P1 in Real run, read through the plan's own live source. */
export async function liveEvents() {
  const { fetch } = countingFetch(p1rLiveResponse());
  const source = createPlanLiveSource('P1', CONFIG, { url: TEST_URL, fetch, schedule: () => () => {} });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return got;
}

// Helper (not a test): a subgraph response of the Real run of P1 in the shape of the live subgraph (Escrow entities
// with their real fields), built from deployments/testnet.json liveScenarios.P1 (escrow ids, amounts, outcome) and
// timestamps over a few minutes ending at the 'until' of config/live-scenarios.json history. Transaction hashes are
// built at run time (no 64-hex literal in the repository); no address is invented (dao / beneficiary left null).
import { readFileSync } from 'node:fs';
import { reactiveDecisionsFor } from '../apps/web/src/logic/reactive-decisions.js';

const DEPLOYMENT = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
export const P1_RUN = DEPLOYMENT.liveScenarios.P1;
export const P1_IDS = P1_RUN.escrowIds.map(String);
/**
 * Lasna decisions of this same run (liveScenarios.P1), for planProofRows: the cockpit reads the recorded run P1R by
 * default (logic/reactive-decisions.js RUN_KEYS), whose escrow ids are not the ones replayed here.
 */
export const P1_REACTIVE = reactiveDecisionsFor('P1', { liveScenarios: { P1: P1_RUN } });

const hashOf = (n) => `0x${n.toString(16).padStart(64, '0')}`;

/** Start of the simulated real run: 18 minutes before the recorded end of P1. */
export const RUN_START = P1_RUN.until - 18 * 60;

/** Escrow entities of the P1 run: locks 20 s apart, proofs and callbacks over the following minutes, CRON refund. */
export function p1LiveResponse() {
  const escrows = P1_RUN.stages.map((s, i) => {
    const refunded = s.outcome === 'REFUNDED';
    const lockedAt = RUN_START + i * 20;
    const deadline = RUN_START + 300 + i * 120;
    const verifiedAt = refunded ? null : RUN_START + 150 + i * 60;
    const closedAt = refunded ? deadline + 90 : verifiedAt + 45;
    const n = s.escrowId * 100;
    return {
      id: String(s.escrowId), escrowId: String(s.escrowId), status: refunded ? 'REFUNDED' : 'RELEASED', dao: null, beneficiary: null,
      amount: s.amount, deadline: String(deadline), proofHash: refunded ? null : hashOf(n + 9), lockTxHash: hashOf(n + 1),
      proofTxHash: refunded ? null : hashOf(n + 2), verifyTxHash: null, releaseTxHash: refunded ? null : hashOf(n + 3),
      refundTxHash: refunded ? hashOf(n + 4) : null, releasePath: refunded ? null : 'REACTIVE', releasedAmount: null,
      lockedAt: String(lockedAt), verifiedAt: verifiedAt === null ? null : String(verifiedAt), closedAt: String(closedAt),
      updatedAtBlock: String(1000 + i), deadlineExtensions: [],
    };
  });
  return { data: { escrows } };
}

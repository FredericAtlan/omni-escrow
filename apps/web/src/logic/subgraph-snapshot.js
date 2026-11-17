// Recorded snapshot of the subgraph (config/subgraph-snapshot.json, written by scripts/subgraph-snapshot.mjs from the
// real response of the subgraph for the escrows of config/live-scenarios.json). When the subgraph does not answer
// (outage, daily quota of The Graph Studio), Real run replays this recorded response, announced as 'Recorded from our
// testnet run'. Never fictitious data: the snapshot is the subgraph's own response, hashes unchanged.
// Pure module (node --test): the snapshot object is passed in by the caller (data/recorded-snapshot.js in the app).
import { tryNormalizeEscrowId } from './live-scenarios.js';

/** Key of the recorded response of the cockpit query (logic/queries.js cockpitQuery) for the escrows of the record. */
export const SNAPSHOT_QUERY_KEY = 'escrows';

/** Fields of deployments/testnet.json copied in the snapshot: networks and contract addresses of the main stack. */
export const SNAPSHOT_DEPLOYMENT_FIELDS = Object.freeze([
  'originChainId', 'reactiveChainId', 'deployedAt', 'daoEscrow', 'proofVerifier', 'reactiveContract', 'usdc', 'callbackProxy',
]);

/** Deployment block of a snapshot: the SNAPSHOT_DEPLOYMENT_FIELDS of a deployment record, copied as they are. */
export function deploymentBlock(deployment) {
  const out = {};
  for (const k of SNAPSHOT_DEPLOYMENT_FIELDS) if (deployment && deployment[k] !== undefined) out[k] = deployment[k];
  return out;
}

/** True when `snapshot` is a recorded subgraph response with at least one escrow. */
export function isSnapshotAvailable(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.recordedFrom !== 'subgraph') return false;
  const escrows = snapshot.responses?.[SNAPSHOT_QUERY_KEY]?.escrows;
  return Array.isArray(escrows) && escrows.length > 0;
}

/**
 * Recorded response for a query, in the format of the subgraph's `data`: { escrows: [...] }, restricted to the escrows
 * asked (`variables.escrowIds`, decimal ids; all of them when absent). null when the snapshot has no such response or
 * none of the escrows asked.
 */
export function snapshotResponse(snapshot, queryKey = SNAPSHOT_QUERY_KEY, variables = {}) {
  if (!isSnapshotAvailable(snapshot)) return null;
  const data = snapshot.responses[queryKey];
  if (!data || !Array.isArray(data.escrows)) return null;
  const wanted = Array.isArray(variables?.escrowIds) && variables.escrowIds.length > 0
    ? new Set(variables.escrowIds.map(tryNormalizeEscrowId).filter((id) => id !== null)) : null;
  const escrows = wanted === null ? data.escrows
    : data.escrows.filter((e) => wanted.has(tryNormalizeEscrowId(e?.escrowId ?? e?.id)));
  // Escrows outside the record (a visitor's own escrow) were never recorded: no recorded answer for them.
  return escrows.length > 0 ? { escrows } : null;
}

/** Date of the recording (YYYY-MM-DD), or null. */
export function recordedDate(snapshot) {
  const at = typeof snapshot?.recordedAt === 'string' ? snapshot.recordedAt : '';
  return /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : null;
}

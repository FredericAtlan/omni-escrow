// GraphQL query of the cockpit. Entities and fields taken from packages/subgraph/schema.graphql
// (checked by tests/cockpit-sources.test.mjs and executed against the mock typed by that schema).

export const ESCROW_FIELDS = Object.freeze([
  'id',
  'escrowId',
  'status',
  'dao',
  'beneficiary',
  'amount',
  // Who approves, designated at the lock (EscrowTermsSet): the tracking page names the account to connect.
  'signer',
  'deadline',
  'proofHash',
  'lockTxHash',
  'proofTxHash',
  'verifyTxHash',
  'releaseTxHash',
  'refundTxHash',
  'releasePath',
  'releasedAmount',
  'lockedAt',
  'verifiedAt',
  'closedAt',
  'updatedAtBlock',
]);

export const DEADLINE_EXTENSION_FIELDS = Object.freeze(['id', 'oldDeadline', 'newDeadline', 'txHash', 'timestamp']);

// Callbacks the escrow skipped (CallbackSkipped): a late Reactive callback on an escrow already closed (E1).
export const CALLBACK_SKIP_FIELDS = Object.freeze(['id', 'action', 'stateCode', 'txHash', 'timestamp']);

export const DEFAULT_FIRST = 20;

/**
 * Query of the latest updated escrows (most recent first). With `escrowId` (decimal string, see
 * logic/live-scenarios.js), only that escrow: `where: { id }` — the Escrow id of the deployed schema is the escrowId
 * in decimal (packages/subgraph/src/escrow-entity.ts). The client-side filter stays the tested guarantee.
 */
export function cockpitQuery(first = DEFAULT_FIRST, { escrowId = null, escrowIds = null } = {}) {
  const n = Number.isInteger(first) && first > 0 && first <= 1000 ? first : DEFAULT_FIRST;
  const ids = Array.isArray(escrowIds) && escrowIds.length > 0 && escrowIds.every((id) => typeof id === 'string' && /^[0-9]+$/.test(id))
    ? escrowIds : null;
  const where = ids && ids.length > 1 ? `, where: { id_in: [${ids.map((id) => `"${id}"`).join(', ')}] }`
    : ids ? `, where: { id: "${ids[0]}" }`
      : typeof escrowId === 'string' && /^[0-9]+$/.test(escrowId) ? `, where: { id: "${escrowId}" }` : '';
  return `{ escrows(first: ${n}, orderBy: updatedAtBlock, orderDirection: desc${where}) { ${ESCROW_FIELDS.join(' ')} deadlineExtensions { ${DEADLINE_EXTENSION_FIELDS.join(' ')} } callbackSkips { ${CALLBACK_SKIP_FIELDS.join(' ')} } } }`;
}

export const COCKPIT_QUERY = cockpitQuery();

// Subgraph Escrow entities (packages/subgraph/schema.graphql) → notifiable events.
// Pure module: the HTTP request is made by scripts/notify-live.mjs.
import { deadlineSoonEvent, findDeadlinesWithin24h } from './deadline.mjs';

/** GraphQL query for recent escrows (fields of packages/subgraph/schema.graphql). */
export const ESCROWS_QUERY = `{ escrows(first: 100, orderBy: updatedAtBlock, orderDirection: desc) {
  id dao beneficiary amount deadline status releasePath releasedAmount
  verifyTxHash releaseTxHash refundTxHash
  deadlineExtensions { oldDeadline newDeadline txHash }
} }`;

const present = (v) => typeof v === 'string' && v !== '';

/**
 * Notifications to produce for an escrow: release (reactive or fallback path, only one), refund,
 * verification, extensions. Each entry carries a stable deduplication key.
 */
export function escrowToNotifiableEvents(escrow) {
  const id = String(escrow.id);
  const out = [];
  if (present(escrow.verifyTxHash)) {
    out.push({ name: 'EscrowVerified', txHash: escrow.verifyTxHash, args: { escrowId: id } });
  }
  for (const ext of escrow.deadlineExtensions ?? []) {
    out.push({ name: 'DeadlineExtended', txHash: ext.txHash, args: { escrowId: id, oldDeadline: ext.oldDeadline, newDeadline: ext.newDeadline } });
  }
  if (present(escrow.releaseTxHash)) {
    // claimFallback emits FundsReleased then FallbackClaimed in the same tx: a single notification, the fallback one.
    const name = escrow.releasePath === 'FALLBACK' ? 'FallbackClaimed' : 'FundsReleased';
    out.push({ name, txHash: escrow.releaseTxHash, args: { escrowId: id, beneficiary: escrow.beneficiary, amount: escrow.releasedAmount ?? escrow.amount } });
  }
  if (present(escrow.refundTxHash)) {
    out.push({ name: 'FundsRefunded', txHash: escrow.refundTxHash, args: { escrowId: id, dao: escrow.dao, amount: escrow.amount } });
  }
  return out.map((event) => ({ key: `${event.name}:${id}:${event.txHash}`, event }));
}

/** All notifications for a subgraph response, including "deadline in 24 h" at nowSec. */
export function planNotifications(escrows, nowSec) {
  const plan = escrows.flatMap((escrow) => escrowToNotifiableEvents(escrow).map((item) => ({ ...item, escrow })));
  for (const escrow of findDeadlinesWithin24h(escrows, nowSec)) {
    plan.push({ key: `DeadlineSoon:${escrow.id}:${escrow.deadline}`, event: deadlineSoonEvent(escrow), escrow });
  }
  return plan;
}

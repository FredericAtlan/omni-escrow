// "Deadline in 24 h" computed from the escrow entities returned by the subgraph. Pure module.

export const DAY_SECONDS = 86400;

/**
 * LOCKED escrows whose deadline falls within ]nowSec, nowSec + 86400].
 * @param {Array<{ id, status, deadline: number|string, dao, beneficiary, amount }>} escrows
 * @param {number} nowSec
 */
export function findDeadlinesWithin24h(escrows, nowSec) {
  if (!Array.isArray(escrows)) throw new TypeError('escrows: array expected');
  const now = Number(nowSec);
  if (!Number.isFinite(now)) throw new TypeError(`invalid nowSec: ${nowSec}`);
  return escrows.filter((escrow) => {
    if (!escrow || escrow.status !== 'LOCKED') return false;
    const deadline = Number(escrow.deadline);
    return Number.isFinite(deadline) && deadline > now && deadline <= now + DAY_SECONDS;
  });
}

/** Internal DeadlineSoon event for buildNotification. */
export function deadlineSoonEvent(escrow) {
  return { name: 'DeadlineSoon', args: { escrowId: String(escrow.id), deadline: escrow.deadline }, txHash: null };
}

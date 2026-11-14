// E5 in 'Your wallet' mode: 25 escrows locked by the visitor, then refunded by the Reactive CRON in 3 ticks (at most
// 10 per tick). The 25 locks go in ONE signature when the wallet supports atomic batches (EIP-5792 wallet_sendCalls),
// otherwise one confirmation each. 25 × 0.04 USDC = 1 test USDC in all, the same amount as the other scenarios.
// Pure module (node --test); hooks/useWalletRun.js does the requests.
import { SEPOLIA_CHAIN_HEX } from './wallet.js';

export const E5_COUNT = 25;
export const E5_AMOUNT = 40_000n; // 0.04 USDC (6 decimals)
/** Deadline of the 25 escrows: one batch is mined at once; 25 confirmations take a few minutes more. */
export const E5_BATCH_DEADLINE_S = 180;
export const E5_SEQUENTIAL_DEADLINE_S = 900;

/**
 * Whether the wallet can send the 25 locks as one atomic batch on Sepolia, from wallet_getCapabilities: EIP-5792
 * v2 (atomic.status 'supported' or 'ready') or the older atomicBatch.supported.
 */
export function supportsAtomicBatch(capabilities, chainHex = SEPOLIA_CHAIN_HEX) {
  if (!capabilities || typeof capabilities !== 'object') return false;
  const key = Object.keys(capabilities).find((k) => k.toLowerCase() === chainHex.toLowerCase()
    || (/^0x[0-9a-f]+$/i.test(k) && BigInt(k) === BigInt(chainHex)));
  const caps = key ? capabilities[key] : null;
  if (!caps) return false;
  const status = caps.atomic?.status;
  return status === 'supported' || status === 'ready' || caps.atomicBatch?.supported === true;
}

/** Parameters of wallet_sendCalls (EIP-5792 v2) for the given calls [{ to, data }]. */
export function sendCallsParams({ from, calls, chainHex = SEPOLIA_CHAIN_HEX }) {
  return [{ version: '2.0.0', chainId: chainHex, from, atomicRequired: true, calls: calls.map(({ to, data }) => ({ to, data, value: '0x0' })) }];
}

/**
 * Outcome of wallet_getCallsStatus: 'pending', 'ok' (with its receipts) or 'failed'. v2 uses numeric status codes
 * (100 pending, 200 confirmed, 4xx/5xx failed), v1 the strings PENDING / CONFIRMED.
 */
export function callsOutcome(status) {
  const s = status?.status;
  if (s === 100 || s === 'PENDING' || s === undefined || s === null) return { state: 'pending', receipts: [] };
  const receipts = Array.isArray(status.receipts) ? status.receipts : [];
  const failed = receipts.some((r) => r && r.status !== undefined && r.status !== '0x1' && r.status !== 'success');
  if ((s === 200 || s === 'CONFIRMED') && !failed) return { state: 'ok', receipts };
  return { state: 'failed', receipts };
}

/**
 * Escrow ids of every FundsLocked of these receipts (DAOEscrow at `escrowAddress`, DAO = `dao`), in log order, without
 * duplicates. FundsLocked is the only escrow event with four topics (escrowId, dao, beneficiary).
 */
export function escrowIdsFromReceipts(receipts, escrowAddress, dao) {
  const wanted = escrowAddress.toLowerCase();
  const ids = [];
  for (const receipt of receipts ?? []) {
    for (const log of receipt?.logs ?? []) {
      if (String(log.address).toLowerCase() !== wanted || !Array.isArray(log.topics) || log.topics.length !== 4) continue;
      if (dao && `0x${log.topics[2].slice(-40)}`.toLowerCase() !== dao.toLowerCase()) continue;
      const id = BigInt(log.topics[1]).toString();
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/** How many of the escrows are refunded (state code 3), from their on-chain states. */
export function refundedCount(states) {
  return (states ?? []).filter((c) => c === 3).length;
}

// E5 in 'Your wallet' mode: 25 escrows locked by the visitor, then refunded by the Reactive CRON in 3 ticks (at most
// 10 per tick). The 25 locks go in ONE signature when the wallet supports atomic batches (EIP-5792 wallet_sendCalls),
// otherwise one confirmation each. 25 × 0.04 USDC = 1 test USDC in all, the same amount as the other scenarios.
// Pure module (node --test); hooks/useWalletRun.js does the requests.
import { SEPOLIA_CHAIN_HEX } from './wallet.js';
import { t } from '../copy/en.js';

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

/**
 * Parameters of wallet_sendCalls (EIP-5792 v2) for the given calls [{ to, data, value? }]. The value of each call is
 * kept (v3: the callback fee of every lock, as a bigint); a call without value sends 0.
 */
export function sendCallsParams({ from, calls, chainHex = SEPOLIA_CHAIN_HEX }) {
  return [{ version: '2.0.0', chainId: chainHex, from, atomicRequired: true, calls: calls.map(({ to, data, value }) => ({ to, data, value: callValueHex(value) })) }];
}

/** Value of a batched call as a hex quantity: a non-negative bigint (or safe integer); absent → '0x0'. */
function callValueHex(value) {
  if (value === undefined || value === null) return '0x0';
  const v = typeof value === 'bigint' ? value : Number.isSafeInteger(value) ? BigInt(value) : null;
  if (v === null || v < 0n) throw new Error('call value must be a non-negative bigint');
  return `0x${v.toString(16)}`;
}

/**
 * Whether one receipt of a batch succeeded: '0x1' (RPC receipt), 'success' (EIP-5792), or the number 1. A receipt
 * without a status field is read as mined (older wallets); any other value is a failure.
 */
export function receiptSucceeded(receipt) {
  if (!receipt || typeof receipt !== 'object') return false;
  const s = receipt.status;
  if (s === undefined) return true;
  if (s === '0x1' || s === 'success' || s === 1 || s === 1n) return true;
  return typeof s === 'string' && /^0x0*1$/i.test(s);
}

/**
 * Outcome of wallet_getCallsStatus: 'pending', 'ok' (with its receipts) or 'failed'. v2 uses numeric status codes
 * (100 pending, 200 confirmed, 4xx/5xx failed), v1 the strings PENDING / CONFIRMED. A wallet returns either one
 * receipt per call or ONE receipt for the whole batch (an atomic batch mined in a single transaction, e.g. EIP-7702):
 * both are accepted. failedReceipt: a confirmed batch with a receipt that did not succeed.
 */
export function callsOutcome(status) {
  const s = status?.status;
  if (s === 100 || s === 'PENDING' || s === undefined || s === null) return { state: 'pending', receipts: [] };
  const receipts = Array.isArray(status.receipts) ? status.receipts : [];
  const failedReceipt = receipts.some((r) => !receiptSucceeded(r));
  if ((s === 200 || s === 'CONFIRMED') && !failedReceipt) return { state: 'ok', receipts };
  return { state: 'failed', receipts, failedReceipt };
}

/**
 * Receipts of a confirmed batch, checked: at least one, each one successful. One receipt for the whole batch and one
 * receipt per call are both valid; the expected events are then searched across the logs of all of them.
 * Zero receipts: error BATCH_NO_RECEIPTS; a receipt not in success: error BATCH_RECEIPT_FAILED (messages from
 * copy/en.js, keys given by the caller).
 */
export function checkBatchReceipts(receipts, { noReceiptKey = 'wallet.batch.noReceipt', failedKey = 'wallet.batch.receiptFailed' } = {}) {
  if (!Array.isArray(receipts) || receipts.length === 0) {
    throw Object.assign(new Error(t(noReceiptKey)), { code: 'BATCH_NO_RECEIPTS', receipts: Object.freeze([]) });
  }
  if (receipts.some((r) => !receiptSucceeded(r))) {
    throw Object.assign(new Error(t(failedKey)), { code: 'BATCH_RECEIPT_FAILED', receipts: Object.freeze([]) });
  }
  return Object.freeze([...receipts]);
}

/**
 * Escrow ids of a confirmed batch of `expected` locks (wallet scenarios): receipts checked (checkBatchReceipts), then
 * every FundsLocked of the visitor across all receipts. Fewer locks than expected: error NO_LOCK.
 */
export function batchLockIds(receipts, { escrowAddress, dao, expected }) {
  const checked = checkBatchReceipts(receipts);
  const ids = escrowIdsFromReceipts(checked, escrowAddress, dao);
  if (ids.length === 0 || (Number.isInteger(expected) && ids.length < expected)) {
    throw Object.assign(new Error(t('wallet.batch.noLock', { n: ids.length, total: expected ?? '?' })), { code: 'NO_LOCK', ids });
  }
  return ids;
}

/**
 * Follows a sent batch of `expected` locks until the wallet settles it (wallet_getCallsStatus over the injected
 * EIP-1193 `request`) and resolves to { ids, hashes }: the escrow ids of the visitor's FundsLocked across all receipts
 * (batchLockIds) and the distinct transaction hashes (one for a batch mined in a single transaction). A failed batch:
 * the receipt error when a receipt did not succeed, else wallet.batch.failed; not settled after maxPolls: the same.
 */
export async function waitBatchLocks({
  request, callsId, escrowAddress, dao, expected, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 3000, maxPolls = 100,
}) {
  for (let i = 0; i < maxPolls; i += 1) {
    const outcome = callsOutcome(await request({ method: 'wallet_getCallsStatus', params: [callsId] }));
    if (outcome.state === 'failed') {
      if (outcome.failedReceipt) checkBatchReceipts(outcome.receipts);
      throw Object.assign(new Error(t('wallet.batch.failed')), { code: 'BATCH_FAILED' });
    }
    if (outcome.state === 'ok') {
      const ids = batchLockIds(outcome.receipts, { escrowAddress, dao, expected });
      const hashes = [...new Set(outcome.receipts.map((rc) => rc.transactionHash).filter(Boolean))];
      return Object.freeze({ ids, hashes });
    }
    await sleep(pollMs);
  }
  throw Object.assign(new Error(t('wallet.batch.failed')), { code: 'BATCH_FAILED' });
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

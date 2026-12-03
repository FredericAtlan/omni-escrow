// 'Plan your own' with the visitor's wallet: orchestration of the lock of a plan and of 'Approve' per step, over an
// injected EIP-1193 `request` (the browser wallet in the app, a simulated wallet in node --test). Nothing here holds a
// key or reaches the network by itself; nothing is called before the visitor clicks (the hook calls these functions
// from click handlers only).
// Lock: one wallet_sendCalls (EIP-5792, logic/wallet-batch.js) when the wallet can batch atomically, otherwise one
// eth_sendTransaction per call, strictly one after the other (one in flight), retried on the nonce errors, with the same
// retry policy as the wallet scenarios. Approve: the proof path of the wallet scenarios (logic/wallet.js): same proof hash generator
// (walletProofHash), same EIP-712 typed data (proofTypedData); the approver signs, an eth_call replay decodes any
// revert, then submitProof is sent; the Reactive loop releases the funds.
import PROOF_VERIFIER_ABI from '../../../../packages/contracts/abi/ProofVerifier.json' with { type: 'json' };
import DAO_ESCROW_ABI from '../../../../packages/contracts/abi/DAOEscrow.json' with { type: 'json' };
import { callsOutcome, checkBatchReceipts, sendCallsParams, supportsAtomicBatch } from './wallet-batch.js';
import {
  encodeSubmitProof, encodeUint, proofTypedData, replayProofReason, SEPOLIA_CHAIN_HEX, STATUS, waitReceipt, walletProofHash,
} from './wallet.js';
import { buildLockCalls, escrowIdsFromReceipts, functionSignature, keccakHex, planToHash } from './plan-builder.js';
import { stepStatus, STEP_STATUS } from './plan.js';
import { planApproverFor } from './plan-approver.js';
import { approvalQueue, stepProofHash } from './signed-plan-ladder.js';
import { t } from '../copy/en.js';

/** Errors after which the same transaction may be sent again safely (one account, one transaction in flight). */
const RETRYABLE = /nonce too low|in-flight|replacement transaction underpriced|gapped-nonce/i;

/** True for a nonce error worth a retry of the same call. */
export function isRetryableNonceError(err) {
  const text = [err?.message, err?.data?.message, err?.cause?.message, typeof err === 'string' ? err : null].filter(Boolean).join(' ');
  return RETRYABLE.test(text);
}

const hexValue = (v) => `0x${BigInt(v ?? 0n).toString(16)}`;

/**
 * Network guard of 'Plan your own': reads eth_chainId first and stops with code WRONG_CHAIN unless the wallet is on
 * Ethereum Sepolia (SEPOLIA_CHAIN_HEX of logic/wallet.js, the constant of the wallet scenarios). Called before any
 * signature or transaction: a wallet on another network (mainnet included) never receives a send or a sign request.
 */
export async function assertSepolia(request, chainHex = SEPOLIA_CHAIN_HEX) {
  let onChain = null;
  try {
    onChain = await request({ method: 'eth_chainId' });
  } catch {
    onChain = null;
  }
  let same = false;
  try {
    same = onChain !== null && onChain !== undefined && BigInt(onChain) === BigInt(chainHex);
  } catch {
    same = false;
  }
  if (!same) throw Object.assign(new Error(t('plan.yours.error.wrongChain')), { code: 'WRONG_CHAIN', chainId: onChain ?? null });
}
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Whether the wallet can send the calls as one atomic batch (wallet_getCapabilities; false when it cannot say). */
export async function canBatch(request, account, chainHex = SEPOLIA_CHAIN_HEX) {
  try {
    return supportsAtomicBatch(await request({ method: 'wallet_getCapabilities', params: [account] }), chainHex);
  } catch {
    return false;
  }
}

/** Error of an interrupted lock, with the receipts already mined (in call order) so that nothing is lost. */
function partialError(cause, receipts, total) {
  const err = new Error(cause?.message ?? String(cause));
  err.cause = cause;
  err.receipts = Object.freeze([...receipts]);
  err.sent = receipts.length;
  err.total = total;
  return err;
}

/** Transaction hashes found in receipts (0x + 64 hex), without duplicates. */
const txHashesOf = (receipts) => [...new Set((receipts ?? []).map((r) => r?.transactionHash).filter((h) => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h)))];

/**
 * Polls wallet_getCallsStatus for a batch until it is confirmed (checked receipts), failed (error) or the polls run out.
 * Out of polls (M16): error BATCH_TIMEOUT that keeps the batch id and any transaction hash the wallet already gave
 * (err.batchId, err.txHashes), so the visitor can check the batch again (resumePlanLock) instead of losing the escrows
 * it may have created.
 */
async function pollBatch({ request, batchId, sleep = defaultSleep, pollMs = 3000, maxPolls = 100 }) {
  const keys = { noReceiptKey: 'builder.error.batchNoReceipts', failedKey: 'builder.error.batchReceiptFailed' };
  let seen = [];
  for (let i = 0; i < maxPolls; i += 1) {
    const status = await request({ method: 'wallet_getCallsStatus', params: [batchId] });
    const outcome = callsOutcome(status);
    if (outcome.state === 'failed') {
      if (outcome.failedReceipt) checkBatchReceipts(outcome.receipts, keys);
      throw Object.assign(new Error(t('builder.error.batchFailed')), { code: 'BATCH_FAILED', receipts: Object.freeze([]) });
    }
    if (outcome.state === 'ok') return checkBatchReceipts(outcome.receipts, keys);
    seen = txHashesOf([...(Array.isArray(status?.receipts) ? status.receipts : []), ...seen.map((transactionHash) => ({ transactionHash }))]);
    await sleep(pollMs);
  }
  throw Object.assign(new Error(t('builder.error.batchTimeout')), {
    code: 'BATCH_TIMEOUT', batchId, txHashes: Object.freeze(seen), receipts: Object.freeze([]),
  });
}

/**
 * Sends the calls of a plan lock (logic/plan-builder.js buildLockCalls) and resolves to { batched, receipts }.
 * onProgress({ sent, total, batched }) after each mined call (or once for the batch).
 * Batch: the outcome carries one receipt per call, or ONE receipt for the whole batch (an atomic batch mined in a
 * single transaction, e.g. MetaMask with EIP-7702); both are accepted when every receipt succeeded. A confirmed batch
 * without any receipt is an explicit error (code BATCH_NO_RECEIPTS), a receipt not in success too (code
 * BATCH_RECEIPT_FAILED), never an empty plan. Sequential: each call is retried at most `retries` times on a nonce error
 * (so at most calls × (retries + 1) sends); any other error stops the sequence and carries the receipts already mined
 * (err.receipts, err.sent, err.total).
 * Option expectLocks { escrowAddress, steps }: the receipts must show one FundsLocked per step, searched across the
 * logs of all receipts (code NO_LOCK otherwise).
 */
export async function sendPlanCalls({
  request, account, calls, chainHex = SEPOLIA_CHAIN_HEX, sleep = defaultSleep, pollMs = 3000, maxPolls = 100,
  retries = 5, onProgress = () => {}, expectLocks = null, receiptTimeoutMs = 300_000,
}) {
  if (!Array.isArray(calls) || calls.length === 0) throw new Error('no call to send');
  const checkLocks = (receipts) => {
    if (!expectLocks) return;
    const ids = escrowIdsFromReceipts(receipts, { escrowAddress: expectLocks.escrowAddress ?? null });
    if (ids.length < expectLocks.steps) {
      // The receipts mined so far go with the error: the escrows they did lock stay reachable (partial tracking page).
      throw Object.assign(new Error(t('builder.error.noLock')), { code: 'NO_LOCK', receipts: Object.freeze([...receipts]) });
    }
  };
  const batched = await canBatch(request, account, chainHex);
  if (batched) {
    const sent = await request({ method: 'wallet_sendCalls', params: sendCallsParams({ from: account, calls, chainHex }) });
    const id = typeof sent === 'string' ? sent : sent?.id;
    const receipts = await pollBatch({ request, batchId: id, sleep, pollMs, maxPolls });
    checkLocks(receipts);
    onProgress({ sent: calls.length, total: calls.length, batched: true });
    return Object.freeze({ batched: true, receipts });
  }
  const receipts = [];
  // Every hash the wallet gave, in call order (M16): a lock mined after the wait is still found by its hash.
  const sentHashes = [];
  for (const call of calls) {
    let hash = null;
    try {
      for (let attempt = 0; hash === null; attempt += 1) {
        try {
          hash = await request({ method: 'eth_sendTransaction', params: [{ from: account, to: call.to, data: call.data, value: hexValue(call.value) }] });
        } catch (err) {
          if (!isRetryableNonceError(err) || attempt >= retries) throw err;
          await sleep(pollMs);
        }
      }
      sentHashes.push(hash);
      // The next call leaves only once this one is mined: never two in flight.
      const receipt = await waitReceipt({ request }, hash, { intervalMs: pollMs, sleep, timeoutMs: receiptTimeoutMs });
      if (receipt?.status !== undefined && receipt.status !== '0x1') throw new Error('a call of the plan reverted');
      receipts.push(receipt);
    } catch (err) {
      const partial = partialError(err, receipts, calls.length);
      partial.txHashes = Object.freeze([...sentHashes]);
      // Not mined within the wait (M16): it may be mined later; SEQUENCE_TIMEOUT keeps the hashes to check again.
      if (err?.code === 'TX_TIMEOUT') Object.assign(partial, { code: 'SEQUENCE_TIMEOUT', message: t('builder.error.sequenceTimeout') });
      throw partial;
    }
    onProgress({ sent: receipts.length, total: calls.length, batched: false });
  }
  checkLocks(receipts);
  return Object.freeze({ batched: false, receipts: Object.freeze(receipts) });
}

/**
 * The click on 'Lock the plan', without React: builds the calls (approve of the total, one lock per step), sends them
 * (sendPlanCalls), reads the escrow ids of the FundsLocked logs and returns the tracking hash of the plan.
 * On an interrupted sequence, the error carries partialHash: the tracking page of the steps already locked (null when
 * none was), so the visitor always finds the escrows created.
 */
export async function lockPlanFlow({
  request, account, plan, escrowAddress, tokenAddress, decimals, nowSec, onProgress, sleep, pollMs, receiptTimeoutMs, lockValue = 0n,
}) {
  await assertSepolia(request);
  // payer: the wallet that locks; Who approves equal to it is refused before anything is sent (SignerIsPayer).
  const list = buildLockCalls(plan, { escrowAddress, tokenAddress, decimals, nowSec, lockValue, payer: account });
  let receipts;
  let batched;
  try {
    ({ receipts, batched } = await sendPlanCalls({
      request, account, calls: list, onProgress, expectLocks: { escrowAddress, steps: plan.steps.length }, ...(sleep ? { sleep } : {}), ...(pollMs !== undefined ? { pollMs } : {}),
      ...(receiptTimeoutMs !== undefined ? { receiptTimeoutMs } : {}),
    }));
  } catch (err) {
    const ids = escrowIdsFromReceipts(err?.receipts ?? [], { escrowAddress });
    err.partialIds = ids;
    err.partialHash = ids.length ? planToHash({ ...plan, steps: plan.steps.slice(0, ids.length) }, ids) : null;
    throw err;
  }
  const ids = escrowIdsFromReceipts(receipts, { escrowAddress });
  if (ids.length !== plan.steps.length) throw new Error(t('builder.error.noLock'));
  return Object.freeze({ batched, ids: Object.freeze(ids), hash: planToHash(plan, ids) });
}

/**
 * Click on 'Check the batch again' after a BATCH_TIMEOUT (M16): polls the same batch id (nothing is sent again) and,
 * once it is confirmed, resolves to the tracking hash of the plan, like lockPlanFlow. Fewer FundsLocked than steps:
 * the escrows found are still returned in err.partialHash; still pending: BATCH_TIMEOUT again, with the batch id.
 */
export async function resumePlanLock({ request, batchId, plan, escrowAddress, sleep, pollMs, maxPolls }) {
  if (batchId === undefined || batchId === null || batchId === '') throw new Error('no batch to check');
  await assertSepolia(request);
  const receipts = await pollBatch({ request, batchId, ...(sleep ? { sleep } : {}), ...(pollMs !== undefined ? { pollMs } : {}), ...(maxPolls !== undefined ? { maxPolls } : {}) });
  const ids = escrowIdsFromReceipts(receipts, { escrowAddress });
  if (ids.length !== plan.steps.length) {
    throw Object.assign(new Error(t('builder.error.noLock')), {
      code: 'NO_LOCK', receipts, txHashes: Object.freeze(txHashesOf(receipts)), partialIds: ids,
      partialHash: ids.length ? planToHash({ ...plan, steps: plan.steps.slice(0, ids.length) }, ids) : null,
    });
  }
  return Object.freeze({ batched: true, ids: Object.freeze(ids), hash: planToHash(plan, ids) });
}

/**
 * Click on 'Check again' after a SEQUENCE_TIMEOUT (M16, lock one call at a time): reads the receipt of every hash the
 * wallet gave (nothing is sent again). A hash still not mined: SEQUENCE_TIMEOUT again, with the hashes. All mined:
 * the tracking hash of the plan when every step is locked, otherwise NO_LOCK with err.partialHash (the steps the mined
 * locks created), so a lock mined late is never an orphan.
 */
export async function resumeSequentialLock({ request, txHashes, plan, escrowAddress }) {
  const hashes = Array.isArray(txHashes) ? txHashes.filter((h) => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h)) : [];
  if (hashes.length === 0) throw new Error('no transaction to check');
  await assertSepolia(request);
  const receipts = [];
  for (const hash of hashes) {
    const receipt = await request({ method: 'eth_getTransactionReceipt', params: [hash] });
    if (!receipt) {
      throw Object.assign(new Error(t('builder.error.sequenceTimeout')), { code: 'SEQUENCE_TIMEOUT', txHashes: Object.freeze([...hashes]), receipts: Object.freeze([...receipts]) });
    }
    if (receipt.status === '0x1') receipts.push(receipt);
  }
  const ids = escrowIdsFromReceipts(receipts, { escrowAddress });
  if (ids.length !== plan.steps.length) {
    throw Object.assign(new Error(t('builder.error.noLock')), {
      code: 'NO_LOCK', receipts: Object.freeze(receipts), txHashes: Object.freeze([...hashes]), partialIds: ids,
      partialHash: ids.length ? planToHash({ ...plan, steps: plan.steps.slice(0, ids.length) }, ids) : null,
    });
  }
  return Object.freeze({ batched: false, ids: Object.freeze(ids), hash: planToHash(plan, ids) });
}

/** Calldata of ProofVerifier.signerOf(escrowId): selector computed from the frozen ABI. */
export function signerOfCall(escrowId) {
  const sig = functionSignature(PROOF_VERIFIER_ABI, 'signerOf');
  if (!sig) throw new Error('signerOf is not in the frozen ProofVerifier ABI');
  return `${keccakHex(sig).slice(0, 10)}${encodeUint(escrowId)}`;
}

/** Address of an eth_call result (last 20 bytes of the first word), lower case, or null. */
function decodeAddress(result) {
  if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}/.test(result)) return null;
  return `0x${result.slice(26, 66)}`.toLowerCase();
}

/**
 * 'Approve' of one step. 1) reads ProofVerifier.signerOf(escrowId): a wallet that is not the approver designated at
 * the lock is stopped before any signature (code NOT_APPROVER); 2) the approver signs the EIP-712 proof of the wallet
 * scenarios (proofTypedData) over proofHash, or over walletProofHash when none is given (a signed plan gives
 * stepProofHash(planHash, escrowId): the plan fingerprint is anchored on chain at each approval); 3) an eth_call replay
 * of submitProof: a revert stops everything with the contract's reason (code REVERTED), nothing is sent;
 * 4) submitProof. Resolves to the receipt.
 */
export async function approveStep({
  request, account, verifier, escrowId, proofHash: givenProofHash = null, sleep = defaultSleep, pollMs = 3000, approverKeyFor = planApproverFor,
}) {
  await assertSepolia(request);
  const signer = decodeAddress(await request({ method: 'eth_call', params: [{ to: verifier, data: signerOfCall(escrowId) }, 'latest'] }));
  const me = String(account ?? '').toLowerCase();
  // The homeowner approves from this tab: the approval key created at the lock signs, the connected wallet sends.
  const key = signer && signer !== me ? approverKeyFor(signer) : null;
  if (!signer || (signer !== me && !key)) {
    throw Object.assign(new Error(t('plan.yours.error.notApprover')), { code: 'NOT_APPROVER' });
  }
  const proofHash = givenProofHash ?? await walletProofHash(account, escrowId);
  const signature = key
    ? key.signProof({ verifier, escrowId, proofHash })
    : await request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(proofTypedData(verifier, escrowId, proofHash))] });
  const data = encodeSubmitProof(escrowId, proofHash, signature);
  const reason = await replayProofReason(request, { from: account, to: verifier, data });
  if (reason) throw Object.assign(new Error(reason), { code: 'REVERTED', reason });
  const hash = await request({ method: 'eth_sendTransaction', params: [{ from: account, to: verifier, data }] });
  return waitReceipt({ request }, hash, { intervalMs: pollMs, sleep });
}

/** Calldata of DAOEscrow.getEscrowTerms(escrowId) (signer, deadline): selector computed from the frozen ABI. */
export function escrowTermsCall(escrowId) {
  const sig = functionSignature(DAO_ESCROW_ABI, 'getEscrowTerms');
  if (!sig) throw new Error('getEscrowTerms is not in the frozen DAOEscrow ABI');
  return `${keccakHex(sig).slice(0, 10)}${encodeUint(escrowId)}`;
}

/** Deadline (Unix seconds) of an escrow, read on chain (second word of getEscrowTerms), or null. */
export async function readEscrowDeadline(request, escrow, escrowId) {
  const out = await request({ method: 'eth_call', params: [{ to: escrow, data: escrowTermsCall(escrowId) }, 'latest'] });
  if (typeof out !== 'string' || !/^0x[0-9a-fA-F]{128}/.test(out)) return null;
  return Number(BigInt(`0x${out.slice(66, 130)}`));
}

/** Time of the latest block (Unix seconds): the clock of the chain, not the browser's. */
export async function latestBlockTime(request) {
  const block = await request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  if (!block || block.timestamp === undefined || block.timestamp === null) throw new Error('no block time');
  return Number(BigInt(block.timestamp));
}

/** A refusal of submitProof because the escrow's deadline passed (the tranche goes back to the homeowner). */
export function isProofAfterDeadline(err) {
  return err?.code === 'REVERTED' && err?.reason === 'ProofAfterDeadline';
}

/**
 * 'Approve' of one step of a signed plan: every escrow of the step still LOCKED, in the order of approvalQueue
 * (tranches first, the earliest deadline first, the principal last), each with the proof stepProofHash(planHash, id).
 * entries: [{ escrowId (contract id), kind: 'main' | 'tranche', status, deadline? }]; a missing deadline is read on
 * chain (getEscrowTerms). The reference time is the latest block's. A tranche too close to its deadline is not tried
 * (skipped). A refusal ProofAfterDeadline (the tranche expired meanwhile) is noted in late and the next escrows are
 * still sent, so the principal is never left unapproved because of a tranche; any other refusal stops the sequence
 * and is thrown with err.done, err.late and err.skipped. Resolves to { done: [{ escrowId, receipt }], late, skipped }.
 */
export async function approveLadderStep({
  request, account, verifier, escrow, planHash, entries, marginSec = 30, nowSec = null, approve = approveStep, sleep, pollMs,
}) {
  const now = Number.isFinite(nowSec) ? nowSec : await latestBlockTime(request);
  const withDeadlines = [];
  for (const e of entries ?? []) {
    const deadline = Number.isFinite(e.deadline) ? e.deadline : await readEscrowDeadline(request, escrow, e.escrowId);
    withDeadlines.push({ ...e, deadline: Number.isFinite(deadline) ? deadline : 0 });
  }
  const queue = approvalQueue(withDeadlines, now, marginSec);
  const done = [];
  const late = [];
  for (const entry of queue.send) {
    try {
      const receipt = await approve({
        request, account, verifier, escrowId: entry.escrowId, proofHash: stepProofHash(planHash, entry.escrowId),
        ...(sleep ? { sleep } : {}), ...(pollMs !== undefined ? { pollMs } : {}),
      });
      done.push(Object.freeze({ escrowId: entry.escrowId, receipt }));
    } catch (err) {
      if (isProofAfterDeadline(err)) {
        late.push(entry);
        continue;
      }
      err.done = Object.freeze([...done]);
      err.late = Object.freeze([...late]);
      err.skipped = queue.skipped;
      throw err;
    }
  }
  return Object.freeze({ done: Object.freeze(done), late: Object.freeze(late), skipped: queue.skipped });
}

// APPROVED ranks above DEADLINE_PASSED: an approval recorded on the chain settles the step even when the subgraph, a few
// blocks late, still shows the deadline passed (the escrow is VERIFIED, the release is on its way, never a refund).
const STATUS_RANK = Object.freeze({
  [STEP_STATUS.LOCKED]: 1, [STEP_STATUS.DEADLINE_PASSED]: 2, [STEP_STATUS.APPROVED]: 3, [STEP_STATUS.PAID]: 4, [STEP_STATUS.REFUNDED]: 4,
});

/**
 * Status of a step from two readers: the subgraph (events, deadline) and the chain (escrowState, read through the
 * wallet, often a few blocks ahead of the index). The furthest one in the life cycle wins (APPROVED beats
 * DEADLINE_PASSED); a tie keeps the subgraph's.
 */
export function mergeStepStatus(fromSubgraph, fromChain) {
  const a = STATUS_RANK[fromSubgraph] ?? 0;
  const b = STATUS_RANK[fromChain] ?? 0;
  return b > a ? fromChain : (fromSubgraph ?? fromChain ?? null);
}

/**
 * Rows of a visitor plan from the on-chain states (escrowState codes, logic/wallet.js STATUS) and deadlines:
 * [{ label, escrowId, status, canApprove }]. canApprove only for a LOCKED step before its deadline, with a wallet.
 */
export function yourPlanRows(plan, chain, { nowSec, connected }) {
  return (plan?.steps ?? []).map((s) => {
    const c = chain?.[String(s.escrowId)] ?? null;
    const status = c && Number.isInteger(c.state) ? stepStatus({ state: c.state, deadline: c.deadline ?? null }, nowSec) : null;
    return Object.freeze({
      label: s.label, escrowId: s.escrowId, status, canApprove: Boolean(connected) && status === STEP_STATUS.LOCKED && c?.state === STATUS.LOCKED,
    });
  });
}

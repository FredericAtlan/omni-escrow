// Engine of 'Plan your own' (mode 'Your wallet'), next to hooks/useWalletRun.js: the lock of a visitor plan
// and 'Approve' per step, with the app's wallet connection (hooks/wallet-connection.jsx). Every request to the wallet
// starts from a click handler (lockPlan, approve); mounting the form or typing in it sends nothing. The calls are
// built by logic/plan-builder.js and sent by logic/plan-wallet.js (one EIP-5792 batch, or one call after the other).
// Addresses come from the deployment record (hooks/stack-contracts.js), symbol and decimals from config/token.json.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '../copy/en.js';
import { decodeUint, calls } from '../logic/wallet.js';
import { approveLadderStep, approveStep, lockPlanFlow, resumePlanLock, resumeSequentialLock } from '../logic/plan-wallet.js';
import { readToken } from '../logic/token-amount.js';
import { useWalletConnection } from './wallet-connection.jsx';
import { contractsFor } from './stack-contracts.js';
import { useLockFee } from './useLockFee.js';
import { approverTyped } from '../logic/plan-builder.js';
import { createPlanApprover } from '../logic/plan-approver.js';

const STATE_POLL_MS = 5000;
const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * @param {{ escrowIds?: Array<number|string> }} options escrows of a visitor plan to follow on chain (tracking page)
 */
export function usePlanWallet({ escrowIds = [] } = {}) {
  const conn = useWalletConnection();
  const { provider, account, chainOk, readCall, refresh } = conn;
  const { escrow: ESCROW, verifier: VERIFIER, usdc: USDC, deployment } = useMemo(() => contractsFor(null), []);
  // v3: every lock of the plan sends the callback fee; shown under the total before the click (logic/lock-fee.js).
  const { fee: lockFee, readFee } = useLockFee({ deployment, escrow: ESCROW, readCall, provider });
  const token = useMemo(() => readToken(), []);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);
  const [partialHash, setPartialHash] = useState(null);
  // M16: a lock still pending when the wait ran out, kept to check it again: a batch { batchId, txHashes, plan }, or a
  // sequence one call at a time { batchId: null, txHashes, plan } (every hash the wallet gave).
  const [pendingBatch, setPendingBatch] = useState(null);
  const [chain, setChain] = useState({});
  const [tick, setTick] = useState(0);
  // Approvals confirmed from this tab (escrow id → transaction hash): the step shows 'Approved' at once, before the
  // index catches up, and its button cannot be clicked again.
  const [approved, setApproved] = useState({});
  // Time of the last chain read of the tracking page (ms): the page counts down to the next one.
  const [chainReadAt, setChainReadAt] = useState(null);

  const request = useCallback((args) => provider.request(args), [provider]);

  /**
   * Click on 'Lock the plan': approve(total) then one lock per step (logic/plan-wallet.js lockPlanFlow); resolves to
   * the tracking hash of the plan. Interrupted midway: the error is shown with the link to the steps already locked.
   */
  const lockPlan = useCallback(async (plan) => {
    setError(null);
    setPartialHash(null);
    setPendingBatch(null);
    setBusy('lock');
    try {
      if (!provider || !account) throw new Error(t('builder.error.connect'));
      const value = await readFee();
      // The homeowner approves (no third party): the approval key of this tab is created now, its address designated.
      const sent = approverTyped(plan) ? plan : { ...plan, approver: await createPlanApprover() };
      const { hash } = await lockPlanFlow({
        request, account, plan: sent, escrowAddress: ESCROW, tokenAddress: USDC, decimals: token?.decimals, nowSec: nowSeconds(), onProgress: setProgress,
        lockValue: value,
      });
      refresh?.().catch(() => {});
      return hash;
    } catch (e) {
      const message = e?.message ?? String(e);
      setError(Number.isInteger(e?.sent) && e.sent > 0 ? t('builder.error.partial', { n: e.sent, total: e.total, message }) : message);
      setPartialHash(e?.partialHash ?? null);
      setPendingBatch(e?.code === 'BATCH_TIMEOUT' ? { batchId: e.batchId, txHashes: e.txHashes ?? [], plan }
        : e?.code === 'SEQUENCE_TIMEOUT' ? { batchId: null, txHashes: e.txHashes ?? [], plan } : null);
      return null;
    } finally {
      setBusy(null);
    }
  }, [account, ESCROW, provider, readFee, refresh, request, token, USDC]);

  /**
   * Click on 'Check the batch again' / 'Check again' (M16): the lock that timed out is checked again (the batch by its id,
   * a sequence by the hashes the wallet gave), nothing is sent again;
   * resolves to the tracking hash of the plan once it is confirmed, null otherwise (the batch id stays on screen).
   */
  const resumeLock = useCallback(async () => {
    if (!pendingBatch) return null;
    setError(null);
    setBusy('lock');
    try {
      if (!provider) throw new Error(t('builder.error.connect'));
      const { hash } = pendingBatch.batchId === null
        ? await resumeSequentialLock({ request, txHashes: pendingBatch.txHashes, plan: pendingBatch.plan, escrowAddress: ESCROW })
        : await resumePlanLock({ request, batchId: pendingBatch.batchId, plan: pendingBatch.plan, escrowAddress: ESCROW });
      setPendingBatch(null);
      refresh?.().catch(() => {});
      return hash;
    } catch (e) {
      setError(e?.message ?? String(e));
      setPartialHash(e?.partialHash ?? null);
      if (e?.code !== 'BATCH_TIMEOUT' && e?.code !== 'SEQUENCE_TIMEOUT') setPendingBatch(null);
      else setPendingBatch((p) => (p ? { ...p, txHashes: e.txHashes?.length ? e.txHashes : p.txHashes } : p));
      return null;
    } finally {
      setBusy(null);
    }
  }, [ESCROW, pendingBatch, provider, refresh, request]);

  /**
   * Click on 'Approve' of one step: the proof path of the wallet scenarios (signature, then submitProof). proofHash:
   * the proof to anchor (a signed plan's stepProofHash); without it, the proof of the wallet scenarios.
   */
  const approve = useCallback(async (escrowId, proofHash = null) => {
    setError(null);
    if (approved[String(escrowId)]) return;
    setBusy(`approve-${escrowId}`);
    try {
      if (!provider || !account) throw new Error(t('builder.error.connect'));
      const receipt = await approveStep({ request, account, verifier: VERIFIER, escrowId, proofHash });
      setApproved((prev) => ({ ...prev, [String(escrowId)]: receipt?.transactionHash ?? true }));
      setTick((n) => n + 1);
    } catch (e) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }, [account, approved, provider, request, VERIFIER]);

  // Outcome of the last 'Approve' of a signed-plan step: { late, skipped } (escrow ids), shown under the cards.
  const [ladderNote, setLadderNote] = useState(null);

  /**
   * Click on 'Approve' of one step of a signed plan: every escrow of the step still locked, tranches first, principal
   * last (logic/plan-wallet.js approveLadderStep), each anchored with stepProofHash(planHash, escrowId). busyId: the
   * escrow whose button was clicked (its card shows the wait).
   */
  const approveLadder = useCallback(async (entries, planHash, busyId) => {
    setError(null);
    setLadderNote(null);
    const open = (entries ?? []).filter((e) => !approved[String(e.escrowId)]);
    if (open.length === 0) return;
    setBusy(`approve-${busyId ?? open[0].escrowId}`);
    const mark = (done) => setApproved((prev) => ({
      ...prev, ...Object.fromEntries(done.map((d) => [String(d.escrowId), d.receipt?.transactionHash ?? true])),
    }));
    try {
      if (!provider || !account) throw new Error(t('builder.error.connect'));
      const out = await approveLadderStep({ request, account, verifier: VERIFIER, escrow: ESCROW, planHash, entries: open });
      mark(out.done);
      setLadderNote({ late: out.late.map((e) => String(e.escrowId)), skipped: out.skipped.map((e) => String(e.escrowId)) });
      setTick((n) => n + 1);
    } catch (e) {
      if (Array.isArray(e?.done)) mark(e.done);
      setLadderNote(e?.late || e?.skipped
        ? { late: (e.late ?? []).map((x) => String(x.escrowId)), skipped: (e.skipped ?? []).map((x) => String(x.escrowId)) }
        : null);
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }, [account, approved, ESCROW, provider, request, VERIFIER]);

  // Tracking page: on-chain state of each escrow (escrowState), read every few seconds through the wallet.
  const key = escrowIds.map(String).join(',');
  useEffect(() => {
    const ids = key === '' ? [] : key.split(',');
    if (!provider || ids.length === 0) return undefined;
    let stop = false;
    const poll = async () => {
      try {
        const states = await Promise.all(ids.map(async (id) => [id, Number(decodeUint(await readCall(ESCROW, calls.escrowState(id))))]));
        if (!stop) {
          setChain((prev) => Object.fromEntries(states.map(([id, state]) => [id, { ...(prev[id] ?? {}), state }])));
          setChainReadAt(Date.now());
        }
      } catch { /* next poll */ }
    };
    poll();
    const id = setInterval(poll, STATE_POLL_MS);
    return () => { stop = true; clearInterval(id); };
  }, [ESCROW, key, provider, readCall, tick]);

  /** Click on 'Switch to Sepolia' (wallet_switchEthereumChain through the wallet connection): only on that click. */
  const switchToSepolia = useCallback(() => conn.switchChain?.(), [conn]);

  return { conn, account, chainOk, switchToSepolia, token, busy, error, progress, partialHash, pendingBatch, chain, approved, chainReadAt, chainPollMs: STATE_POLL_MS, lockPlan, resumeLock, approve, approveLadder, ladderNote, lockFee };
}

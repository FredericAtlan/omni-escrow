// Engine of the 'Your wallet' mode (scenario screen): runs the wallet script of ONE scenario (logic/wallet-scripts.js)
// with the app's wallet connection (hooks/wallet-connection.jsx). The app only prepares the calls; the wallet signs
// and sends each one. The visitor's account is the DAO and the beneficiary of the escrow. Who approves is a stand-in
// key made in the tab for the run (logic/approver-key.js): the deployed contracts refuse a signer equal to the wallet
// that locks (SignerIsPayer), so lock(account, amount, approver.address, deadline); the key signs the valid proofs.
// The escrow is followed on chain (escrowState every few seconds); the screen follows it on the graph and in the
// steps panel through the subgraph (walletRunPlan + the Live source).
// Manual fallbacks (refund, recordVerification + claimFallback) appear only once the Reactive loop is late
// (fallbackActions + isStalled). A browser notification is shown when the escrow closes on chain.
// Forged attempt (S3, E6): a throwaway key (logic/throwaway-key.js) signs the proof in memory and is wiped at once;
// this hook only ever sees the signature. The visitor sends submitProof with it from their wallet, with an explicit gas
// limit (the wallet cannot estimate a call that reverts); the receipt must have status 0x0, and the reason comes from
// an eth_call replay of the same call. The rejected step of the scenario is checked from that receipt (attempts).
// Deadline extension (S4, E3): extendDeadline by the visitor (the DAO). S4: the engine then waits until one CRON period
// after the OLD deadline (hold) and its checkpoint observes the wait steps of the scenario at that time (attempts with
// checkpoint: true); the escrow must still be LOCKED there. E3: a 'deadline soon' alert before the extension.
// S5 (manual refund): once the deadline has passed, the visitor (the DAO) calls refund. The Reactive CRON refunds after
// the same deadline: the engine reads the state and replays refund with eth_call just before sending; if the CRON was
// faster nothing is sent, and if it wins between the replay and the block the receipt is 0x0 (AlreadyRefunded). The
// winner settles the caller of S5.refund (walletCallers): the visitor's transaction, or the CRON (Diverged).
// E2 (two escrows in one run): chapter 1 = lock with a 2-minute deadline, proof before it, Reactive release; then
// chapter 2 (E2b) = a second escrow (run.second), its deadline passes, the CRON refunds it, and the visitor's late
// proof (signed by the visitor, the designated signer) is sent with an explicit gas limit and must revert with
// ProofAfterDeadline (receipt 0x0, as the forged attempt). The followed escrow is the second one once it exists; the
// screen reads both (walletRunPlan(escrowIds)), as Real run reads escrows 7 and 8.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../copy/en.js';
import { closingNotification } from '../logic/browser-notify.js';
import { announce } from '../logic/notification-center.js';
import { isClosed, STATE } from '../logic/escrow-states.js';
import {
  calls, decodeUint, HOLD_AFTER_OLD_S, SEPOLIA_CHAIN_HEX, encodeSubmitProof, escrowIdFromReceipt, extendedDeadline, fallbackActions, forgedOutcome, formatUnits,
  fundsAfterScenario, holdCheckAt, isStalled, refundPreflight, refundWinner, replayProofReason, REVERT_GAS, TRY_AMOUNT,
  waitReceipt, walletAttempts, walletCallers, walletCheckpoints, walletProofHash,
} from '../logic/wallet.js';
import { nextWalletAction, walletChecklist, WALLET_ACTIONS } from '../logic/wallet-scripts.js';
import { indexedEscrowId } from '../logic/stacks.js';
import {
  E5_AMOUNT, E5_BATCH_DEADLINE_S, E5_SEQUENTIAL_DEADLINE_S, escrowIdsFromReceipts, refundedCount, sendCallsParams,
  supportsAtomicBatch, waitBatchLocks,
} from '../logic/wallet-batch.js';
import {
  faucetValue, lasnaCalls, lasnaChainParams, readDryStatus, rpc, toHex, topUpAmount,
} from '../logic/wallet-dry.js';
import { useWalletConnection } from './wallet-connection.jsx';
// Public constants of Reactive Lasna (E4: dry check, faucet, top-up).
import LASNA from '../../../../config/reactive-lasna.json';
// Public addresses of each stack: read from the deployment records, never written in the code.
import { contractsFor, DEPLOYMENTS } from './stack-contracts.js';
// v3 (phase 2): lock pays the callback fee; a refused push is credited, withdrawn with withdrawCredit.
import { V3_CALLS } from '../logic/abi.js';
import { useLockFee } from './useLockFee.js';

const STATE_POLL_MS = 5000;
const EMPTY = Object.freeze({
  escrowId: null, signature: null, proofHash: null, submitted: false, txs: Object.freeze([]),
  dao: null, beneficiary: null, deadline: null, submittedAt: null, forged: null,
  // S4, E3: extendDeadline mined; firstDeadline keeps the deadline of the lock (deadline becomes the new one).
  extended: false, firstDeadline: null,
  // S5: the visitor's refund ({ status: 'ok'|'reverted'|'skipped', txHash, reason }), null before the click.
  refund: null,
  // Who approves of the run: public address of the stand-in key (logic/approver-key.js), set at the first lock.
  approver: null,
  // E2: the second escrow of the run (E2b: { escrowId, deadline }) and the late proof's outcome (as forged).
  second: null, late: null,
  // E1 (Reactive outage): recordVerification and claimFallback sent by the visitor.
  recorded: false, claimed: false,
  // E5: the escrows locked so far (in lock order) and how they were sent (true: one atomic batch, false: one by one).
  many: Object.freeze([]), batched: null,
  // E4: the faucet request (Sepolia) and the top-up (depositTo on Lasna) sent by the visitor (tx hashes).
  faucetTx: null, toppedUp: null,
  // E4 (contracts v2): the re-announcement of the escrow after the top-up (resyncTerms, tx hash).
  resynced: null,
});
// lREACT kept for the gas of the top-up on Lasna, on top of the amount deposited.
const LASNA_GAS_WEI = 10_000_000_000_000_000n;
const EMPTY_CHAIN = Object.freeze({ verified: null, claimableAt: null });
const nowSeconds = () => Math.floor(Date.now() / 1000);

// Proof hashes of the wallet paths: one generator (logic/wallet.js walletProofHash), shared with 'Plan your own'.

/**
 * @param {{ script: object|null, active: boolean }} options script of the scenario (null: no wallet mode);
 *   active: the screen shows 'Your wallet' (the escrow is polled only then; the run is kept when the mode changes).
 */
export function useWalletRun({ script, active }) {
  const conn = useWalletConnection();
  const { provider, account, chainOk, balances, readCall, refresh, setSpender } = conn;
  // Contracts of the scenario's stack: the main one, or the dedicated stack of E1 (outage) or E4 (out of gas).
  // deployment: 'v2' | 'v3' (live registry, E1/E4 stay v2); indexStack: subgraph stack name of the escrow id offset.
  const { escrow: ESCROW, verifier: VERIFIER, usdc: USDC, reactive: REACTIVE, deployment, indexStack } = useMemo(() => contractsFor(script?.scenarioId), [script?.scenarioId]);
  useEffect(() => {
    setSpender(ESCROW);
    return () => setSpender(DEPLOYMENTS.main.daoEscrow);
  }, [ESCROW, setSpender]);
  const [run, setRun] = useState(EMPTY);
  const [onchain, setOnchain] = useState(null);
  const [chainFacts, setChainFacts] = useState(EMPTY_CHAIN);
  const [nowS, setNowS] = useState(nowSeconds);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  // Who approves of the run (SignerIsPayer): the stand-in key, kept in memory for this run only, wiped when the run
  // restarts, when the account changes and when the screen closes. Loaded on first use (secp256k1 + keccak-256).
  const approverRef = useRef(null);
  const wipeApprover = useCallback(() => {
    approverRef.current?.wipe();
    approverRef.current = null;
  }, []);
  const approverFor = useCallback(async () => {
    if (!approverRef.current) {
      const { createApproverKey } = await import('../logic/approver-key.js');
      approverRef.current = createApproverKey();
    }
    return approverRef.current;
  }, []);
  useEffect(() => () => wipeApprover(), [wipeApprover]);

  // Another account: the escrow of the previous one is not this visitor's run any more.
  const runAccount = useRef(account);
  useEffect(() => {
    if (runAccount.current === account) return;
    runAccount.current = account;
    if (run.escrowId === null || !account || run.dao?.toLowerCase() !== account.toLowerCase()) {
      wipeApprover();
      setRun(EMPTY); setOnchain(null); setChainFacts(EMPTY_CHAIN);
    }
  }, [account, run.escrowId, run.dao, wipeApprover]);

  /** Reads the escrow on chain: state, proof verified (ProofVerifier), and claimableAt once VERIFIED. */
  const readEscrow = useCallback(async (escrowId) => {
    const [state, verified] = await Promise.all([
      readCall(ESCROW, calls.escrowState(escrowId)),
      readCall(VERIFIER, calls.isVerified(escrowId)),
    ]);
    const code = Number(decodeUint(state));
    const at = code === STATE.VERIFIED ? decodeUint(await readCall(ESCROW, calls.claimableAt(escrowId))) : null;
    return { code, verified: decodeUint(verified) !== 0n, claimableAt: at === null ? null : Number(at) };
  }, [ESCROW, readCall, VERIFIER]);

  const apply = useCallback((read) => {
    setOnchain(read.code);
    setChainFacts({ verified: read.verified, claimableAt: read.claimableAt });
    setNowS(nowSeconds());
  }, []);

  // The escrow followed on chain: the second one of E2 once it is locked, the last one of E5's 25, else the run's escrow.
  const followedId = run.second?.escrowId ?? run.many.at(-1) ?? run.escrowId;
  // E5: the states of the 25 escrows, read together every few seconds until all are refunded.
  const [manyStates, setManyStates] = useState([]);
  const manyKey = run.many.join(',');
  const manyBack = refundedCount(manyStates);
  useEffect(() => {
    const ids = manyKey === '' ? [] : manyKey.split(',');
    if (!active || !provider || !script?.many || ids.length < script.many || manyBack >= ids.length) return undefined;
    let stop = false;
    const poll = async () => {
      try {
        const states = await Promise.all(ids.map(async (id) => Number(decodeUint(await readCall(ESCROW, calls.escrowState(id))))));
        if (!stop) setManyStates(states);
      } catch { /* next poll */ }
    };
    poll();
    const id = setInterval(poll, STATE_POLL_MS * 2);
    return () => { stop = true; clearInterval(id); };
  }, [active, ESCROW, manyBack, manyKey, provider, readCall, script?.many]);
  // On-chain state of the visitor's escrow, read every few seconds until it is closed.
  useEffect(() => {
    if (!active || !provider || followedId === null || isClosed(onchain)) return undefined;
    let stop = false;
    const poll = async () => {
      try {
        const read = await readEscrow(followedId);
        if (stop) return;
        apply(read);
        if (isClosed(read.code)) refresh().catch(() => {});
      } catch { /* next poll */ }
    };
    poll();
    const id = setInterval(poll, STATE_POLL_MS);
    return () => { stop = true; clearInterval(id); };
  }, [active, apply, followedId, onchain, provider, readEscrow, refresh]);

  // Real browser notification when the escrow closes on chain (once per escrow and outcome).
  const chainClosed = isClosed(onchain);
  const notified = useRef(new Set());
  useEffect(() => {
    if (!chainClosed || followedId === null) return;
    const note = closingNotification({
      state: onchain === STATE.RELEASED ? 'RELEASED' : 'REFUNDED',
      escrowId: followedId,
      // E5: the amount of one escrow and how many closed, never TRY_AMOUNT for the whole batch.
      amount: formatUnits(script?.many ? E5_AMOUNT : TRY_AMOUNT, 6, 'USDC'),
      count: script?.many ?? 1,
      to: onchain === STATE.RELEASED ? run.beneficiary : run.dao,
    });
    if (!note || notified.current.has(note.tag)) return;
    notified.current.add(note.tag);
    announce(note);
  }, [chainClosed, followedId, onchain, run.beneficiary, run.dao, script?.many]);

  /** Runs one wallet action: busy state, error message, never throws to React. */
  const act = useCallback(async (fn) => {
    setError(null);
    setBusy('wallet');
    try {
      await fn();
    } catch (e) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }, []);

  /**
   * Sends one transaction from the wallet. gas: explicit limit (forged attempt); allowRevert: a 0x0 receipt is
   * returned; value: wei sent with the call (E4: faucet request, top-up).
   */
  const send = useCallback(async (to, data, label, { gas = null, allowRevert = false, value = null } = {}) => {
    setBusy('wallet');
    const tx = { from: account, to, data, ...(gas ? { gas: `0x${gas.toString(16)}` } : {}), ...(value ? { value: toHex(value) } : {}) };
    const hash = await provider.request({ method: 'eth_sendTransaction', params: [tx] });
    setRun((r) => ({ ...r, txs: [...r.txs, { label, hash }] }));
    setBusy('mining');
    return waitReceipt(provider, hash, { allowRevert });
  }, [account, provider]);

  // ---- v3 (phase 2) begin: callback fee of lock(), credited payments --------------------------------------------
  /** Value of one lock: callbackFee() read on the escrow in v3, 0 in v2 (lock not payable). */
  // feeWei: read once connected, for the sentence shown before the lock (logic/lock-fee.js); lockFee() reads it again.
  const { fee: feeWei, readFee: lockFee } = useLockFee({ deployment, escrow: ESCROW, readCall, provider });
  // ---- v3 (phase 2) end --------------------------------------------------------------------------------------------

  // E5: one approval for the 25 escrows (25 × 0.04 USDC = 1 USDC, as the other scenarios).
  const perEscrow = script?.many ? E5_AMOUNT : TRY_AMOUNT;
  const approve = useCallback(() => act(async () => {
    await send(USDC, calls.approve(ESCROW, script?.many ? E5_AMOUNT * BigInt(script.many) : TRY_AMOUNT), 'approve');
    await refresh();
  }), [act, ESCROW, refresh, script, send, USDC]);
  const lock = useCallback(() => act(async () => {
    const deadline = nowSeconds() + script.deadlineS;
    const approver = await approverFor();
    const receipt = await send(ESCROW, calls.lock(account, TRY_AMOUNT, approver.address, deadline), 'lock', { value: await lockFee() });
    const id = escrowIdFromReceipt(receipt, ESCROW, account);
    if (id === null) throw new Error('FundsLocked not found in the receipt');
    setOnchain(STATE.LOCKED);
    setChainFacts(EMPTY_CHAIN);
    setRun((r) => ({ ...r, escrowId: id, dao: account, beneficiary: account, approver: approver.address, deadline }));
    await refresh();
  }), [account, act, approverFor, ESCROW, lockFee, refresh, script, send]);
  // E5: the 25 locks, same deadline. One signature when the wallet supports atomic batches (EIP-5792), otherwise one
  // confirmation each; a run interrupted midway resumes with the escrows still to lock.
  const lockMany = useCallback(() => act(async () => {
    let batched = run.batched;
    if (batched === null) {
      try {
        batched = supportsAtomicBatch(await provider.request({ method: 'wallet_getCapabilities', params: [account] }));
      } catch {
        batched = false;
      }
    }
    const deadline = run.deadline ?? nowSeconds() + (batched ? E5_BATCH_DEADLINE_S : E5_SEQUENTIAL_DEADLINE_S);
    if (deadline <= nowSeconds() + 30) throw new Error(t('wallet.batch.late'));
    const approver = await approverFor();
    setRun((r) => ({ ...r, batched, deadline, dao: account, beneficiary: account, approver: approver.address }));
    const lockData = calls.lock(account, E5_AMOUNT, approver.address, deadline);
    const fee = await lockFee();
    let ids = [...run.many];
    if (batched && ids.length === 0) {
      setBusy('wallet');
      const sent = await provider.request({
        method: 'wallet_sendCalls',
        // v3: every call of the batch carries the callback fee (sendCallsParams writes value 0).
        params: sendCallsParams({ from: account, calls: Array.from({ length: script.many }, () => ({ to: ESCROW, data: lockData })) })
          .map((p) => ({ ...p, calls: p.calls.map((c) => ({ ...c, value: toHex(fee) })) })),
      });
      const callsId = typeof sent === 'string' ? sent : sent?.id;
      setBusy('mining');
      // One receipt for the whole batch (single transaction) or one per call: the FundsLocked are read across all.
      const settled = await waitBatchLocks({
        request: (args) => provider.request(args), callsId, escrowAddress: ESCROW, dao: account, expected: script.many,
      });
      ids = [...settled.ids];
      setRun((r) => ({ ...r, txs: [...r.txs, ...settled.hashes.map((hash) => ({ label: 'lock', hash }))] }));
      setRun((r) => ({ ...r, many: Object.freeze(ids), escrowId: ids[0] }));
    } else {
      while (ids.length < script.many) {
        const receipt = await send(ESCROW, lockData, 'lock', { value: fee });
        const id = escrowIdsFromReceipts([receipt], ESCROW, account)[0];
        if (!id) throw new Error('FundsLocked not found in the receipt');
        ids = [...ids, id];
        const next = Object.freeze(ids);
        setRun((r) => ({ ...r, many: next, escrowId: next[0] }));
      }
    }
    setOnchain(STATE.LOCKED);
    setChainFacts(EMPTY_CHAIN);
    await refresh();
  }), [account, act, ESCROW, lockFee, provider, refresh, run.batched, run.deadline, run.many, script, send]);
  // E4: funding of the dry stack's Reactive contract on Lasna (read through the public RPC, the wallet stays on
  // Sepolia), and the visitor's lREACT on Lasna, read every few seconds until the top-up is sent.
  const [dry, setDry] = useState(null);
  const [lasnaBalance, setLasnaBalance] = useState(null);
  const dryRun = Boolean(script?.dryStack);
  useEffect(() => {
    if (!active || !dryRun || run.toppedUp || !REACTIVE) return undefined;
    let stop = false;
    const poll = async () => {
      try {
        const [status, mine] = await Promise.all([
          readDryStatus(LASNA, REACTIVE),
          account ? rpc(LASNA.rpcUrl, 'eth_getBalance', [account, 'latest']) : null,
        ]);
        if (stop) return;
        setDry(status);
        setLasnaBalance(mine === null ? null : BigInt(mine));
      } catch { /* next poll */ }
    };
    poll();
    const id = setInterval(poll, STATE_POLL_MS * 2);
    return () => { stop = true; clearInterval(id); };
  }, [account, active, dryRun, REACTIVE, run.toppedUp]);
  // What the visitor deposits (debt + margin) and needs on Lasna (plus the gas of the top-up).
  const topUp = topUpAmount(dry?.debt ?? 0n);
  const lasnaNeed = topUp + LASNA_GAS_WEI;
  const faucet = useCallback(() => act(async () => {
    const value = faucetValue(lasnaNeed, lasnaBalance ?? 0n, LASNA.faucet.lreactPerEth);
    if (value === 0n) return;
    const receipt = await send(LASNA.faucet.address, lasnaCalls.request(account), 'faucet', { value });
    setRun((r) => ({ ...r, faucetTx: receipt.transactionHash ?? null }));
    await refresh();
  }), [account, act, lasnaBalance, lasnaNeed, refresh, send]);
  const topup = useCallback(() => act(async () => {
    const lasnaHex = toHex(LASNA.chainId);
    const switchToLasna = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: lasnaHex }] });
    try {
      await switchToLasna();
    } catch (e) {
      if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
      await provider.request({ method: 'wallet_addEthereumChain', params: lasnaChainParams(LASNA) });
      // EIP-3085: adding a chain does not have to switch to it; ask for the switch once the chain is known.
      await switchToLasna();
    }
    // Never send the top-up from another chain: on Sepolia it would be a plain transfer to an empty address.
    const onChain = await provider.request({ method: 'eth_chainId' });
    if (String(onChain).toLowerCase() !== lasnaHex.toLowerCase()) throw new Error(t('wallet.dry.wrongChain'));
    const receipt = await send(LASNA.systemContract, lasnaCalls.depositTo(REACTIVE), 'depositTo', { value: topUp });
    setRun((r) => ({ ...r, toppedUp: receipt.transactionHash ?? 'sent' }));
    // Back to Sepolia, where the escrow is followed; if the visitor declines, the panel offers the switch again.
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
    } finally {
      await refresh();
    }
  }), [act, provider, REACTIVE, refresh, send, topUp]);
  // Forged attempt: proof signed by a throwaway key (never this hook's), sent by the visitor, must revert.
  const forge = useCallback(() => act(async () => {
    const proofHash = await walletProofHash(account, run.escrowId, 'forged');
    // Loaded on first use only (secp256k1 + keccak-256, ~50 kB): the rest of the cockpit never downloads it.
    const { forgeProofSignature } = await import('../logic/throwaway-key.js');
    const { signature } = forgeProofSignature({ verifier: VERIFIER, escrowId: run.escrowId, proofHash });
    const data = encodeSubmitProof(run.escrowId, proofHash, signature);
    const call = { from: account, to: VERIFIER, data };
    const request = (args) => provider.request(args);
    // Read before sending (as expect_revert in scripts/live-scenarios.sh), then replayed after the receipt.
    const before = await replayProofReason(request, call);
    const receipt = await send(VERIFIER, data, 'forgedProof', { gas: REVERT_GAS, allowRevert: true });
    const after = receipt.status === '0x0' ? await replayProofReason(request, call) : null;
    let timestamp = null;
    try {
      const block = await provider.request({ method: 'eth_getBlockByNumber', params: [receipt.blockNumber, false] });
      timestamp = block?.timestamp ? Number(BigInt(block.timestamp)) : null;
    } catch { /* the step keeps no block time */ }
    const outcome = forgedOutcome(receipt, after ?? before);
    setRun((r) => ({ ...r, forged: { ...outcome, timestamp } }));
    await refresh();
  }), [account, act, provider, refresh, run.escrowId, send, VERIFIER]);
  // S4, E3: the visitor (the DAO) extends the deadline of their escrow while it is LOCKED.
  const extend = useCallback(() => act(async () => {
    const newDeadline = extendedDeadline(run.deadline, script.extendByS, nowSeconds());
    await send(ESCROW, calls.extendDeadline(run.escrowId, newDeadline), 'extendDeadline');
    setRun((r) => ({ ...r, extended: true, firstDeadline: r.deadline, deadline: newDeadline }));
    setNowS(nowSeconds());
  }), [act, ESCROW, run.deadline, run.escrowId, script, send]);
  // S5: refund by the visitor (the DAO) once the deadline has passed, in a race with the CRON. Nothing is sent when
  // the escrow is already REFUNDED (state read and eth_call replay just before); a refund mined after the CRON's
  // reverts (AlreadyRefunded) and its receipt is kept.
  const refundOwn = useCallback(() => act(async () => {
    const read = await readEscrow(run.escrowId);
    apply(read);
    if (read.code === STATE.REFUNDED) {
      setRun((r) => ({ ...r, refund: { status: 'skipped', txHash: null, reason: 'AlreadyRefunded' } }));
      return;
    }
    const data = calls.refund(run.escrowId);
    const request = (args) => provider.request(args);
    const pre = await refundPreflight(request, { from: account, to: ESCROW, data });
    if (!pre.ok && pre.reason === 'AlreadyRefunded') {
      setRun((r) => ({ ...r, refund: { status: 'skipped', txHash: null, reason: pre.reason } }));
      apply(await readEscrow(run.escrowId));
      return;
    }
    if (!pre.ok && pre.reason === 'DeadlineNotReached') throw new Error(t('wallet.refund.notYet'));
    if (!pre.ok && pre.reason) throw new Error(t('wallet.refund.wouldRevert', { reason: pre.reason }));
    const receipt = await send(ESCROW, data, 'refund', { allowRevert: true });
    const reason = receipt.status === '0x0' ? (await refundPreflight(request, { from: account, to: ESCROW, data })).reason : null;
    setRun((r) => ({ ...r, refund: { status: receipt.status === '0x1' ? 'ok' : 'reverted', txHash: receipt.transactionHash ?? null, reason } }));
    apply(await readEscrow(run.escrowId));
    await refresh();
  }), [account, act, apply, ESCROW, provider, readEscrow, refresh, run.escrowId, send]);
  // The key of this run, or an explanation: a run whose key is gone (another tab, reload, restart) cannot be approved
  // any more; its deadline refunds the visitor.
  const runApprover = useCallback(() => {
    const key = approverRef.current;
    if (!key || !run.approver || key.address !== run.approver) throw new Error(t('wallet.approver.gone'));
    return key;
  }, [run.approver]);
  // E2 chapter 2 (E2b): a second escrow, locked once the first one is RELEASED, with its own short deadline.
  const relock = useCallback(() => act(async () => {
    const deadline = nowSeconds() + script.secondDeadlineS;
    const approver = await approverFor();
    const receipt = await send(ESCROW, calls.lock(account, TRY_AMOUNT, approver.address, deadline), 'lock', { value: await lockFee() });
    const id = escrowIdFromReceipt(receipt, ESCROW, account);
    if (id === null) throw new Error('FundsLocked not found in the receipt');
    setOnchain(STATE.LOCKED);
    setChainFacts(EMPTY_CHAIN);
    setRun((r) => ({ ...r, approver: approver.address, second: { escrowId: id, deadline } }));
    await refresh();
  }), [account, act, approverFor, ESCROW, lockFee, refresh, script, send]);
  // E2b: Who approves of the run (the designated signer) signs a valid proof for the second escrow, after its deadline
  // and its CRON refund; the visitor sends it with an explicit gas limit: ProofVerifier must reject it
  // (ProofAfterDeadline).
  const late = useCallback(() => act(async () => {
    const escrowId = run.second.escrowId;
    const proofHash = await walletProofHash(account, escrowId, 'late');
    const signature = runApprover().signProof({ verifier: VERIFIER, escrowId, proofHash });
    const data = encodeSubmitProof(escrowId, proofHash, signature);
    const call = { from: account, to: VERIFIER, data };
    const request = (args) => provider.request(args);
    const before = await replayProofReason(request, call);
    const receipt = await send(VERIFIER, data, 'lateProof', { gas: REVERT_GAS, allowRevert: true });
    const after = receipt.status === '0x0' ? await replayProofReason(request, call) : null;
    let timestamp = null;
    try {
      const block = await provider.request({ method: 'eth_getBlockByNumber', params: [receipt.blockNumber, false] });
      timestamp = block?.timestamp ? Number(BigInt(block.timestamp)) : null;
    } catch { /* the step keeps no block time */ }
    const outcome = forgedOutcome(receipt, after ?? before);
    setRun((r) => ({ ...r, late: { ...outcome, timestamp } }));
    await refresh();
  }), [account, act, provider, refresh, run.second, runApprover, send, VERIFIER]);
  // Who approves signs the proof: the run's key, in the tab (no wallet prompt). The visitor submits it.
  const sign = useCallback(() => act(async () => {
    const proofHash = await walletProofHash(account, run.escrowId);
    const signature = runApprover().signProof({ verifier: VERIFIER, escrowId: run.escrowId, proofHash });
    setRun((r) => ({ ...r, proofHash, signature }));
  }), [account, act, run.escrowId, runApprover, VERIFIER]);
  const submit = useCallback(() => act(async () => {
    await send(VERIFIER, encodeSubmitProof(run.escrowId, run.proofHash, run.signature), 'submitProof');
    setRun((r) => ({ ...r, submitted: true, submittedAt: nowSeconds() }));
  }), [act, run.escrowId, run.proofHash, run.signature, send, VERIFIER]);
  /** Applies a fresh on-chain read after a fallback transaction. */
  const reread = useCallback(async () => {
    const read = await readEscrow(followedId);
    apply(read);
    if (isClosed(read.code)) await refresh();
  }, [apply, followedId, readEscrow, refresh]);
  // Fallback when the CRON does not refund: refund(uint256) by the DAO (the visitor's account).
  const refundManually = useCallback(() => act(async () => {
    await send(ESCROW, calls.refund(followedId), 'refund');
    await reread();
  }), [act, ESCROW, followedId, reread, send]);
  // Fallback when the release callback does not come: recordVerification if still LOCKED, then claimFallback by the
  // beneficiary (the visitor's account) once claimableAt is reached.
  const claimFallback = useCallback(() => act(async () => {
    if (onchain === STATE.LOCKED) await send(ESCROW, calls.recordVerification(run.escrowId), 'recordVerification');
    const at = decodeUint(await readCall(ESCROW, calls.claimableAt(run.escrowId)));
    if (at !== null && at > 0n && nowSeconds() >= Number(at)) await send(ESCROW, calls.claimFallback(run.escrowId), 'claimFallback');
    await reread();
  }), [act, ESCROW, onchain, readCall, reread, run.escrowId, send]);
  // E1 (Reactive outage, nothing reacts): the visitor records the verification on DAOEscrow, which starts the
  // fallback delay, then claims the funds as the beneficiary once claimableAt is reached.
  const record = useCallback(() => act(async () => {
    await send(ESCROW, calls.recordVerification(run.escrowId), 'recordVerification');
    setRun((r) => ({ ...r, recorded: true }));
    await reread();
  }), [act, ESCROW, reread, run.escrowId, send]);
  const claim = useCallback(() => act(async () => {
    await send(ESCROW, calls.claimFallback(run.escrowId), 'claimFallback');
    setRun((r) => ({ ...r, claimed: true }));
    await reread();
  }), [act, ESCROW, reread, run.escrowId, send]);
  // E4 (contracts v2): the dry contract missed the escrow's EscrowTermsSet; once topped up, the visitor (the DAO)
  // re-announces it so that the CRON follows it again.
  const resync = useCallback(() => act(async () => {
    const receipt = await send(ESCROW, calls.resyncTerms(run.escrowId), 'resyncTerms');
    setRun((r) => ({ ...r, resynced: receipt.transactionHash ?? 'sent' }));
    await reread();
  }), [act, ESCROW, reread, run.escrowId, send]);
  const restart = useCallback(() => {
    wipeApprover();
    setRun(EMPTY); setOnchain(null); setChainFacts(EMPTY_CHAIN); setError(null); setManyStates([]);
  }, [wipeApprover]);

  // S4: the check one CRON period after the OLD deadline (nowS moves with the on-chain reads, every few seconds).
  const checkAt = script?.holdS && run.extended ? holdCheckAt(run.firstDeadline, script.holdS) : null;
  const held = checkAt !== null && nowS >= checkAt;
  // S5: who refunded (the visitor's receipt, or the CRON when the escrow is REFUNDED without it).
  const refundBy = script?.callerSteps?.length ? refundWinner(run.refund, onchain) : null;
  // E2: the first escrow released (chapter 1 done), or REFUNDED before the proof (the race is lost: new try).
  const released1 = run.second !== null || (Boolean(script?.race) && onchain === STATE.RELEASED);
  const raceLost = Boolean(script?.race) && run.second === null && run.escrowId !== null && onchain === STATE.REFUNDED;
  const progress = {
    connected: Boolean(account), chainOk, escrowId: run.escrowId,
    allowanceOk: balances.allowance !== null && balances.allowance >= perEscrow * BigInt(script?.many ? Math.max(1, script.many - run.many.length) : 1), signature: run.signature, submitted: run.submitted,
    forged: run.forged, extended: run.extended, held, refundBy, released1,
    escrowId2: run.second?.escrowId ?? null, refunded2: run.second !== null && onchain === STATE.REFUNDED, late: run.late,
    recorded: run.recorded || onchain === STATE.VERIFIED || onchain === STATE.RELEASED,
    claimReady: onchain === STATE.RELEASED || (chainFacts.claimableAt !== null && nowS >= chainFacts.claimableAt),
    claimed: run.claimed || onchain === STATE.RELEASED,
    lockedMany: run.many.length, many: script?.many ?? 0,
    // E4: the deadline passed one CRON period ago and the escrow is still LOCKED (the CRON is stalled); the visitor
    // has the lREACT for the top-up on Lasna; the top-up is sent.
    stallSeen: dryRun && run.deadline !== null && nowS >= run.deadline + HOLD_AFTER_OLD_S && onchain === STATE.LOCKED,
    lasnaOk: lasnaBalance !== null && lasnaBalance >= lasnaNeed,
    toppedUp: Boolean(run.toppedUp),
    resynced: Boolean(run.resynced), closed: onchain === STATE.REFUNDED || onchain === STATE.RELEASED,
  };
  const step = script ? nextWalletAction(script, progress) : null;
  // The run is over once the followed escrow is closed and nothing is left to click (E2: after chapter 2), or once
  // E2's first escrow was refunded before the proof.
  // E5: closed once the 25 escrows are refunded, not only the last one.
  const allBack = !script?.many || manyBack >= script.many;
  const closed = (chainClosed && allBack && (!script?.secondDeadlineS || step === WALLET_ACTIONS.WATCH)) || raceLost;
  const checklist = script ? walletChecklist(script, progress, { closed }) : [];
  const followedDeadline = run.second?.deadline ?? run.deadline;
  const stalled = followedId !== null && onchain !== null
    && isStalled({ closed: chainClosed, submittedAt: run.second ? null : run.submittedAt, deadline: followedDeadline, nowS });
  const fallbackRaw = fallbackActions({
    onchain, deadline: followedDeadline, verified: chainFacts.verified, claimableAt: chainFacts.claimableAt, nowS,
    account, dao: run.dao, beneficiary: run.beneficiary, stalled,
  });
  // S5: the refund is the scenario's own button; no second 'Refund manually' under it.
  // E1: recordVerification and claimFallback are the scenario's own buttons; no 'Claim fallback' under them.
  // E4: no manual refund while the scenario waits for the visitor's top-up (it would skip the scenario's point).
  const fallback = script?.ownFallback || (dryRun && !run.toppedUp) ? { ...fallbackRaw, refund: false, claim: false }
    : script?.callerSteps?.length ? { ...fallbackRaw, refund: false } : fallbackRaw;
  // The action of the primary button: the next one of the script (waits have none).
  const doStep = useMemo(() => ({
    [WALLET_ACTIONS.APPROVE]: approve, [WALLET_ACTIONS.LOCK]: lock, [WALLET_ACTIONS.FORGE]: forge,
    [WALLET_ACTIONS.EXTEND]: extend, [WALLET_ACTIONS.SIGN]: sign, [WALLET_ACTIONS.SUBMIT]: submit,
    [WALLET_ACTIONS.REFUND]: refundOwn, [WALLET_ACTIONS.REAPPROVE]: approve, [WALLET_ACTIONS.RELOCK]: relock, [WALLET_ACTIONS.LATE]: late,
    [WALLET_ACTIONS.RECORD]: record, [WALLET_ACTIONS.CLAIM]: claim, [WALLET_ACTIONS.BATCH]: lockMany,
    [WALLET_ACTIONS.FAUCET]: faucet, [WALLET_ACTIONS.TOPUP]: topup, [WALLET_ACTIONS.RESYNC]: resync,
  })[step] ?? null, [approve, claim, extend, faucet, forge, late, lock, lockMany, record, refundOwn, relock, resync, sign, step, submit, topup]);
  // A countdown that matters (S5: refund opens at the deadline; E2: the race): the clock ticks every second.
  const ticking = active && Boolean(script?.race || script?.callerSteps?.length) && followedId !== null && !closed;
  useEffect(() => {
    if (!ticking) return undefined;
    const id = setInterval(() => setNowS(nowSeconds()), 1000);
    return () => clearInterval(id);
  }, [ticking]);
  // Rejected step of the scenario, from the visitor's reverted receipt (Actual column); S4: the checkpoints of the
  // wait steps, once the check time is reached.
  const forgedStep = script?.forgedStep ?? null;
  const holdSteps = script?.holdSteps;
  const lateStep = script?.lateStep ?? null;
  const callerSteps = script?.callerSteps;
  const refundTx = run.refund?.txHash ?? null;
  const attempts = useMemo(() => [
    ...walletAttempts(forgedStep, run.forged, 'ProofVerifier'),
    ...walletAttempts(lateStep, run.late, 'ProofVerifier'),
    ...(held ? walletCheckpoints(holdSteps, checkAt, checkAt) : []),
    ...walletCallers(callerSteps, refundBy, refundTx),
  ], [callerSteps, checkAt, forgedStep, held, holdSteps, lateStep, refundBy, refundTx, run.forged, run.late]);
  // Escrows of the run in play order (E2: chapter 1, then E2b), read together by the screen from the subgraph: ids of
  // a dedicated stack (E1, E4) carry its offset there (logic/stacks.js).
  const escrowIds = useMemo(
    () => (run.many.length > 0 ? run.many : [run.escrowId, run.second?.escrowId ?? null])
      .filter((id) => id !== null).map((id) => indexedEscrowId(id, indexStack)),
    [run.escrowId, run.many, run.second?.escrowId, indexStack],
  );
  // The scenario's own end before the escrow closes (S3: forged proof rejected; S4: the check after the old deadline),
  // and whether it was reached with the funds still in DAOEscrow (the expected LOCKED end).
  const ended = Boolean(script?.endsBeforeClose) && (forgedStep ? run.forged?.status === 'rejected' : held);
  const reached = ended && fundsAfterScenario(onchain) === 'held';

  // ---- v3 (phase 2) begin: credited payment -------------------------------------------------------------------------
  // Once the run is closed on a v3 stack, the visitor's credit (a release or refund the token refused to push) is read;
  // withdrawCredit sends it to the visitor. Always null on v2 (no credit there).
  const [credit, setCredit] = useState(null);
  useEffect(() => {
    if (deployment !== 'v3' || !closed || !account || !chainOk) { setCredit(null); return undefined; }
    let alive = true;
    readCall(ESCROW, V3_CALLS.credits(account))
      .then((r) => { if (alive) setCredit(decodeUint(r)); })
      .catch(() => { if (alive) setCredit(null); });
    return () => { alive = false; };
  }, [account, chainOk, closed, deployment, ESCROW, readCall]);
  const withdrawCredit = useCallback(() => act(async () => {
    await send(ESCROW, V3_CALLS.withdrawCredit(), 'withdrawCredit');
    setCredit(decodeUint(await readCall(ESCROW, V3_CALLS.credits(account))));
    await refresh();
  }), [account, act, ESCROW, readCall, refresh, send]);
  // ---- v3 (phase 2) end --------------------------------------------------------------------------------------------

  return {
    deployment, credit, withdrawCredit, feeWei,
    conn, run, onchain, chainFacts, busy: busy ?? (conn.busy ? 'wallet' : null), error: error ?? conn.error,
    step, checklist, closed, stalled, fallback, attempts, checkAt, ended, reached, nowS,
    followedId, followedDeadline, escrowIds, refundBy, raceLost,
    lowUsdc: balances.usdc !== null && balances.usdc < TRY_AMOUNT && run.escrowId === null,
    manyBack, manyStates,
    dry, lasnaBalance, topUp, faucetEth: faucetValue(lasnaNeed, lasnaBalance ?? 0n, LASNA.faucet.lreactPerEth),
    stallCheckAt: dryRun && run.deadline !== null ? run.deadline + HOLD_AFTER_OLD_S : null,
    doStep, refundManually, claimFallback, restart,
  };
}

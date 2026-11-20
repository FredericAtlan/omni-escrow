// Mode 'Your wallet' of the scenario screen: the visitor plays a scenario on the real testnet with their own wallet
// (scripts of logic/wallet-scripts.js, engine hooks/useWalletRun.js).
// Pure module, no dependency: ABI encoding of the few calls used, EIP-712 typed data of the proof, and the decoding of
// the lock receipt. The wallet (EIP-1193, e.g. MetaMask) signs and sends; this module never holds a key.
// Function selectors are checked against the frozen ABI with ethers in tests/cockpit-wallet.test.mjs.

export const SEPOLIA_CHAIN_ID = 11155111;
export const SEPOLIA_CHAIN_HEX = '0xaa36a7';
export const USDC_DECIMALS = 6;
/** Amount of each try: 1 USDC (base units). */
export const TRY_AMOUNT = 1_000_000n;
/**
 * Deadlines of the two paths: release (S1, proof expected) and refund (S2, no proof: the Reactive CRON, about every
 * 2 minutes, refunds once the deadline has passed).
 */
export const RELEASE_DEADLINE_S = 3600;
export const REFUND_DEADLINE_S = 60;
/**
 * Deadline of S3 (forged proof, then the CRON refund). The forged attempt must be mined while the escrow is still
 * LOCKED (the scenario ends there): 180 s leaves the visitor time to read the warning, confirm in the wallet and wait
 * for the block, with margin; then the CRON (about every 2 minutes) returns the USDC a few minutes later.
 */
export const FORGED_REFUND_DEADLINE_S = 180;
/**
 * Deadline extension (S4, E3). First deadline at the lock: 180 s, short on purpose (E3: the 'deadline soon' alert is
 * real; S4: the old deadline passes within minutes), and long enough to read the panel, confirm extendDeadline in the
 * wallet and wait for its block before it passes.
 */
export const EXTEND_FIRST_DEADLINE_S = 180;
/** S4: the new deadline is the old one plus 4 minutes (the CRON refunds after it, once the scenario has ended). */
export const S4_EXTEND_BY_S = 240;
/** E3: the new deadline is the old one plus 10 minutes: time to sign and submit the proof, with margin. */
export const E3_EXTEND_BY_S = 600;
/**
 * S5 (manual refund): deadline of the lock, 60 s. Short on purpose: the visitor waits about a minute, then calls
 * refund(uint256) as the DAO. The Reactive CRON (about every 2 minutes) refunds after the same deadline too: the first
 * one mined wins, the other reverts (AlreadyRefunded) or is not sent (the engine reads the state just before).
 */
export const MANUAL_REFUND_DEADLINE_S = 60;
/**
 * E2 (race against the deadline). Chapter 1: deadline 120 s at the lock, the proof must be mined before it (the panel
 * suggests submitting in the last 30 to 60 s, it never forces to wait). Chapter 2 (E2b): a second escrow, deadline
 * 60 s, the CRON refunds it, then the late proof is rejected (ProofAfterDeadline).
 */
export const RACE_DEADLINE_S = 120;
export const LATE_DEADLINE_S = 60;
/** E2: the panel suggests submitting once this little time is left before the deadline (seconds)... */
export const RACE_SUGGEST_LEFT_S = 60;
/** ...and warns below this margin: a Sepolia block takes about 12 s, a proof mined after the deadline is rejected. */
export const RACE_MARGIN_S = 20;
/** Period of the Reactive CRON on testnet (about 2 minutes) and the margin of the S4 check after the old deadline. */
export const CRON_PERIOD_S = 120;
export const CRON_MARGIN_S = 30;
/**
 * S4: the escrow is checked this long after the OLD deadline (one CRON period plus a margin): had the extension not
 * counted, the CRON would have refunded it by then. Still LOCKED = the expected end of the scenario. The new deadline
 * (old + S4_EXTEND_BY_S) comes after this check.
 */
export const HOLD_AFTER_OLD_S = CRON_PERIOD_S + CRON_MARGIN_S;
/**
 * Gas limit of the forged attempt: the wallet cannot estimate a call that reverts, so the limit is explicit (same
 * value as REVERT_GAS of scripts/live-scenarios.sh). submitProof reverts at the signature check, far below it.
 */
export const REVERT_GAS = 300_000;

/** Selectors (first 4 bytes of keccak256 of the signature), checked against the ABI by the tests. */
export const SELECTORS = Object.freeze({
  'approve(address,uint256)': '095ea7b3',
  'allowance(address,address)': 'dd62ed3e',
  'balanceOf(address)': '70a08231',
  'lock(address,uint256,address,uint64)': '543545f7',
  'submitProof(uint256,bytes32,bytes)': '3dd68feb',
  'escrowState(uint256)': '87e75b0c',
  'extendDeadline(uint256,uint64)': 'c5f9027b',
  'refund(uint256)': '278ecde1',
  'recordVerification(uint256)': '5b619cac',
  'claimFallback(uint256)': '8f2b48fe',
  'resyncTerms(uint256)': '2e5d33fd',
  'claimableAt(uint256)': 'c048ac71',
  'isVerified(uint256)': '37b6d96b',
});

const HEX = /^0x[0-9a-fA-F]*$/;

function word(hexNoPrefix) {
  return hexNoPrefix.padStart(64, '0');
}

/** 32-byte ABI word of an address, an unsigned integer (bigint or number) or a bytes32. */
export function encodeAddress(address) {
  if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)) throw new TypeError(`address expected: ${address}`);
  return word(address.slice(2).toLowerCase());
}

export function encodeUint(value) {
  const n = BigInt(value);
  if (n < 0n || n >= 2n ** 256n) throw new RangeError(`uint256 out of range: ${value}`);
  return word(n.toString(16));
}

export function encodeUint64(value) {
  const n = BigInt(value);
  if (n < 0n || n >= 2n ** 64n) throw new RangeError(`uint64 out of range: ${value}`);
  return word(n.toString(16));
}

export function encodeBytes32(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new TypeError('bytes32 expected');
  return value.slice(2).toLowerCase();
}

/** Calldata of a call with static arguments only. */
export function encodeCall(signature, words) {
  const selector = SELECTORS[signature];
  if (!selector) throw new Error(`unknown signature: ${signature}`);
  return `0x${selector}${words.join('')}`;
}

/** Calldata of submitProof(uint256,bytes32,bytes): two static words, the offset, then the dynamic signature bytes. */
export function encodeSubmitProof(escrowId, proofHash, signature) {
  if (typeof signature !== 'string' || !HEX.test(signature) || (signature.length - 2) % 2 !== 0) throw new TypeError('signature hex expected');
  const bytes = signature.slice(2).toLowerCase();
  const len = bytes.length / 2;
  const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, '0');
  return encodeCall('submitProof(uint256,bytes32,bytes)', [
    encodeUint(escrowId), encodeBytes32(proofHash), encodeUint(96), encodeUint(len), padded,
  ]);
}

export const calls = Object.freeze({
  approve: (spender, amount) => encodeCall('approve(address,uint256)', [encodeAddress(spender), encodeUint(amount)]),
  allowance: (owner, spender) => encodeCall('allowance(address,address)', [encodeAddress(owner), encodeAddress(spender)]),
  balanceOf: (owner) => encodeCall('balanceOf(address)', [encodeAddress(owner)]),
  lock: (beneficiary, amount, signer, deadline) => encodeCall('lock(address,uint256,address,uint64)', [
    encodeAddress(beneficiary), encodeUint(amount), encodeAddress(signer), encodeUint(deadline),
  ]),
  escrowState: (escrowId) => encodeCall('escrowState(uint256)', [encodeUint(escrowId)]),
  // S4, E3: onlyDAO (the visitor), escrow LOCKED, newDeadline later than the current one and than now.
  extendDeadline: (escrowId, newDeadline) => encodeCall('extendDeadline(uint256,uint64)', [encodeUint(escrowId), encodeUint64(newDeadline)]),
  // Fallbacks of DAOEscrow when the Reactive loop does not answer (e.g. empty lREACT reserve).
  refund: (escrowId) => encodeCall('refund(uint256)', [encodeUint(escrowId)]),
  recordVerification: (escrowId) => encodeCall('recordVerification(uint256)', [encodeUint(escrowId)]),
  claimFallback: (escrowId) => encodeCall('claimFallback(uint256)', [encodeUint(escrowId)]),
  // v2: re-announces an open escrow to the Reactive contract (parties only, once per 10 minutes).
  resyncTerms: (escrowId) => encodeCall('resyncTerms(uint256)', [encodeUint(escrowId)]),
  claimableAt: (escrowId) => encodeCall('claimableAt(uint256)', [encodeUint(escrowId)]),
  // On ProofVerifier.
  isVerified: (escrowId) => encodeCall('isVerified(uint256)', [encodeUint(escrowId)]),
});

/**
 * Errors of ProofVerifier.submitProof (first 4 bytes of keccak256 of the error signature, checked against the frozen
 * ABI by the tests). A reverted call emits no event: its reason comes from an eth_call replay of the same call.
 */
export const PROOF_ERRORS = Object.freeze({
  '8baa579f': 'InvalidSignature',
  b0258cca: 'ProofAfterDeadline',
  b45ed200: 'AlreadyVerified',
  f8626b05: 'UnknownMilestone',
});

/**
 * Errors of DAOEscrow.refund (selectors checked against the frozen ABI by the tests). AlreadyRefunded: the CRON was
 * faster (S5); DeadlineNotReached: the last block is still before the deadline (wall clock ahead of the chain).
 */
export const REFUND_ERRORS = Object.freeze({
  a85e6f1a: 'AlreadyRefunded',
  '66ec4ee6': 'DeadlineNotReached',
  '1834e265': 'NotLocked',
  '36de5c93': 'MilestoneAlreadyVerified',
  '375e9f7e': 'NotEscrowDAO',
});

const REVERT_DATA = /0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{64})*/g;

/**
 * Revert data of an eth_call error, as wallets report it (EIP-1193 / JSON-RPC: error.data as a hex string, or nested
 * in data.data, data.originalError.data, error, cause; some put it only in the message). Only hex strings are taken.
 * @returns {string[]} candidates, nearest first
 */
export function revertDataOf(err, depth = 0) {
  if (err === null || err === undefined || depth > 5) return [];
  if (typeof err === 'string') return err.match(REVERT_DATA) ?? [];
  if (typeof err !== 'object') return [];
  const out = [];
  for (const key of ['data', 'originalError', 'error', 'cause', 'info', 'body']) {
    if (key in err) out.push(...revertDataOf(err[key], depth + 1));
  }
  if (typeof err.message === 'string') out.push(...revertDataOf(err.message, depth + 1));
  return out;
}

/** Name of the error of an eth_call error from a table of selectors, or null when the wallet gave no known data. */
export function revertReason(err, errors) {
  for (const data of revertDataOf(err)) {
    const name = errors[data.slice(2, 10).toLowerCase()];
    if (name) return name;
  }
  return null;
}

/** Name of the ProofVerifier error of an eth_call error (PROOF_ERRORS), or null when the wallet gave no known data. */
export function proofRevertReason(err) {
  return revertReason(err, PROOF_ERRORS);
}

/**
 * S5: reads refund(uint256) with eth_call (same sender) just before sending it. Resolves to { ok: true } when it
 * would pass, else { ok: false, reason } (REFUND_ERRORS name, or null when the wallet hides it). Never throws.
 */
export async function refundPreflight(request, tx, block = 'latest') {
  try {
    await request({ method: 'eth_call', params: [tx, block] });
    return Object.freeze({ ok: true, reason: null });
  } catch (err) {
    return Object.freeze({ ok: false, reason: revertReason(err, REFUND_ERRORS) });
  }
}

/**
 * S5: who refunded the escrow. 'visitor': the visitor's refund transaction was mined with status 0x1; 'cron': the
 * escrow is REFUNDED and the visitor's refund was not sent (state read just before) or reverted (AlreadyRefunded);
 * null: not refunded yet. `refund`: { status: 'ok'|'reverted'|'skipped', txHash, reason }.
 */
export function refundWinner(refund, onchain) {
  if (refund?.status === 'ok') return 'visitor';
  return onchain === STATUS.REFUNDED ? 'cron' : null;
}

/**
 * Caller of a transition step for the Actual column (logic/comparison.js observeSteps `callers`): S5.refund is the
 * DAO's own refund. The subgraph does not keep the caller; the visitor's receipt does. txHash: the visitor's refund
 * transaction when it won, null when the CRON was faster (the indexed FundsRefunded is then not the visitor's).
 */
export function walletCallers(stepIds, winner, txHash) {
  if (!Array.isArray(stepIds) || stepIds.length === 0 || (winner !== 'visitor' && winner !== 'cron')) return [];
  return stepIds.map((step) => Object.freeze({
    step, caller: true, contract: 'DAOEscrow', reason: null, txHash: winner === 'visitor' ? txHash ?? null : null, timestamp: null,
  }));
}

/**
 * E2 chapter 1: where the visitor stands against the deadline. 'early' (more than RACE_SUGGEST_LEFT_S left: allowed,
 * the panel only suggests waiting), 'window' (the suggested last minute), 'tight' (less than RACE_MARGIN_S: the block
 * may come too late), 'passed' (the proof would be rejected: ProofAfterDeadline).
 */
export function racePhase(deadline, nowS) {
  if (!Number.isFinite(deadline)) return null;
  const left = deadline - nowS;
  if (left < 0) return 'passed';
  if (left < RACE_MARGIN_S) return 'tight';
  if (left <= RACE_SUGGEST_LEFT_S) return 'window';
  return 'early';
}

/**
 * Reason of a reverted submitProof: replays the same call (eth_call, same sender) and decodes its error. Resolves to
 * null when the replay does not revert or the wallet hides the revert data. Never throws.
 */
export async function replayProofReason(request, tx, block = 'latest') {
  try {
    await request({ method: 'eth_call', params: [tx, block] });
    return null;
  } catch (err) {
    return proofRevertReason(err);
  }
}

/**
 * Outcome of the forged attempt from its receipt: 'rejected' (status 0x0, what the contract must do) or 'accepted'
 * (status 0x1: a red alert, it must never happen). `reason`: decoded error of the replay (null if unknown).
 */
export function forgedOutcome(receipt, reason) {
  if (!receipt || typeof receipt.status !== 'string') return null;
  const rejected = receipt.status === '0x0';
  return Object.freeze({
    status: rejected ? 'rejected' : 'accepted',
    txHash: receipt.transactionHash ?? null,
    blockNumber: receipt.blockNumber ?? null,
    reason: rejected ? reason ?? null : null,
  });
}

/**
 * Rejected attempts of the visitor for the Actual column (logic/comparison.js observeSteps `attempts`): a reverted
 * call emits no event, so the step comes from the receipt, never from the subgraph. Only a rejected outcome counts.
 * @param {string|null} stepId rejected step of the scenario (e.g. 'S3.forged')
 * @param {object|null} forged forgedOutcome(...) plus `timestamp` (block time, seconds)
 */
export function walletAttempts(stepId, forged, contract) {
  if (!stepId || !forged || forged.status !== 'rejected') return [];
  return [Object.freeze({
    step: stepId, contract: contract ?? null, function: 'submitProof', reason: forged.reason, txHash: forged.txHash,
    timestamp: Number.isFinite(forged.timestamp) ? forged.timestamp : null,
  })];
}

/**
 * Where the visitor's USDC stands after the scenario (S3 ends LOCKED, then the CRON refunds): 'held' (still in
 * DAOEscrow, the expected end of the scenario), 'refunded' (back to the DAO = the visitor) or 'released'. The final
 * on-chain state is shown apart from the expected end of the scenario, never as its result.
 */
export function fundsAfterScenario(onchain) {
  if (onchain === STATUS.REFUNDED) return 'refunded';
  if (onchain === STATUS.RELEASED) return 'released';
  if (onchain === STATUS.LOCKED || onchain === STATUS.VERIFIED) return 'held';
  return null;
}

/** Unsigned integer of an eth_call result (first word). */
export function decodeUint(result) {
  if (typeof result !== 'string' || !HEX.test(result) || result.length < 3) return null;
  return BigInt(`0x${result.slice(2, 66) || '0'}`);
}

/**
 * Escrow id of a lock receipt: FundsLocked is the only escrow event with three indexed arguments (four topics,
 * checked against the ABI by the tests): escrowId, dao, beneficiary.
 */
export function escrowIdFromReceipt(receipt, escrowAddress, dao) {
  const wanted = escrowAddress.toLowerCase();
  for (const log of receipt?.logs ?? []) {
    if (String(log.address).toLowerCase() !== wanted || !Array.isArray(log.topics) || log.topics.length !== 4) continue;
    if (dao && `0x${log.topics[2].slice(-40)}`.toLowerCase() !== dao.toLowerCase()) continue;
    return BigInt(log.topics[1]).toString();
  }
  return null;
}

/**
 * Proof hash of a milestone submitted from the visitor's wallet: SHA-256 of 'omni-escrow try <account> escrow <id>'
 * (plus ' <variant>' for the forged and late attempts). One generator for every wallet path (scenarios and plans).
 */
export async function walletProofHash(account, escrowId, variant = '') {
  const text = `omni-escrow try ${account} escrow ${escrowId}${variant ? ` ${variant}` : ''}`;
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return `0x${[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** EIP-712 typed data of the milestone proof (same domain and type as ProofVerifier._digest). */
export function proofTypedData(verifier, escrowId, proofHash, chainId = SEPOLIA_CHAIN_ID) {
  return {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
      ],
      Milestone: [{ name: 'escrowId', type: 'uint256' }, { name: 'proofHash', type: 'bytes32' }],
    },
    primaryType: 'Milestone',
    domain: { name: 'OmniEscrowProofVerifier', version: '1', chainId, verifyingContract: verifier },
    message: { escrowId: String(escrowId), proofHash },
  };
}

/** Readable amount of base units ('1.5 USDC'), or null. */
export function formatUnits(value, decimals, symbol) {
  if (value === null || value === undefined) return null;
  const raw = BigInt(value);
  const unit = 10n ** BigInt(decimals);
  const frac = (raw % unit).toString().padStart(decimals, '0').slice(0, 4).replace(/0+$/, '');
  return `${(raw / unit).toString()}${frac ? `.${frac}` : ''} ${symbol}`;
}

/** Escrow status codes of DAOEscrow (same as logic/escrow-states.js STATE, checked by the tests). */
export const STATUS = Object.freeze({ LOCKED: 1, RELEASED: 2, REFUNDED: 3, VERIFIED: 4 });

/** Help shown when nothing moved this long after submitProof or after the deadline (seconds). */
export const STALL_AFTER_S = 6 * 60;

/** Subgraph events that close the escrow: the graph stops reading the subgraph after them. */
export function isClosingEvent(name) {
  return name === 'FundsReleased' || name === 'FundsRefunded';
}

function sameAddress(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

/**
 * Manual fallbacks of the try, for when the Reactive loop does not answer (conditions of DAOEscrow):
 * - refund: refund(uint256) by the DAO, escrow LOCKED, deadline passed (block.timestamp > deadline), proof not
 *   verified (ProofVerifier.isVerified false);
 * - claim: proof verified and escrow not closed (LOCKED or VERIFIED), caller = beneficiary. needsRecord: still
 *   LOCKED, recordVerification(uint256) comes first (it starts the fallback delay). claimReady: VERIFIED and
 *   claimableAt(uint256) reached (claimFallback reverts before).
 * `verified` null (not read yet) shows nothing. `stalled` (isStalled): the buttons appear only once the loop is late,
 * never during the normal wait, so a juror cannot cut the CRON refund or the reactive release short by accident.
 * @returns {{ refund: boolean, claim: boolean, needsRecord: boolean, claimReady: boolean }}
 */
export function fallbackActions({ onchain, deadline, verified, claimableAt, nowS, account, dao, beneficiary, stalled = true }) {
  const refund = stalled === true && onchain === STATUS.LOCKED && Number.isFinite(deadline) && nowS > deadline && verified === false
    && sameAddress(account, dao);
  const claim = stalled === true && verified === true && (onchain === STATUS.LOCKED || onchain === STATUS.VERIFIED)
    && sameAddress(account, beneficiary);
  const at = claimableAt === null || claimableAt === undefined ? 0 : Number(claimableAt);
  return {
    refund,
    claim,
    needsRecord: claim && onchain === STATUS.LOCKED,
    claimReady: claim && onchain === STATUS.VERIFIED && at > 0 && nowS >= at,
  };
}

/**
 * True when the escrow is still open STALL_AFTER_S after the earliest of submitProof and the deadline (seconds):
 * the Reactive callback should have come by then.
 */
export function isStalled({ closed, submittedAt, deadline, nowS, after = STALL_AFTER_S }) {
  if (closed) return false;
  const since = [submittedAt, deadline].filter((v) => Number.isFinite(v));
  if (since.length === 0) return false;
  return nowS >= Math.min(...since) + after;
}

/**
 * New deadline of extendDeadline: the current deadline plus `byS`. A visitor who clicks after the current deadline
 * still gets a deadline in the future (the contract requires newDeadline > now), counted from now.
 */
export function extendedDeadline(deadline, byS, nowS) {
  return Math.max(Number(deadline), Number(nowS)) + byS;
}

/**
 * S4: time of the check after the OLD deadline (HOLD_AFTER_OLD_S later), or null before the extension.
 */
export function holdCheckAt(oldDeadline, holdS = HOLD_AFTER_OLD_S) {
  return Number.isFinite(oldDeadline) ? oldDeadline + holdS : null;
}

/**
 * S4 read back from the chain (a run read again, or left before its check): the check after the OLD deadline, rebuilt
 * from the subgraph. The extension gives the old deadline (DeadlineExtended oldDeadline); the escrow passed the check
 * when it was not closed by then (no release or refund at or before checkAt). Same checkpoints as the engine's, else
 * none (not yet due, no extension read, or closed before the check: the step then shows what really happened).
 */
export function chainCheckpoints(walletScript, events, nowS) {
  const steps = walletScript?.holdSteps ?? [];
  if (steps.length === 0) return [];
  const ext = (events ?? []).find((e) => e?.name === 'DeadlineExtended' && Number(e.args?.oldDeadline) > 0);
  const checkAt = ext ? holdCheckAt(Number(ext.args.oldDeadline), walletScript.holdS) : null;
  if (checkAt === null) return [];
  const closedBy = (events ?? []).some((e) => (e?.name === 'FundsRefunded' || e?.name === 'FundsReleased')
    && String(e.escrowId) === String(ext.escrowId) && Number(e.blockTimestamp ?? e.time) <= checkAt);
  return closedBy ? [] : walletCheckpoints(steps, checkAt, nowS);
}

/**
 * Checkpoints of the engine for the wait steps of the scenario (S4: old deadline passed, new deadline applies): once
 * `nowS` reaches `checkAt`, each step is observed at that time (logic/comparison.js observeSteps `attempts`), from the
 * subgraph events up to it: a later CRON refund (after the new deadline) is not the state the check saw. Before, none.
 */
export function walletCheckpoints(stepIds, checkAt, nowS) {
  if (!Array.isArray(stepIds) || stepIds.length === 0 || !Number.isFinite(checkAt) || !(nowS >= checkAt)) return [];
  return stepIds.map((step) => Object.freeze({ step, checkpoint: true, contract: null, reason: null, txHash: null, timestamp: checkAt }));
}

/** 'HH:MM:SS UTC' of a Unix time in seconds (short deadlines of S4 and E3). */
export function formatClock(seconds) {
  return `${new Date(Number(seconds) * 1000).toISOString().slice(11, 19)} UTC`;
}

/** Whole minutes and seconds left before a deadline ('2 min 05 s', '40 s'), '0 s' once passed. */
export function formatLeft(deadline, nowS) {
  const left = Math.max(0, Math.floor(Number(deadline) - Number(nowS)));
  const m = Math.floor(left / 60);
  const sec = left % 60;
  return m > 0 ? `${m} min ${String(sec).padStart(2, '0')} s` : `${sec} s`;
}

/**
 * Live wait clock of the 'Your wallet' panel, for the scenarios whose wait is predictable: after the proof, Reactive
 * pays (S1, E3, E6); around the deadline, the CRON refunds (S2, S3, E5). The others show their own times already
 * (S4 its check, E1 its fallback delay, E2 its race, E4 its stalled CRON, S5 a refund by the visitor).
 */
export const WAIT_CLOCKS = Object.freeze({ S1: 'proof', E3: 'proof', E6: 'proof', S2: 'deadline', S3: 'deadline', E5: 'deadline' });

/** Copy key, values and the figure in seconds (shown as a stopwatch) of the wait clock at nowS, or null (no clock for this scenario, or nothing to time yet). */
export function waitClock(scenarioId, { deadline = null, submittedAt = null, nowS }) {
  const kind = WAIT_CLOCKS[scenarioId];
  const now = Math.floor(Number(nowS));
  if (!kind || !Number.isFinite(now)) return null;
  if (kind === 'proof') {
    return Number(submittedAt) > 0
      ? { key: 'wallet.clock.proof', seconds: Math.max(0, now - Number(submittedAt)), vars: { ago: formatLeft(now, Number(submittedAt)) } }
      : null;
  }
  const d = Number(deadline);
  if (deadline === null || !(d > 0)) return null;
  return now < d
    ? { key: 'wallet.clock.deadline', seconds: Math.ceil(d - now), vars: { left: formatLeft(d, now), time: formatClock(d) } }
    : { key: 'wallet.clock.cron', seconds: Math.floor(now - d), vars: { ago: formatLeft(now, d) } };
}

/** 'YYYY-MM-DD HH:MM UTC' of a Unix time in seconds. */
export function formatUtc(seconds) {
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Waits for a transaction receipt through the wallet's provider. allowRevert: a reverted receipt (status 0x0) is
 * returned instead of thrown (the forged attempt must revert).
 */
export async function waitReceipt(provider, hash, {
  intervalMs = 3000, timeoutMs = 300_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), allowRevert = false,
} = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const receipt = await provider.request({ method: 'eth_getTransactionReceipt', params: [hash] });
    if (receipt) {
      if (receipt.status !== '0x1' && !allowRevert) throw new Error('transaction reverted');
      return receipt;
    }
    await sleep(intervalMs);
  }
  // Code and hash kept (M16): the transaction may still be mined later, the caller can check it again.
  throw Object.assign(new Error('transaction not mined in time'), { code: 'TX_TIMEOUT', hash });
}

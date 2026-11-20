// Wallet scripts of the scenario screen, mode 'Your wallet': what the visitor does with their own wallet to play ONE
// catalog scenario on Ethereum Sepolia, as a declarative list of actions. The engine (hooks/useWalletRun.js) runs the
// next action of the list; the graph and the steps panel (level 2) then follow the visitor's escrow (subgraph), so
// their own transactions are checked against the expected steps of the scenario.
// A scenario without a script has no 'Your wallet' mode (the mode is not shown). Pure module (node --test).
//
// Actions: approve (USDC allowance for DAOEscrow), lock (lock(account, amount, account, deadline): the visitor is the
// DAO, the beneficiary and the designated signer), forge (S3, E6: the visitor sends submitProof with a proof signed by a
// throwaway key, logic/throwaway-key.js; ProofVerifier must reject it), extend (S4, E3: extendDeadline by the visitor,
// the DAO), hold (S4: no click, the old deadline passes plus one CRON period and the escrow must stay LOCKED), sign
// (EIP-712 proof), submit (submitProof), watch (the Reactive contract releases or refunds; the screen only reads).
// S5: refund (refund(uint256) by the visitor, the DAO, once the deadline has passed; a race with the CRON).
// E2, two escrows in one run: release (wait: Reactive releases the first escrow, proof mined before its deadline),
// reapprove (only if the allowance left is below 1 USDC), relock (second escrow, E2b), expire (wait: the CRON refunds
// it after its deadline), late (the visitor signs and sends a proof after the deadline: ProofAfterDeadline).
// E1 (dedicated stack, Reactive outage): record (recordVerification by the visitor, which starts the fallback delay),
// delay (wait: claimableAt is reached), claim (claimFallback by the visitor, the beneficiary).
// Durations are honest estimates shown on the home page; 'advanced' scripts (timing matters) are marked on the card.
import { t } from '../copy/en.js';
import { tryNormalizeEscrowId } from './live-scenarios.js';
import { runMinutes } from './wallet-timing.js';
import {
  E3_EXTEND_BY_S, EXTEND_FIRST_DEADLINE_S, FORGED_REFUND_DEADLINE_S, HOLD_AFTER_OLD_S, LATE_DEADLINE_S, MANUAL_REFUND_DEADLINE_S,
  RACE_DEADLINE_S, REFUND_DEADLINE_S, RELEASE_DEADLINE_S, S4_EXTEND_BY_S,
} from './wallet.js';

export const WALLET_ACTIONS = Object.freeze({
  APPROVE: 'approve', LOCK: 'lock', FORGE: 'forge', EXTEND: 'extend', HOLD: 'hold', SIGN: 'sign', SUBMIT: 'submit',
  REFUND: 'refund', RELEASE: 'release', REAPPROVE: 'reapprove', RELOCK: 'relock', EXPIRE: 'expire', LATE: 'late', WATCH: 'watch',
  RECORD: 'record', DELAY: 'delay', CLAIM: 'claim', BATCH: 'batch', STALL: 'stall', FAUCET: 'faucet', TOPUP: 'topup',
  RESYNC: 'resync',
});
const KNOWN = new Set(Object.values(WALLET_ACTIONS));
/** Actions with no button: the engine only waits (hold, release, expire, watch). */
export const WAIT_ACTIONS = Object.freeze([WALLET_ACTIONS.HOLD, WALLET_ACTIONS.RELEASE, WALLET_ACTIONS.EXPIRE, WALLET_ACTIONS.DELAY, WALLET_ACTIONS.STALL, WALLET_ACTIONS.WATCH]);
/**
 * E4: the dry path, played by the visitor in this order. A dry Reactive contract misses the EscrowTermsSet of the
 * escrow locked meanwhile, so after the top-up the visitor re-announces it (DAOEscrow.resyncTerms, contracts v2).
 */
const DRY_PATH = [WALLET_ACTIONS.STALL, WALLET_ACTIONS.FAUCET, WALLET_ACTIONS.TOPUP, WALLET_ACTIONS.RESYNC];
/** E1: the fallback path, played by the visitor in this order. */
const FALLBACK_PATH = [WALLET_ACTIONS.RECORD, WALLET_ACTIONS.DELAY, WALLET_ACTIONS.CLAIM];
/** Actions of the second escrow of a run (E2b). */
const SECOND = new Set([WALLET_ACTIONS.REAPPROVE, WALLET_ACTIONS.RELOCK, WALLET_ACTIONS.EXPIRE, WALLET_ACTIONS.LATE]);

function script({
  scenarioId, path, deadlineS, actions, minutes, forgedStep = null, waitKey = null, watchKey = null, endsBeforeClose = false,
  extendByS = null, holdS = null, holdSteps = [], heldKey = 'wallet.after.held', refundedKey = 'wallet.after.refunded', alertKey = null,
  callerSteps = [], secondDeadlineS = null, lateStep = null, race = false, advanced = false, ownFallback = false, many = null, dryStack = false,
}) {
  // The last action is the final wait (watch), or E2's late proof (the second escrow is already REFUNDED then).
  const last = actions.at(-1);
  if (!actions.every((a) => KNOWN.has(a)) || !(last === WALLET_ACTIONS.WATCH || (last === WALLET_ACTIONS.LATE && lateStep))) {
    throw new Error(`bad wallet script ${scenarioId}`);
  }
  if (actions.includes(WALLET_ACTIONS.REFUND) !== callerSteps.length > 0) throw new Error(`bad refund step ${scenarioId}`);
  if (actions.some((a) => SECOND.has(a)) !== (Number.isFinite(secondDeadlineS) && Boolean(lateStep))) throw new Error(`bad second escrow ${scenarioId}`);
  if (actions.includes(WALLET_ACTIONS.RELEASE) !== Number.isFinite(secondDeadlineS)) throw new Error(`bad release wait ${scenarioId}`);
  if (actions.includes(WALLET_ACTIONS.FORGE) !== Boolean(forgedStep)) throw new Error(`bad forged step ${scenarioId}`);
  // E5: the batch of locks replaces the single lock.
  if (actions.includes(WALLET_ACTIONS.BATCH) !== Number.isInteger(many)) throw new Error(`bad batch ${scenarioId}`);
  if (actions.includes(WALLET_ACTIONS.BATCH) && actions.includes(WALLET_ACTIONS.LOCK)) throw new Error(`lock and batch ${scenarioId}`);
  // E4: the whole dry path (stall, faucet, top-up, re-announcement, in order) or none of it.
  const dp = actions.filter((a) => DRY_PATH.includes(a));
  if (dryStack ? dp.join() !== DRY_PATH.join() : dp.length > 0) throw new Error(`bad dry path ${scenarioId}`);
  // E1: the whole fallback path (record, delay, claim, in order) or none of it.
  const fb = actions.filter((a) => FALLBACK_PATH.includes(a));
  if (ownFallback ? fb.join() !== FALLBACK_PATH.join() : fb.length > 0) throw new Error(`bad fallback path ${scenarioId}`);
  if (actions.includes(WALLET_ACTIONS.EXTEND) !== Number.isFinite(extendByS)) throw new Error(`bad extension ${scenarioId}`);
  if (actions.includes(WALLET_ACTIONS.HOLD) !== (Number.isFinite(holdS) && holdSteps.length > 0)) throw new Error(`bad hold ${scenarioId}`);
  // The check after the old deadline must come before the new one (otherwise the CRON refund could be what it sees).
  if (Number.isFinite(holdS) && !(holdS < extendByS)) throw new Error(`hold after the new deadline ${scenarioId}`);
  return Object.freeze({
    scenarioId,
    path,
    deadlineS,
    actions: Object.freeze(actions),
    // Estimated duration of the whole scenario, in minutes [min, max].
    minutes: Object.freeze(minutes),
    introKey: `wallet.script.${scenarioId}`,
    waitKey: waitKey ?? `wallet.wait.${path}`,
    // Label of the last checklist entry (the wait).
    watchKey: watchKey ?? 'wallet.step.watch',
    // Expected step of the catalog checked by the receipt of the forged attempt (type attempt_rejected), or null.
    forgedStep,
    // S3, S4: the scenario's expected end (LOCKED, funds intact) comes BEFORE the escrow closes; the CRON refund that
    // follows only returns the USDC to the visitor. heldKey: note once that end is reached; refundedKey: once refunded.
    endsBeforeClose,
    heldKey,
    refundedKey,
    // S4, E3: seconds added to the current deadline by extendDeadline (null: no extension).
    extendByS,
    // S4: seconds after the OLD deadline when the engine checks the escrow (hold), and the wait steps of the catalog
    // observed at that time (Your wallet: pending until then, never read from the final state).
    holdS,
    holdSteps: Object.freeze([...holdSteps]),
    // E3: the 'deadline soon' alert of the panel before the extension (copy key), or null.
    alertKey,
    // S5: transition steps whose caller must be the visitor (refund by the DAO itself). Checked from the visitor's
    // receipt (logic/wallet.js walletCallers), Pending until the race with the CRON is settled.
    callerSteps: Object.freeze([...callerSteps]),
    // E2: deadline of the second escrow (E2b) and its rejected step (late proof, checked from the reverted receipt).
    secondDeadlineS,
    lateStep,
    // E2 chapter 1: the panel shows the countdown and suggests submitting in the last minute (never forced).
    race,
    // Timing matters (a race with the CRON or with the deadline): a discreet 'advanced' mention on the card.
    advanced,
    // E1: the visitor plays the fallback path (recordVerification, claimFallback) as the scenario's own steps.
    ownFallback,
    // E5: number of escrows locked in one go (null: one escrow).
    many,
    // E4: played on the dry stack (its Reactive contract has no lREACT left); the visitor tops it up.
    dryStack,
    // S2, S5: the refund by the Reactive CRON is promised, so the panel says its honest delay (copy 'cron.delay').
    cronNoteKey: CRON_NOTE_SCENARIOS.has(scenarioId) ? 'cron.delay' : null,
  });
}

/** Scenarios whose wallet panel promises the refund by the CRON after the deadline. */
const CRON_NOTE_SCENARIOS = new Set(['S2', 'S5']);

/** Steps of E4 (dry stack): its duration is computed from their typical times (logic/wallet-timing.js). */
const E4_ACTIONS = Object.freeze(['approve', 'lock', 'stall', 'faucet', 'topup', 'resync', 'watch']);

/**
 * Scripts by scenario id. S1: release on proof (deadline 1 hour, the proof is submitted at once, the Reactive callback
 * releases within a couple of minutes). S2: refund by CRON (deadline REFUND_DEADLINE_S, no proof; the Reactive CRON,
 * about every 2 minutes, refunds after the deadline).
 */
export const WALLET_SCRIPTS = Object.freeze({
  S1: script({
    scenarioId: 'S1', path: 'release', deadlineS: RELEASE_DEADLINE_S, actions: ['approve', 'lock', 'sign', 'submit', 'watch'], minutes: [2, 2],
  }),
  S2: script({
    scenarioId: 'S2', path: 'refund', deadlineS: REFUND_DEADLINE_S, actions: ['approve', 'lock', 'watch'], minutes: [2, 4],
  }),
  // S3: forged proof rejected, escrow still LOCKED (expected end). Then the USDC comes back by itself: deadline
  // FORGED_REFUND_DEADLINE_S (3 min) after the lock, then the next CRON tick (about every 2 minutes). Approve + lock
  // ~1 min, the attempt within the deadline, 3 min of deadline, 0 to 2 min of CRON: about 4 to 6 minutes in all.
  S3: script({
    scenarioId: 'S3', path: 'refund', deadlineS: FORGED_REFUND_DEADLINE_S, actions: ['approve', 'lock', 'forge', 'watch'], minutes: [4, 6],
    forgedStep: 'S3.forged', waitKey: 'wallet.wait.forgedRefund', watchKey: 'wallet.step.watch.refundBack', endsBeforeClose: true,
  }),
  // E6: forged proof rejected, then the visitor's real proof is verified and Reactive releases. Approve + lock ~1 min,
  // the attempt and the real proof ~1 min, the release callback 1 to 3 minutes after the proof (as S1, which takes
  // about 2 minutes without the attempt): about 2 to 3 minutes for a visitor who clicks through.
  E6: script({
    scenarioId: 'E6', path: 'release', deadlineS: RELEASE_DEADLINE_S, actions: ['approve', 'lock', 'forge', 'sign', 'submit', 'watch'], minutes: [2, 3],
    forgedStep: 'E6.forged',
  }),
  // S4: deadline EXTEND_FIRST_DEADLINE_S (3 min) at the lock, extended at once by S4_EXTEND_BY_S (4 min). The engine
  // checks the escrow HOLD_AFTER_OLD_S (one CRON period + 30 s) after the OLD deadline: still LOCKED is the expected
  // end. Approve + lock ~0.5–1 min, 3 min of old deadline, 2.5 min of check: about 6 minutes to the end of the
  // scenario. The USDC then comes back by the CRON after the new deadline (old + 4 min, then 0 to 2 min of CRON): about
  // 8 to 10 minutes after the start. Shown: 6–10 min, up to the USDC back.
  S4: script({
    scenarioId: 'S4', path: 'refund', deadlineS: EXTEND_FIRST_DEADLINE_S, actions: ['approve', 'lock', 'extend', 'hold', 'watch'], minutes: [6, 10],
    extendByS: S4_EXTEND_BY_S, holdS: HOLD_AFTER_OLD_S, holdSteps: ['S4.oldDeadline', 'S4.newDeadline'],
    waitKey: 'wallet.wait.extended', watchKey: 'wallet.step.watch.refundBack', endsBeforeClose: true,
    heldKey: 'wallet.after.extendedHeld', refundedKey: 'wallet.after.extendedRefunded',
  }),
  // E3: deadline EXTEND_FIRST_DEADLINE_S (3 min) at the lock, so the 'deadline soon' alert is real; the visitor extends
  // it by E3_EXTEND_BY_S (10 min), signs and submits the proof, Reactive releases. Approve + lock ~1 min, extend +
  // sign + submit ~1 min, the release callback 1 to 3 minutes after the proof (as S1): about 2 to 4 minutes.
  E3: script({
    scenarioId: 'E3', path: 'release', deadlineS: EXTEND_FIRST_DEADLINE_S, actions: ['approve', 'lock', 'extend', 'sign', 'submit', 'watch'], minutes: [2, 4],
    extendByS: E3_EXTEND_BY_S, alertKey: 'wallet.alert.deadlineSoon',
  }),
  // S5: deadline MANUAL_REFUND_DEADLINE_S (60 s), then the visitor (the DAO) calls refund at once. The engine reads the
  // state just before sending: if the CRON was faster, nothing is sent and S5.refund reads Diverged (refunded by the
  // CRON, not by the DAO). Approve + lock ~0.5–1 min, 1 min of deadline, refund + block ~0.5 min: about 2 to 3 minutes.
  S5: script({
    scenarioId: 'S5', path: 'refund', deadlineS: MANUAL_REFUND_DEADLINE_S, actions: ['approve', 'lock', 'refund', 'watch'], minutes: [2, 3],
    callerSteps: ['S5.refund'], waitKey: 'wallet.wait.manualRefund', watchKey: 'wallet.step.watch.refunded', advanced: true,
  }),
  // E2, two escrows. Chapter 1: deadline RACE_DEADLINE_S (2 min), the proof mined before it, Reactive releases 1 to 3
  // minutes after the proof: about 3 to 5 minutes with approve + lock. Chapter 2 (E2b): approve again if needed + lock
  // ~0.5–1 min, deadline LATE_DEADLINE_S (1 min), CRON refund 0 to 2 minutes after it, the late proof ~0.5 min: about
  // 2.5 to 4.5 minutes. About 6 to 10 minutes in all.
  // E1, on the dedicated outage stack (logic/stacks.js): its Reactive contract was never funded, so nothing reacts.
  // Deadline 1 hour. Approve + lock + sign + submit ~1–2 min; recordVerification at once (no callback can come), then
  // the fallback delay of that stack (5 minutes), then claimFallback: about 7 to 9 minutes.
  E1: script({
    scenarioId: 'E1', path: 'release', deadlineS: RELEASE_DEADLINE_S,
    actions: ['approve', 'lock', 'sign', 'submit', 'record', 'delay', 'claim', 'watch'], minutes: [7, 9],
    ownFallback: true, watchKey: 'wallet.step.watch.claimed',
  }),
  // E5, 25 escrows (logic/wallet-batch.js): one approval, then the 25 locks in one signature (EIP-5792 batch) with a
  // 3-minute deadline, or 25 confirmations with a 15-minute deadline. The CRON refunds at most 10 per tick, so 3 ticks
  // (about every 2 minutes) after the deadline: about 6 to 10 minutes with a batch, up to about 20 one by one.
  E5: script({
    scenarioId: 'E5', path: 'refund', deadlineS: 180, actions: ['approve', 'batch', 'watch'], minutes: [6, 20],
    many: 25, waitKey: 'wallet.wait.many', watchKey: 'wallet.step.watch.many',
  }),
  // E4, on the dedicated dry stack (logic/stacks.js, logic/wallet-dry.js), only while its Reactive contract is still dry.
  // Approve + lock ~1 min, 60-second deadline, then the stall: the escrow still LOCKED STALL_AFTER_S (6 min) after the
  // deadline (logic/wallet.js), faucet (Sepolia ETH → lREACT on Lasna, 1 to 3 min), top-up on Lasna, re-announcement
  // of the escrow (resyncTerms, on Sepolia), then the CRON catches up within a tick or two (1 to 4 min). The range
  // shown is the sum of the steps' typical times (logic/wallet-timing.js runMinutes): about 8 to 15 minutes.
  E4: script({
    scenarioId: 'E4', path: 'refund', deadlineS: REFUND_DEADLINE_S,
    actions: E4_ACTIONS,
    minutes: runMinutes('E4', E4_ACTIONS), dryStack: true, waitKey: 'wallet.wait.catchup', watchKey: 'wallet.step.watch.catchup',
  }),
  E2: script({
    scenarioId: 'E2', path: 'release', deadlineS: RACE_DEADLINE_S,
    actions: ['approve', 'lock', 'sign', 'submit', 'release', 'reapprove', 'relock', 'expire', 'late'], minutes: [6, 10],
    secondDeadlineS: LATE_DEADLINE_S, lateStep: 'E2b.proof', race: true, waitKey: 'wallet.wait.race', advanced: true,
  }),
});

/** Wallet script of a scenario (id or catalog entry), or null. */
export function walletScriptFor(scenario) {
  const id = typeof scenario === 'string' ? scenario : scenario?.id;
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(WALLET_SCRIPTS, id) ? WALLET_SCRIPTS[id] : null;
}

export function hasWalletScript(scenario) {
  return walletScriptFor(scenario) !== null;
}

/** '~2 min' or '~2–4 min' (copy keys wallet.duration.*). */
export function durationLabel(walletScript) {
  if (!walletScript) return null;
  const [min, max] = walletScript.minutes;
  return min === max ? t('wallet.duration.one', { min }) : t('wallet.duration.range', { min, max });
}

function locked(s) {
  return s.escrowId !== null && s.escrowId !== undefined;
}

function lockedSecond(s) {
  return s.escrowId2 !== null && s.escrowId2 !== undefined;
}

/**
 * Whether one action of the script is done, from what the engine knows ({ allowanceOk, escrowId, forged, extended,
 * held, signature, submitted, refundBy, released1, escrowId2, refunded2, late }). forge is done once the attempt has a receipt (rejected, or accepted: then a red
 * alert); extend once extendDeadline is mined; hold once the check time after the old deadline is reached.
 */
export function actionDone(action, s) {
  switch (action) {
    case WALLET_ACTIONS.APPROVE: return locked(s) || Boolean(s.allowanceOk);
    case WALLET_ACTIONS.LOCK: return locked(s);
    case WALLET_ACTIONS.FORGE: return locked(s) && Boolean(s.forged);
    case WALLET_ACTIONS.EXTEND: return locked(s) && Boolean(s.extended);
    case WALLET_ACTIONS.HOLD: return locked(s) && Boolean(s.extended) && Boolean(s.held);
    case WALLET_ACTIONS.SIGN: return locked(s) && Boolean(s.signature);
    case WALLET_ACTIONS.SUBMIT: return locked(s) && Boolean(s.submitted);
    // S5: settled once the visitor's refund is mined, or once the CRON was faster (refundBy 'visitor' | 'cron').
    case WALLET_ACTIONS.REFUND: return locked(s) && Boolean(s.refundBy);
    // E2: the first escrow RELEASED by Reactive; the second escrow (its own approve only if the allowance left is short).
    case WALLET_ACTIONS.RELEASE: return locked(s) && Boolean(s.released1);
    case WALLET_ACTIONS.REAPPROVE: return lockedSecond(s) || (Boolean(s.released1) && Boolean(s.allowanceOk));
    case WALLET_ACTIONS.RELOCK: return lockedSecond(s);
    case WALLET_ACTIONS.EXPIRE: return lockedSecond(s) && Boolean(s.refunded2);
    case WALLET_ACTIONS.LATE: return lockedSecond(s) && Boolean(s.late);
    // E1: recordVerification mined (or the escrow VERIFIED on chain), claimableAt reached, claimFallback mined.
    case WALLET_ACTIONS.RECORD: return locked(s) && Boolean(s.submitted) && Boolean(s.recorded);
    case WALLET_ACTIONS.DELAY: return locked(s) && Boolean(s.recorded) && Boolean(s.claimReady);
    case WALLET_ACTIONS.CLAIM: return locked(s) && Boolean(s.claimed);
    // E4: the stall is seen, the visitor has lREACT on Lasna (or already topped up), the top-up is sent.
    case WALLET_ACTIONS.STALL: return locked(s) && (Boolean(s.stallSeen) || Boolean(s.toppedUp));
    case WALLET_ACTIONS.FAUCET: return locked(s) && (Boolean(s.lasnaOk) || Boolean(s.toppedUp));
    case WALLET_ACTIONS.TOPUP: return locked(s) && Boolean(s.toppedUp);
    // E4 (v2): the escrow re-announced to the Reactive contract after the top-up (or already refunded meanwhile).
    case WALLET_ACTIONS.RESYNC: return locked(s) && (Boolean(s.resynced) || Boolean(s.closed));
    // E5: the 25 escrows are locked.
    case WALLET_ACTIONS.BATCH: return Number(s.lockedMany) > 0 && Number(s.lockedMany) >= Number(s.many);
    default: return false; // watch: ends when the escrow closes on chain, never 'done' by a click
  }
}

/**
 * Next thing to do: 'connect' (no account), 'switch' (not on Ethereum Sepolia), then the first action of the script
 * not done yet ('hold': nothing to click, the engine waits); 'watch' once every click is made.
 * @param {object} walletScript entry of WALLET_SCRIPTS
 * @param {{ connected:boolean, chainOk:boolean, allowanceOk?:boolean, escrowId?:string|null, signature?:string|null, submitted?:boolean }} s
 */
export function nextWalletAction(walletScript, s) {
  if (!s.connected) return 'connect';
  if (!s.chainOk) return 'switch';
  return walletScript.actions.find((a) => !actionDone(a, s)) ?? WALLET_ACTIONS.WATCH;
}

/**
 * Checklist of the script for the panel: one entry per action, 'done', 'current' (the next one, once connected on
 * Sepolia) or 'next'; watch is 'done' when the escrow is closed on chain.
 */
export function walletChecklist(walletScript, s, { closed = false } = {}) {
  const next = nextWalletAction(walletScript, s);
  return walletScript.actions.map((action) => {
    const done = action === WALLET_ACTIONS.WATCH ? closed : actionDone(action, s);
    return Object.freeze({ action, status: done ? 'done' : action === next ? 'current' : 'next' });
  });
}

/**
 * Live plan of the visitor's escrow(s) (same shape as logic/live-scenarios.js resolveLiveEscrow), read with no end
 * bound. E2: both escrows of the run in play order (chapter 1, then E2b), as Real run reads escrows 7 and 8.
 */
export function walletRunPlan(escrowIds) {
  const list = (Array.isArray(escrowIds) ? escrowIds : [escrowIds]).filter((id) => id !== null && id !== undefined);
  const ids = list.map(tryNormalizeEscrowId);
  if (ids.length === 0 || ids.some((id) => id === null) || new Set(ids).size !== ids.length) return Object.freeze({ status: 'not-run' });
  return Object.freeze({ status: 'mapped', escrowId: ids[0], escrowIds: Object.freeze(ids), until: null });
}

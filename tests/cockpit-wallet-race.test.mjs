// Your wallet mode, S5 (manual refund, honest race with the CRON) and E2 (race against the deadline, two
// escrows in the same game): refund errors against the frozen ABI, eth_call preflight, race winner,
// caller of S5.refund read from the visitor receipt (Diverged if the CRON was faster), scripts, honest
// durations, "advanced" note, two escrows read together like Real run reads the two escrows of the replay, late proof
// E2b ticked by the reverted receipt (ProofAfterDeadline).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import {
  calls, CRON_PERIOD_S, forgedOutcome, LATE_DEADLINE_S, MANUAL_REFUND_DEADLINE_S, PROOF_ERRORS, RACE_DEADLINE_S, RACE_MARGIN_S,
  RACE_SUGGEST_LEFT_S, racePhase, REFUND_ERRORS, refundPreflight, refundWinner, revertReason, SELECTORS, STATUS, walletAttempts,
  walletCallers,
} from '../apps/web/src/logic/wallet.js';
import {
  durationLabel, hasWalletScript, nextWalletAction, walletChecklist, walletRunPlan, walletScriptFor, WAIT_ACTIONS,
} from '../apps/web/src/logic/wallet-scripts.js';
import { buildRows, COMPARISON, LIVE_STATUS } from '../apps/web/src/logic/comparison.js';
import { createLiveSource, liveObservations } from '../apps/web/src/logic/sources/live-source.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';
import { filterEventsByEscrows, resolveLiveEscrow } from '../apps/web/src/logic/live-scenarios.js';
import { cardCopy, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { COPY, t } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const abi = (name) => JSON.parse(read('packages', 'contracts', 'abi', `${name}.json`));
const ESCROW_ABI = new ethers.utils.Interface(abi('DAOEscrow'));
const VERIFIER_ABI = new ethers.utils.Interface(abi('ProofVerifier'));
const hash = (label) => ethers.utils.id(label);
const { MATCHED: M, PENDING: P, DIVERGED: D } = COMPARISON;
const statuses = (rows) => rows.map((r) => r.status);

test('refund: signature of the frozen ABI, errors AlreadyRefunded / DeadlineNotReached… with their exact selectors', () => {
  const fragment = ESCROW_ABI.getFunction('refund');
  assert.equal(fragment.format(), 'refund(uint256)');
  assert.equal(ESCROW_ABI.getSighash(fragment).slice(2), SELECTORS['refund(uint256)']);
  assert.equal(calls.refund('5'), ESCROW_ABI.encodeFunctionData('refund', [5]).toLowerCase());
  for (const [sel, name] of Object.entries(REFUND_ERRORS)) {
    const err = Object.values(ESCROW_ABI.errors).find((e) => e.name === name);
    assert.ok(err, name);
    assert.equal(ESCROW_ABI.getSighash(err).slice(2), sel, name);
  }
  // The contract refund: DAO only, after the deadline, AlreadyRefunded when the CRON went first.
  const sol = read('packages', 'contracts', 'src', 'DAOEscrow.sol');
  assert.match(sol, /function refund\(uint256 escrowId\) external \{[\s\S]*?revert NotEscrowDAO\(\);[\s\S]*?revert DeadlineNotReached\(\);[\s\S]*?revert AlreadyRefunded\(\);/);
  // The late proof: ProofAfterDeadline exists in the ProofVerifier ABI, with the cockpit selector.
  const late = Object.values(VERIFIER_ABI.errors).find((e) => e.name === 'ProofAfterDeadline');
  assert.equal(PROOF_ERRORS[VERIFIER_ABI.getSighash(late).slice(2)], 'ProofAfterDeadline');
});

test('refund preflight (eth_call right before sending) and race winner', async () => {
  const already = ESCROW_ABI.encodeErrorResult('AlreadyRefunded', []);
  const notYet = ESCROW_ABI.encodeErrorResult('DeadlineNotReached', []);
  assert.equal(revertReason({ data: already }, REFUND_ERRORS), 'AlreadyRefunded');
  const failWith = (data) => async () => { throw Object.assign(new Error('execution reverted'), { data: { originalError: { data } } }); };
  assert.deepEqual({ ...(await refundPreflight(failWith(already), {})) }, { ok: false, reason: 'AlreadyRefunded' });
  assert.deepEqual({ ...(await refundPreflight(failWith(notYet), {})) }, { ok: false, reason: 'DeadlineNotReached' });
  assert.deepEqual({ ...(await refundPreflight(async () => '0x', {})) }, { ok: true, reason: null });
  assert.deepEqual({ ...(await refundPreflight(async () => { throw new Error('hidden'); }, {})) }, { ok: false, reason: null });
  // Winner: the visitor 0x1 receipt, otherwise the CRON as soon as the escrow is REFUNDED (not sent or reverted).
  assert.equal(refundWinner({ status: 'ok', txHash: hash('r') }, STATUS.REFUNDED), 'visitor');
  assert.equal(refundWinner({ status: 'skipped', txHash: null }, STATUS.REFUNDED), 'cron');
  assert.equal(refundWinner({ status: 'reverted', txHash: hash('r'), reason: 'AlreadyRefunded' }, STATUS.REFUNDED), 'cron');
  assert.equal(refundWinner(null, STATUS.REFUNDED), 'cron', 'the CRON refunds before the click');
  assert.equal(refundWinner(null, STATUS.LOCKED), null);
  assert.deepEqual(walletCallers(['S5.refund'], null, null), []);
  assert.deepEqual(walletCallers(['S5.refund'], 'visitor', hash('mine')).map((c) => [c.step, c.caller, c.txHash]), [['S5.refund', true, hash('mine')]]);
  assert.equal(walletCallers(['S5.refund'], 'cron', hash('mine'))[0].txHash, null);
});

test('S5 script: approve, lock (60 s), refund after the deadline, ~2–3 min, advanced', () => {
  const S5 = walletScriptFor('S5');
  assert.ok(hasWalletScript('S5'));
  assert.deepEqual([...S5.actions], ['approve', 'lock', 'refund', 'watch']);
  assert.equal(MANUAL_REFUND_DEADLINE_S, 60);
  assert.equal(S5.deadlineS, 60);
  assert.deepEqual([...S5.callerSteps], ['S5.refund']);
  assert.equal(S5.advanced, true);
  // Approve + lock ~0.5–1 min, 1 min deadline, refund + block ~0.5 min.
  assert.equal(durationLabel(S5), '~2–3 min');
  assert.ok(S5.minutes[0] >= 0.5 + S5.deadlineS / 60 + 0.5);
  const base = { connected: true, chainOk: true, allowanceOk: true, escrowId: '12' };
  assert.equal(nextWalletAction(S5, base), 'refund');
  assert.equal(nextWalletAction(S5, { ...base, refundBy: 'visitor' }), 'watch');
  assert.equal(nextWalletAction(S5, { ...base, refundBy: 'cron' }), 'watch', 'race lost: nothing left to click');
  assert.deepEqual(walletChecklist(S5, { ...base, refundBy: 'cron' }, { closed: true }).map((c) => c.status), ['done', 'done', 'done', 'done']);
  assert.equal(scenarioById('S5').endState, 'REFUNDED');
});

test('E2 script: two escrows, deadlines 120 s / 60 s, late proof, ~6–10 min, advanced', () => {
  const E2 = walletScriptFor('E2');
  assert.deepEqual([...E2.actions], ['approve', 'lock', 'sign', 'submit', 'release', 'reapprove', 'relock', 'expire', 'late']);
  assert.deepEqual([...WAIT_ACTIONS], ['hold', 'release', 'expire', 'delay', 'stall', 'watch']);
  assert.equal(RACE_DEADLINE_S, 120);
  assert.equal(LATE_DEADLINE_S, 60);
  assert.equal(E2.deadlineS, RACE_DEADLINE_S);
  assert.equal(E2.secondDeadlineS, LATE_DEADLINE_S);
  assert.equal(E2.lateStep, 'E2b.proof');
  assert.equal(E2.race, true);
  assert.equal(E2.advanced, true);
  assert.equal(durationLabel(E2), '~6–10 min');
  // Upper bound: approve + lock 1 min, deadline 2 min, release ≤ 3 min; E2b: lock 0.5, deadline 1 min, CRON
  // ≤ 2 min, late proof 0.5.
  assert.ok(E2.minutes[1] >= 1 + (E2.deadlineS + 180) / 60 + 0.5 + (E2.secondDeadlineS + CRON_PERIOD_S) / 60 + 0.5);
  const base = { connected: true, chainOk: true, allowanceOk: true, escrowId: '20' };
  assert.equal(nextWalletAction(E2, base), 'sign');
  const submitted = { ...base, signature: '0x1', submitted: true };
  assert.equal(nextWalletAction(E2, submitted), 'release');
  // Released, remaining allowance sufficient: the approval of the second escrow is already done.
  assert.equal(nextWalletAction(E2, { ...submitted, released1: true }), 'relock');
  assert.equal(nextWalletAction(E2, { ...submitted, released1: true, allowanceOk: false }), 'reapprove');
  const second = { ...submitted, released1: true, allowanceOk: false, escrowId2: '21' };
  assert.equal(nextWalletAction(E2, second), 'expire');
  assert.equal(nextWalletAction(E2, { ...second, refunded2: true }), 'late');
  assert.equal(nextWalletAction(E2, { ...second, refunded2: true, late: { status: 'rejected' } }), 'watch');
  // Before the release, a sufficient allowance does not tick the approval of chapter 2.
  assert.equal(walletChecklist(E2, submitted).find((c) => c.action === 'reapprove').status, 'next');
  assert.deepEqual(walletChecklist(E2, second).map((c) => c.status), ['done', 'done', 'done', 'done', 'done', 'done', 'done', 'current', 'next']);
  for (const s of [E2, walletScriptFor('S5')]) {
    for (const a of s.actions) if (a !== 'watch') assert.ok(COPY[`wallet.step.${a}`], a);
    assert.ok(COPY[s.introKey] && COPY[s.waitKey], s.scenarioId);
  }
});

test('E2 race: countdown phases, suggestion in the last minute, never forced', () => {
  assert.equal(RACE_SUGGEST_LEFT_S, 60);
  assert.equal(RACE_MARGIN_S, 20);
  assert.equal(racePhase(1120, 1000), 'early');
  assert.equal(racePhase(1120, 1060), 'window');
  assert.equal(racePhase(1120, 1105), 'tight');
  assert.equal(racePhase(1120, 1120), 'tight', 'exactly at the deadline, still accepted (block.timestamp > deadline rejects)');
  assert.equal(racePhase(1120, 1121), 'passed');
  assert.equal(racePhase(null, 1000), null);
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  // The Submit button is only blocked once the deadline has passed (the proof would be rejected), never before.
  assert.match(panel, /script\.race && step === 'submit' && racePhase\(run\.deadline, nowS\) === 'passed'/);
  assert.match(panel, /step === 'refund' && !\(nowS > run\.deadline\)/);
});

// ---------- Expected vs Actual ----------
test('S5 in Your wallet: the refund caller comes from the receipt; faster CRON → Diverged, never Matched', () => {
  const S5 = scenarioById('S5');
  const lock = makeEvent({ name: 'FundsLocked', escrowId: '12', txHash: hash('lock'), blockTimestamp: 1000 });
  const mine = hash('my-refund');
  const refundMine = makeEvent({ name: 'FundsRefunded', escrowId: '12', txHash: mine, blockTimestamp: 1080 });
  const refundCron = makeEvent({ name: 'FundsRefunded', escrowId: '12', txHash: hash('cron-refund'), blockTimestamp: 1075 });
  const rowsOf = (events, attempts, callerSteps = ['S5.refund'], wallet = true) => buildRows(S5, {
    mode: 'live', sim: null, live: liveObservations(S5, events, { indexed: true, attempts, callerSteps }),
    liveStatus: LIVE_STATUS.RUNNING, expectedObservations: null, attemptsFromReceipts: wallet,
  });
  assert.deepEqual(statuses(rowsOf([lock], [])), [M, P, P], 'deadline read at refund, like S2');
  // The subgraph already shows FundsRefunded but the race is not decided: pending, not Matched.
  assert.deepEqual(statuses(rowsOf([lock, refundCron], [])), [M, M, P]);
  // The visitor wins: FundsRefunded from THEIR transaction → Matched, caller "visitor".
  const won = rowsOf([lock, refundMine], walletCallers(['S5.refund'], 'visitor', mine));
  assert.deepEqual(statuses(won), [M, M, M]);
  assert.equal(won[2].actualObs.caller, 'visitor');
  assert.equal(won[2].actualObs.txHash, mine);
  // The CRON wins: same event, another transaction → Diverged (the DAO did not refund itself).
  const lost = rowsOf([lock, refundCron], walletCallers(['S5.refund'], 'cron', null));
  assert.deepEqual(statuses(lost), [M, M, D]);
  assert.equal(lost[2].actualObs.caller, 'other');
  assert.equal(lost[2].actualObs.state, STATUS.REFUNDED);
  // The visitor receipt says "won" but the subgraph indexes another transaction: Diverged too.
  assert.deepEqual(statuses(rowsOf([lock, refundCron], walletCallers(['S5.refund'], 'visitor', mine))), [M, M, D]);
  // Real run (no callerSteps): unchanged, the caller is not read.
  const real = rowsOf([lock, refundCron], [], [], false);
  assert.deepEqual(statuses(real), [M, M, M]);
  assert.equal(real[2].actualObs.caller, undefined);
  assert.ok(COPY['step.caller.visitor'] && COPY['step.caller.other']);
  assert.match(COPY['wallet.refund.lost'], /The CRON was faster: .*refunded automatically/);
  assert.match(COPY['wallet.refund.lost'], /Diverged/);
});

test('E2 in Your wallet: two escrows in the same game, late proof ticked by the reverted receipt', () => {
  const E2 = scenarioById('E2');
  const ev = (name, escrowId, label, at) => makeEvent({ name, escrowId, txHash: hash(label), blockTimestamp: at });
  const ch1 = [ev('FundsLocked', '30', 'l1', 1000), ev('MilestoneVerified', '30', 'p1', 1090), ev('FundsReleased', '30', 'r1', 1200)];
  const ch2 = [ev('FundsLocked', '31', 'l2', 1300), ev('FundsRefunded', '31', 'f2', 1420)];
  const lateTx = hash('late');
  const late = walletAttempts('E2b.proof', { ...forgedOutcome({ status: '0x0', transactionHash: lateTx }, 'ProofAfterDeadline'), timestamp: 1450 }, 'ProofVerifier');
  const rowsOf = (events, attempts = []) => buildRows(E2, {
    mode: 'live', sim: null, live: liveObservations(E2, events, { indexed: true, attempts }),
    liveStatus: LIVE_STATUS.RUNNING, expectedObservations: null, attemptsFromReceipts: true,
  });
  assert.deepEqual(statuses(rowsOf(ch1.slice(0, 2))), [M, M, P, P, P, P, P]);
  assert.deepEqual(statuses(rowsOf(ch1)), [M, M, M, M, P, P, P]);
  const tick = rowsOf(ch1)[2];
  assert.equal(tick.actualObs.state, STATUS.VERIFIED, 'the CRON tick after the deadline sees VERIFIED');
  assert.deepEqual(statuses(rowsOf([...ch1, ...ch2])), [M, M, M, M, M, M, P]);
  const all = rowsOf([...ch1, ...ch2], late);
  assert.deepEqual(statuses(all), Array(7).fill(M));
  assert.equal(all[4].actualObs.escrowId, '31');
  assert.equal(all[6].actualObs.state, STATUS.REFUNDED);
  assert.equal(all[6].actualObs.reason, 'ProofAfterDeadline');
  assert.equal(all[6].actualObs.txHash, lateTx);
  // Another reason (e.g. invalid signature) is not this step.
  const wrong = walletAttempts('E2b.proof', { ...forgedOutcome({ status: '0x0', transactionHash: lateTx }, 'InvalidSignature'), timestamp: 1450 }, 'ProofVerifier');
  assert.equal(statuses(rowsOf([...ch1, ...ch2], wrong))[6], D);
  // Race lost in chapter 1 (refunded before the proof): the release is never ticked.
  assert.deepEqual(statuses(rowsOf([ch1[0], ev('FundsRefunded', '30', 'f1', 1180)])).slice(0, 4), [M, P, P, P]);
});

test('E2: the Live plan follows the two escrows of the visitor, like Real run reads the two escrows of the replay', async () => {
  assert.deepEqual({ ...walletRunPlan(['30', '31']), escrowIds: [...walletRunPlan(['30', '31']).escrowIds] }, {
    status: 'mapped', escrowId: '30', escrowIds: ['30', '31'], until: null,
  });
  assert.deepEqual([...walletRunPlan('30').escrowIds], ['30']);
  assert.equal(walletRunPlan(['30', '30']).status, 'not-run');
  assert.equal(walletRunPlan([]).status, 'not-run');
  // Escrows of the latest replay (they change on every campaign): two escrows, read together.
  const mapping = JSON.parse(read('config', 'live-scenarios.json'));
  const real = resolveLiveEscrow('E2', mapping);
  assert.deepEqual([...real.escrowIds], mapping.E2.escrows.map(String));
  assert.equal(real.escrowIds.length, 2);
  // Same mechanism: one id_in query and an exact filter on the two escrows.
  const plan = walletRunPlan(['30', '31']);
  let body = null;
  const source = createLiveSource({
    url: '/graphql', escrowId: plan.escrowId, escrowIds: plan.escrowIds, until: plan.until, visibility: null,
    fetch: async (_url, init) => { body = JSON.parse(init.body); return { ok: true, json: async () => ({ data: { escrows: [] } }) }; },
  });
  await source.start(() => {}, () => {});
  source.stop();
  assert.match(body.query, /id_in: \["30", "31"\]/);
  const events = [{ escrowId: '30', blockTimestamp: 1 }, { escrowId: '31', blockTimestamp: 2 }, { escrowId: '3', blockTimestamp: 3 }];
  assert.deepEqual(filterEventsByEscrows(events, plan.escrowIds).map((e) => e.escrowId), ['30', '31']);
});

test('engine, panel, screen and cards: CRON race, second escrow, late proof, advanced note', () => {
  const hook = read('apps', 'web', 'src', 'hooks', 'useWalletRun.js');
  // S5: state read again then eth_call right before sending; nothing is sent if the CRON already refunded.
  assert.match(hook, /const read = await readEscrow\(run\.escrowId\);\s*apply\(read\);\s*if \(read\.code === STATE\.REFUNDED\)/);
  assert.match(hook, /const pre = await refundPreflight\(request, \{ from: account, to: ESCROW, data \}\);/);
  assert.ok(hook.indexOf('refundPreflight(request') < hook.indexOf("send(ESCROW, data, 'refund', { allowRevert: true })"));
  assert.match(hook, /walletCallers\(callerSteps, refundBy, refundTx\)/);
  // The "Refund manually" fallback does not duplicate the S5 button.
  assert.match(hook, /script\?\.callerSteps\?\.length \? \{ \.\.\.fallbackRaw, refund: false \}/);
  // E2: second escrow, late proof signed by the visitor, explicit gas, accepted 0x0 receipt.
  // Third version (SignerIsPayer): Who approves is the run's stand-in key, never the visitor (adapted 21/11).
  assert.match(hook, /calls\.lock\(account, TRY_AMOUNT, approver\.address, deadline\), 'lock', \{ value: await lockFee\(\) \}\);[\s\S]*second: \{ escrowId: id, deadline \}/);
  assert.match(hook, /send\(VERIFIER, data, 'lateProof', \{ gas: REVERT_GAS, allowRevert: true \}\)/);
  assert.match(hook, /walletAttempts\(lateStep, run\.late, 'ProofVerifier'\)/);
  assert.match(hook, /const followedId = run\.second\?\.escrowId \?\? run\.many\.at\(-1\) \?\? run\.escrowId;/);
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /walletRunPlan\(walletEscrowKey\.split\(','\)\)/);
  assert.match(screen, /callerSteps: callerRef\.current/);
  // A run read again from the list (wallet history) is not the run in play: only the run in play closes the panel.
  assert.match(screen, /const walletClosed = inWallet && !reviewRun && wallet\.closed;/);
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /refund: 'wallet\.step\.refund'/);
  assert.match(panel, /late: 'wallet\.step\.late'/);
  assert.match(panel, /<RefundResult refund=\{run\.refund\} refundBy=\{refundBy\} \/>/);
  assert.match(panel, /t\('wallet\.late\.accepted'\)/);
  assert.ok(COPY['wallet.tx.lateProof']);
  const card = read('apps', 'web', 'src', 'components', 'ScenarioCard.jsx');
  assert.match(card, /\{walletScript\?\.advanced && <span className="lp-card-advanced"/);
  assert.match(read('apps', 'web', 'src', 'launchpad.css'), /\.lp-card-advanced \{/);
  for (const [id, duration] of [['S5', '~2–3 min'], ['E2', '~6–10 min']]) {
    assert.equal(durationLabel(walletScriptFor(id)), duration);
    assert.equal(t('picker.card.tryWallet.ariaAdvanced', { id }), `Test scenario ${id} with your wallet, advanced (timing matters)`);
    assert.doesNotMatch(card, /lp-card-duration/);
    assert.equal(scenarioById(id).live, true, `${id} keeps Real run`);
    assert.ok(scenarioById(id).fixture, `${id} keeps Simulate`);
    assert.ok(cardCopy(scenarioById(id)).name);
  }
  // The other scripts are not "advanced".
  for (const id of ['S1', 'S2', 'S3', 'S4', 'E3', 'E6']) assert.equal(walletScriptFor(id).advanced, false, id);
});

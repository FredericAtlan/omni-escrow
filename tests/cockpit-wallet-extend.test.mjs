// Your wallet mode, S4 (extension: the old deadline passes, the escrow stays LOCKED) and E3 ("deadline
// soon" alert, extension, proof, release): extendDeadline selector against the frozen ABI, honest scripts and durations,
// DeadlineExtended indexed by the subgraph and read by the cockpit, S4 checkpoint after the old deadline
// (read at its time, never from the CRON refund that follows), cards with "Test with your wallet".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import {
  calls, CRON_PERIOD_S, E3_EXTEND_BY_S, encodeUint64, EXTEND_FIRST_DEADLINE_S, extendedDeadline, formatClock, formatLeft,
  HOLD_AFTER_OLD_S, holdCheckAt, S4_EXTEND_BY_S, SELECTORS, STATUS, walletCheckpoints,
} from '../apps/web/src/logic/wallet.js';
import {
  durationLabel, hasWalletScript, nextWalletAction, walletChecklist, walletScriptFor, WAIT_ACTIONS,
} from '../apps/web/src/logic/wallet-scripts.js';
import { buildRows, COMPARISON, LIVE_STATUS, observeSteps } from '../apps/web/src/logic/comparison.js';
import { escrowToEvents, liveObservations } from '../apps/web/src/logic/sources/live-source.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';
import { cockpitQuery } from '../apps/web/src/logic/queries.js';
import { scenarioById, STEP_TYPES } from '../apps/web/src/logic/scenarios.js';
import { COPY, t } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const abi = (name) => JSON.parse(read('packages', 'contracts', 'abi', `${name}.json`));
const ESCROW_ABI = new ethers.utils.Interface(abi('DAOEscrow'));
const VERIFIER_ABI = new ethers.utils.Interface(abi('ProofVerifier'));
const ERC20 = new ethers.utils.Interface([
  'function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)',
]);
const hash = (label) => ethers.utils.id(label);

test('extendDeadline: selector of the frozen DAOEscrow ABI, calldata identical to ethers, bounded uint64', () => {
  const fragment = ESCROW_ABI.getFunction('extendDeadline');
  assert.equal(fragment.format(), 'extendDeadline(uint256,uint64)');
  assert.equal(ESCROW_ABI.getSighash(fragment).slice(2), SELECTORS['extendDeadline(uint256,uint64)']);
  assert.equal(calls.extendDeadline('42', 1_800_000_000), ESCROW_ABI.encodeFunctionData('extendDeadline', [42, 1_800_000_000]).toLowerCase());
  assert.throws(() => encodeUint64(2n ** 64n), RangeError);
  assert.throws(() => encodeUint64(-1), RangeError);
  // Each cockpit selector exists in an ABI (DAOEscrow, ProofVerifier or ERC-20), with this exact selector.
  for (const [sig, sel] of Object.entries(SELECTORS)) {
    const owner = [ESCROW_ABI, VERIFIER_ABI, ERC20].find((i) => { try { return Boolean(i.getFunction(sig)); } catch { return false; } });
    assert.ok(owner, sig);
    assert.equal(owner.getSighash(sig).slice(2), sel, sig);
  }
});

test('DeadlineExtended: indexed by the subgraph (handler, entity) and read by the cockpit (query, typed event)', () => {
  assert.match(read('packages', 'subgraph', 'subgraph.yaml'), /event: DeadlineExtended\(indexed uint256,uint64,uint64\)\s+handler: handleDeadlineExtended/);
  assert.match(read('packages', 'subgraph', 'schema.graphql'), /deadlineExtensions: \[DeadlineExtension!\]! @derivedFrom\(field: "escrow"\)/);
  assert.match(cockpitQuery(5, { escrowId: '4' }), /deadlineExtensions \{ id oldDeadline newDeadline txHash timestamp \}/);
  const events = escrowToEvents({
    id: '4', escrowId: '4', lockTxHash: hash('l'), lockedAt: '1000',
    deadlineExtensions: [{ id: 'x', oldDeadline: '1180', newDeadline: '1420', txHash: hash('e'), timestamp: '1030' }],
  });
  assert.deepEqual(events.map((e) => e.name), ['FundsLocked', 'DeadlineExtended']);
  assert.equal(events[1].args.newDeadline, '1420');
  assert.ok(ESCROW_ABI.getEvent('DeadlineExtended'));
});

test('S4 and E3 scripts: actions, short deadlines, extensions, check before the new deadline, honest durations', () => {
  const S4 = walletScriptFor('S4');
  const E3 = walletScriptFor('E3');
  assert.ok(hasWalletScript('S4') && hasWalletScript('E3'));
  assert.deepEqual([...S4.actions], ['approve', 'lock', 'extend', 'hold', 'watch']);
  assert.deepEqual([...E3.actions], ['approve', 'lock', 'extend', 'sign', 'submit', 'watch']);
  assert.deepEqual([...WAIT_ACTIONS], ['hold', 'release', 'expire', 'delay', 'stall', 'watch']);
  assert.equal(EXTEND_FIRST_DEADLINE_S, 180);
  assert.equal(S4.deadlineS, 180);
  assert.equal(E3.deadlineS, 180);
  assert.equal(S4.extendByS, S4_EXTEND_BY_S);
  assert.equal(E3.extendByS, E3_EXTEND_BY_S);
  assert.ok(S4_EXTEND_BY_S >= 240 && S4_EXTEND_BY_S <= 300, 'old + 4 to 5 min');
  // The check happens one CRON period (plus a margin) after the old deadline, and BEFORE the new one.
  assert.equal(HOLD_AFTER_OLD_S, CRON_PERIOD_S + 30);
  assert.ok(S4.holdS > CRON_PERIOD_S && S4.holdS < S4.extendByS);
  assert.deepEqual([...S4.holdSteps], ['S4.oldDeadline', 'S4.newDeadline']);
  for (const id of S4.holdSteps) assert.equal(scenarioById('S4').steps.find((s) => s.id === id).type, STEP_TYPES.WAIT);
  // S4: approve + lock ~0.5–1 min, 3 min deadline, 2.5 min check (≈ 6 min); USDC returned after the
  // new deadline (+4 min) and the CRON tick (0 to 2 min): ≈ 8 to 10 min. E3: like E6 (one more transaction).
  assert.equal(durationLabel(S4), '~6–10 min');
  assert.equal(durationLabel(E3), '~2–4 min');
  assert.ok(S4.minutes[0] >= 0.5 + (S4.deadlineS + S4.holdS) / 60);
  assert.ok(S4.minutes[1] >= 1 + (S4.deadlineS + S4.extendByS + CRON_PERIOD_S) / 60);
  assert.equal(S4.endsBeforeClose, true);
  assert.equal(E3.endsBeforeClose, false);
  assert.equal(scenarioById('S4').endState, 'LOCKED');
  assert.equal(scenarioById('E3').endState, 'RELEASED');
  assert.equal(E3.alertKey, 'wallet.alert.deadlineSoon');
  for (const s of [S4, E3]) {
    for (const key of [s.introKey, s.waitKey, s.watchKey, s.heldKey, s.refundedKey]) assert.ok(COPY[key], key);
    for (const a of s.actions) if (a !== 'watch') assert.ok(COPY[`wallet.step.${a}`], a);
  }
  // Honest copy: S4 says the scenario ends LOCKED and that the CRON refund comes after.
  assert.match(COPY['wallet.script.S4'], /must still be LOCKED/);
  assert.match(COPY['wallet.script.S4'], /past the new deadline, the Reactive CRON refunds you/);
  assert.match(COPY['wallet.after.extendedRefunded'], /after the scenario/);
  // Order of the actions.
  const base = { connected: true, chainOk: true, allowanceOk: true, escrowId: '9' };
  assert.equal(nextWalletAction(S4, base), 'extend');
  assert.equal(nextWalletAction(S4, { ...base, extended: true }), 'hold');
  assert.equal(nextWalletAction(S4, { ...base, extended: true, held: true }), 'watch');
  assert.equal(nextWalletAction(S4, { ...base, held: true }), 'extend', 'no check without an extension');
  assert.equal(nextWalletAction(S4, { ...base, escrowId: null, extended: true }), 'lock');
  assert.deepEqual(walletChecklist(S4, { ...base, extended: true }).map((c) => c.status), ['done', 'done', 'done', 'current', 'next']);
  assert.equal(nextWalletAction(E3, base), 'extend');
  assert.equal(nextWalletAction(E3, { ...base, extended: true }), 'sign');
  assert.equal(nextWalletAction(E3, { ...base, extended: true, signature: '0x1' }), 'submit');
  assert.equal(nextWalletAction(E3, { ...base, extended: true, signature: '0x1', submitted: true }), 'watch');
});

test('deadlines: new deadline always in the future, S4 check time, checkpoints only once the time has passed', () => {
  assert.equal(extendedDeadline(1180, 240, 1050), 1420);
  assert.equal(extendedDeadline(1180, 240, 1300), 1540, 'clicked after the deadline: counted from now');
  assert.equal(holdCheckAt(1180), 1180 + HOLD_AFTER_OLD_S);
  assert.equal(holdCheckAt(null), null);
  assert.deepEqual(walletCheckpoints(['S4.oldDeadline'], 1330, 1329), []);
  const cps = walletCheckpoints(['S4.oldDeadline', 'S4.newDeadline'], 1330, 1330);
  assert.deepEqual(cps.map((c) => [c.step, c.timestamp, c.checkpoint, c.txHash]), [['S4.oldDeadline', 1330, true, null], ['S4.newDeadline', 1330, true, null]]);
  assert.deepEqual(walletCheckpoints([], 1330, 2000), []);
  assert.equal(formatClock(0), '00:00:00 UTC');
  assert.equal(formatLeft(1180, 1055), '2 min 05 s');
  assert.equal(formatLeft(1180, 1140), '40 s');
  assert.equal(formatLeft(1180, 1200), '0 s');
});

// ---------- Expected vs Actual ----------
const ID = '77';
const lockEv = makeEvent({ name: 'FundsLocked', escrowId: ID, txHash: hash('lock'), blockTimestamp: 1000 });
const extendEv = makeEvent({
  name: 'DeadlineExtended', escrowId: ID, txHash: hash('extend'), blockTimestamp: 1030, args: { oldDeadline: '1180', newDeadline: '1420' },
});
const proofEv = makeEvent({ name: 'MilestoneVerified', escrowId: ID, txHash: hash('proof'), blockTimestamp: 1060 });
const releaseEv = makeEvent({ name: 'FundsReleased', escrowId: ID, txHash: hash('release'), blockTimestamp: 1150 });
const refundAfter = makeEvent({ name: 'FundsRefunded', escrowId: ID, txHash: hash('refund'), blockTimestamp: 1500 });
const refundEarly = makeEvent({ name: 'FundsRefunded', escrowId: ID, txHash: hash('refund-early'), blockTimestamp: 1200 });
const S4_HELD = ['S4.oldDeadline', 'S4.newDeadline'];
const checkAt = holdCheckAt(1180);
const rowsOf = (scenario, events, { attempts = [], held = [], wallet = true } = {}) => buildRows(scenario, {
  mode: 'live', sim: null, live: liveObservations(scenario, events, { indexed: true, attempts, held }),
  liveStatus: LIVE_STATUS.RUNNING, expectedObservations: null, attemptsFromReceipts: wallet,
});
const statuses = (rows) => rows.map((r) => r.status);
const { MATCHED: M, PENDING: P, DIVERGED: D } = COMPARISON;

test('S4 in Your wallet: DeadlineExtended ticked from the subgraph, waits in progress until the check, LOCKED even after the refund', () => {
  const S4 = scenarioById('S4');
  assert.deepEqual(statuses(rowsOf(S4, [lockEv], { held: S4_HELD })), [M, P, P, P]);
  // Extension indexed: ticked; the old deadline has not passed yet → the waits stay in progress.
  const extended = rowsOf(S4, [lockEv, extendEv], { held: S4_HELD });
  assert.deepEqual(statuses(extended), [M, M, P, P]);
  assert.equal(extended[1].actualObs.txHash, hash('extend'));
  assert.equal(extended[1].actualObs.args.newDeadline, '1420');
  // Check time reached (one CRON period after the old deadline): the waits are read at that time.
  const cps = walletCheckpoints(S4_HELD, checkAt, checkAt);
  const checked = rowsOf(S4, [lockEv, extendEv], { attempts: cps, held: S4_HELD });
  assert.deepEqual(statuses(checked), [M, M, M, M]);
  assert.equal(checked[2].actualObs.state, STATUS.LOCKED);
  assert.equal(checked[2].actualObs.rejected, false);
  assert.equal(checked[2].actualObs.timestamp, checkAt);
  // The CRON refunds after the new deadline: the step keeps the state seen at the check (LOCKED), not the final state.
  const later = rowsOf(S4, [lockEv, extendEv, refundAfter], { attempts: cps, held: S4_HELD });
  assert.deepEqual(statuses(later), [M, M, M, M]);
  assert.equal(later[3].actualObs.state, STATUS.LOCKED);
  // Refunded BEFORE the check (the extension would not have counted): Diverged, never Matched.
  assert.deepEqual(statuses(rowsOf(S4, [lockEv, extendEv, refundEarly], { attempts: cps, held: S4_HELD })), [M, M, D, D]);
  // Without an extension: nothing is ticked beyond the lock.
  assert.deepEqual(statuses(rowsOf(S4, [lockEv], { attempts: cps, held: S4_HELD })), [M, P, P, P]);
  // Real run (no held): behaviour unchanged, the waits are read at the end of the events.
  assert.deepEqual(statuses(rowsOf(S4, [lockEv, extendEv], { wallet: false })), [M, M, M, M]);
  // A checkpoint never ticks a rejected attempt (S3), and an attempt never ticks a wait.
  const s3 = scenarioById('S3');
  const obs = observeSteps(s3.steps, [{ ...lockEv, timestamp: 1000 }], { confirmed: true, attempts: walletCheckpoints(['S3.forged'], 1100, 1100) });
  assert.equal(obs['S3.forged'].rejected, false);
});

test('E3 in Your wallet: lock, alert in progress until the extension, DeadlineExtended, proof, release → all Matched', () => {
  const E3 = scenarioById('E3');
  assert.deepEqual(E3.steps.map((s) => s.id), ['E3.lock', 'E3.alert', 'E3.extend', 'E3.proof', 'E3.release']);
  assert.deepEqual(statuses(rowsOf(E3, [lockEv])), [M, P, P, P, P]);
  assert.deepEqual(statuses(rowsOf(E3, [lockEv, extendEv])), [M, M, M, P, P]);
  const all = rowsOf(E3, [lockEv, extendEv, proofEv, releaseEv]);
  assert.deepEqual(statuses(all), Array(5).fill(M));
  assert.equal(all[1].actualObs.state, STATUS.LOCKED, 'alert read before the extension: LOCKED');
});

test('panel and engine: "deadline soon" alert (E3), extend button, S4 check without a button, extendDeadline call', () => {
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /extend: 'wallet\.step\.extend'/);
  assert.match(panel, /script\.alertKey && run\.escrowId !== null && !run\.extended && !closed/);
  assert.match(panel, /t\(script\.heldKey/);
  assert.doesNotMatch(panel, /hold: 'wallet\.step/, 'the S4 check has no button');
  const hook = read('apps', 'web', 'src', 'hooks', 'useWalletRun.js');
  assert.match(hook, /calls\.extendDeadline\(run\.escrowId, newDeadline\)/);
  assert.match(hook, /walletCheckpoints\(holdSteps, checkAt, checkAt\)/);
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /held: heldRef\.current/);
  assert.match(screen, /wallet\.step === 'hold' \? t\('wallet\.status\.hold'\)/);
  assert.equal(
    t('wallet.alert.deadlineSoon', { id: '9', time: '12:03:00 UTC', left: '2 min 05 s' }),
    'Deadline soon: escrow #9 expires at 12:03:00 UTC (in 2 min 05 s). Without an extension, the Reactive CRON refunds it and the trade is not paid. Extend it now.',
  );
  assert.ok(COPY['wallet.tx.extendDeadline']);
});

test('S4 and E3 cards: "Test with your wallet" without a duration (it is in the panel), Simulate and Real run fallbacks kept', () => {
  for (const [id, duration] of [['S4', '~6–10 min'], ['E3', '~2–4 min']]) {
    const s = walletScriptFor(id);
    assert.equal(durationLabel(s), duration);
    assert.equal(t('picker.card.tryWallet.aria', { id }), `Test scenario ${id} with your wallet`);
    assert.equal(scenarioById(id).live, true, `${id} keeps Real run`);
    assert.ok(scenarioById(id).fixture, `${id} keeps Simulate`);
  }
});

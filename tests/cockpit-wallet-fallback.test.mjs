// Your wallet mode (formerly #/try): manual recovery when the reactive loop does not respond (refund, recordVerification + claimFallback),
// help after N minutes, subgraph stops at closing. Encoding checked against ethers and the frozen ABI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import {
  calls, fallbackActions, formatUtc, isClosingEvent, isStalled, SELECTORS, STALL_AFTER_S, STATUS,
} from '../apps/web/src/logic/wallet.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { hasCopy } from '../apps/web/src/copy/en.js';

const abi = (name) => JSON.parse(readFileSync(join(ROOT, 'packages', 'contracts', 'abi', `${name}.json`), 'utf8'));
const ESCROW = new ethers.utils.Interface(abi('DAOEscrow'));
const VERIFIER = new ethers.utils.Interface(abi('ProofVerifier'));
const ME = ethers.Wallet.createRandom().address;
const OTHER = ethers.Wallet.createRandom().address;

test('recovery: functions present in the frozen ABI, calldata identical to ethers', () => {
  for (const sig of ['refund(uint256)', 'recordVerification(uint256)', 'claimFallback(uint256)', 'claimableAt(uint256)']) {
    assert.ok(ESCROW.getFunction(sig), sig);
    assert.equal(SELECTORS[sig], ethers.utils.id(sig).slice(2, 10), sig);
  }
  assert.ok(VERIFIER.getFunction('isVerified(uint256)'));
  assert.equal(ESCROW.getFunction('claimableAt(uint256)').outputs[0].type, 'uint64');
  assert.equal(VERIFIER.getFunction('isVerified(uint256)').outputs[0].type, 'bool');
  for (const name of ['refund', 'recordVerification', 'claimFallback', 'claimableAt']) {
    assert.equal(calls[name](42), ESCROW.encodeFunctionData(name, [42]).toLowerCase(), name);
  }
  assert.equal(calls.isVerified(42), VERIFIER.encodeFunctionData('isVerified', [42]).toLowerCase());
});

test('recovery: state codes identical to escrow-states.js', () => {
  assert.deepEqual({ ...STATUS }, { LOCKED: STATE.LOCKED, RELEASED: STATE.RELEASED, REFUNDED: STATE.REFUNDED, VERIFIED: STATE.VERIFIED });
});

const base = { account: ME, dao: ME, beneficiary: ME, deadline: 1000, claimableAt: null };

test('"Refund manually": LOCKED, deadline passed (strictly), no verified proof, caller = DAO', () => {
  const ok = { ...base, onchain: STATUS.LOCKED, verified: false, nowS: 1001 };
  assert.equal(fallbackActions(ok).refund, true);
  assert.equal(fallbackActions({ ...ok, nowS: 1000 }).refund, false, 'block.timestamp <= deadline: DeadlineNotReached');
  assert.equal(fallbackActions({ ...ok, verified: true }).refund, false, 'MilestoneAlreadyVerified');
  assert.equal(fallbackActions({ ...ok, verified: null }).refund, false, 'proof not read yet');
  for (const onchain of [STATUS.VERIFIED, STATUS.RELEASED, STATUS.REFUNDED, null]) {
    assert.equal(fallbackActions({ ...ok, onchain }).refund, false, `state ${onchain}`);
  }
  assert.equal(fallbackActions({ ...ok, account: OTHER }).refund, false, 'NotEscrowDAO');
  assert.equal(fallbackActions({ ...ok, account: ME.toLowerCase() }).refund, true, 'case-insensitive address');
  assert.equal(fallbackActions({ ...ok, deadline: null }).refund, false);
  assert.equal(fallbackActions(ok).claim, false, 'no claim without a proof');
});

test('"Claim fallback": verified proof, escrow not closed, caller = beneficiary; recordVerification then claimableAt', () => {
  const locked = { ...base, onchain: STATUS.LOCKED, verified: true, nowS: 500 };
  assert.deepEqual(fallbackActions(locked), { refund: false, claim: true, needsRecord: true, claimReady: false });
  const verified = { ...locked, onchain: STATUS.VERIFIED, claimableAt: 90_000 };
  assert.deepEqual(fallbackActions(verified), { refund: false, claim: true, needsRecord: false, claimReady: false });
  assert.equal(fallbackActions({ ...verified, nowS: 89_999 }).claimReady, false, 'FallbackDelayNotElapsed');
  assert.equal(fallbackActions({ ...verified, nowS: 90_000 }).claimReady, true, 'block.timestamp >= claimableAt');
  assert.equal(fallbackActions({ ...verified, claimableAt: 0, nowS: 90_000 }).claimReady, false, '0 = non VERIFIED');
  for (const onchain of [STATUS.RELEASED, STATUS.REFUNDED]) {
    assert.equal(fallbackActions({ ...verified, onchain }).claim, false, `closed (${onchain})`);
  }
  assert.equal(fallbackActions({ ...verified, verified: false }).claim, false);
  assert.equal(fallbackActions({ ...verified, beneficiary: OTHER }).claim, false, 'NotBeneficiary: button hidden');
  assert.equal(fallbackActions({ ...verified, beneficiary: OTHER }).claimReady, false);
});

test('help after N minutes: since submitProof or the deadline (the earlier), never once closed', () => {
  assert.equal(STALL_AFTER_S, 360);
  assert.equal(isStalled({ closed: false, submittedAt: null, deadline: null, nowS: 10_000 }), false);
  assert.equal(isStalled({ closed: false, submittedAt: 100, deadline: 3700, nowS: 459 }), false);
  assert.equal(isStalled({ closed: false, submittedAt: 100, deadline: 3700, nowS: 460 }), true);
  assert.equal(isStalled({ closed: false, submittedAt: null, deadline: 180, nowS: 539 }), false, 'refund: since the deadline');
  assert.equal(isStalled({ closed: false, submittedAt: null, deadline: 180, nowS: 540 }), true);
  assert.equal(isStalled({ closed: true, submittedAt: 100, deadline: 180, nowS: 10_000 }), false);
});

test('subgraph: stops on the closing event; readable UTC time; texts in copy/en.js', () => {
  assert.equal(isClosingEvent('FundsReleased'), true);
  assert.equal(isClosingEvent('FundsRefunded'), true);
  for (const name of ['FundsLocked', 'MilestoneVerified', 'EscrowVerified', 'FallbackClaimed', 'DeadlineExtended']) {
    assert.equal(isClosingEvent(name), false, name);
  }
  assert.equal(formatUtc(1_700_000_000), '2023-11-14 22:13 UTC');
  for (const key of [
    'wallet.stalled', 'wallet.fallback.refund', 'wallet.fallback.refundNote', 'wallet.fallback.claim',
    'wallet.fallback.recordNote', 'wallet.fallback.claimAt', 'wallet.fallback.claimNow',
    'wallet.tx.approve', 'wallet.tx.lock', 'wallet.tx.submitProof', 'wallet.tx.refund', 'wallet.tx.recordVerification',
    'wallet.tx.claimFallback', 'live.error.quota',
  ]) assert.ok(hasCopy(key), key);
  // Each transaction label sent by the Your wallet engine has its key (t() throws on an unknown key).
  const screen = readFileSync(join(ROOT, 'apps', 'web', 'src', 'hooks', 'useWalletRun.js'), 'utf8');
  assert.ok([...screen.matchAll(/send\([^;]*?, '([A-Za-z]+)'\)/g)].length >= 6, 'the six transactions of the engine');
  for (const [, label] of screen.matchAll(/send\([^;]*?, '([A-Za-z]+)'\)/g)) assert.ok(hasCopy(`wallet.tx.${label}`), label);
});

test('recovery actions do not show during the normal wait (stalled false)', () => {
  const base = { onchain: STATUS.LOCKED, deadline: 100, verified: false, claimableAt: 0, nowS: 200, account: '0xA', dao: '0xa', beneficiary: '0xa' };
  assert.equal(fallbackActions({ ...base, stalled: false }).refund, false);
  assert.equal(fallbackActions({ ...base, stalled: true }).refund, true);
  assert.equal(fallbackActions({ ...base, verified: true, stalled: false }).claim, false);
});

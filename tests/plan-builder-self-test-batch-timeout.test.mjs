// Audit fixes M15 and M16 of 'Plan your own'.
// M15: a visitor with a single wallet can tick 'Test alone' (setSelfTest) and lock a plan where they are the trade and
// Who approves; without it, TRADE_IS_APPROVER still applies and its message points to that choice.
// M16: a batch still pending when the polls run out keeps its id (and any transaction hash already given) in a
// BATCH_TIMEOUT error; resumePlanLock polls the same id again, sends nothing, and returns the tracking hash.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import {
  addStep, buildLockCalls, emptyPlan, planFromHash, setSelfTest, updateStep, validateField, validatePlan,
} from '../apps/web/src/logic/plan-builder.js';
import { lockPlanFlow, resumePlanLock } from '../apps/web/src/logic/plan-wallet.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const ESC = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'DAOEscrow.json')));
const DEC = JSON.parse(read('config', 'token.json')).decimals;
const NOW = Math.floor(Date.now() / 1000);
const sleep = async () => {};

/** A plan typed by a visitor alone: their own address as Who approves and as every trade. */
function alonePlan(me, approver = me) {
  let p = { ...emptyPlan(), approver, name: 'Garden' };
  p = addStep(p);
  [['Fence', '0.4'], ['Lawn', '0.6']].forEach(([label, amount], i) => {
    p = updateStep(updateStep(updateStep(p, i, 'label', label), i, 'amount', amount), i, 'trade', me);
  });
  return p;
}

test('M15: alone with one wallet, "Test alone" lets the plan through; the guard stays on without it', () => {
  const me = ethers.Wallet.createRandom().address;
  const plan = alonePlan(me);
  const codes = (p) => validatePlan(p, { decimals: DEC, nowSec: NOW }).errors.map((e) => e.code);
  assert.deepEqual(codes(plan), ['TRADE_IS_APPROVER', 'TRADE_IS_APPROVER'], 'guard on by default');
  assert.match(COPY['builder.error.TRADE_IS_APPROVER'], /Test alone/, 'the refusal names the way out');
  const alone = setSelfTest(plan, true, me);
  assert.equal(alone.selfTest, true);
  assert.deepEqual(codes(alone), [], 'a self-test plan is valid');
  assert.equal(validateField('trade', me, { approver: me, selfTest: alone.selfTest }), null);
  const calls = buildLockCalls(alone, { escrowAddress: ethers.Wallet.createRandom().address, tokenAddress: ethers.Wallet.createRandom().address, decimals: DEC, nowSec: NOW });
  assert.equal(calls.length, 3, 'approve + one lock per step');
  // Off again: the guard is back, the typed addresses stay.
  const back = setSelfTest(alone, false, me);
  assert.equal(back.selfTest, false);
  assert.deepEqual(codes(back), ['TRADE_IS_APPROVER', 'TRADE_IS_APPROVER']);
  // On: empty trade fields take the visitor's address, typed ones are kept.
  const other = ethers.Wallet.createRandom().address;
  const mixed = updateStep(updateStep(alonePlan(me), 0, 'trade', ''), 1, 'trade', other);
  const filled = setSelfTest(mixed, true, me);
  assert.deepEqual(filled.steps.map((s) => s.trade), [me, other]);
  // A distinct trade is fine with or without it.
  assert.deepEqual(codes(updateStep(updateStep(plan, 0, 'trade', other), 1, 'trade', other)), []);
});

test('M15: the form offers the "Test alone" checkbox outside the presets, with its English label', () => {
  const src = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(src, /!plan\.preset && \([\s\S]*?type="checkbox" checked=\{Boolean\(plan\.selfTest\)\} onChange=\{onSelfTest\}/);
  assert.match(src, /setSelfTest\(plan, ev\.target\.checked, account\)/);
  assert.match(COPY['builder.selfTest'], /^Test alone: /);
  assert.doesNotMatch(COPY['builder.selfTest'], /DAO|beneficiar|signer/i);
});

/** Wallet that batches; the batch stays pending for `pendingPolls` status reads, then is confirmed with its receipts. */
function batchWallet({ me, escrow, pendingPolls, pendingTx = null }) {
  const log = [];
  let reads = 0;
  let receipts = [];
  let nextId = 700;
  const request = async ({ method, params }) => {
    log.push(method);
    switch (method) {
      case 'eth_chainId': return '0xaa36a7';
      case 'wallet_getCapabilities': return { '0xaa36a7': { atomic: { status: 'supported' } } };
      case 'wallet_sendCalls': {
        const logs = params[0].calls.filter((c) => c.to === escrow).map((c) => {
          const a = ESC.decodeFunctionData('lock', c.data);
          return { address: escrow, ...ESC.encodeEventLog(ESC.getEvent('FundsLocked'), [nextId++, me, a.beneficiary, a.amount]) };
        });
        receipts = [{ status: '0x1', transactionHash: `0x${'ab'.repeat(32)}`, logs }];
        return { id: 'batch-42' };
      }
      case 'wallet_getCallsStatus': {
        assert.equal(params[0], 'batch-42');
        reads += 1;
        if (reads <= pendingPolls) return { status: 100, ...(pendingTx ? { receipts: [{ transactionHash: pendingTx }] } : {}) };
        return { status: 200, receipts };
      }
      default: throw new Error(`unexpected ${method}`);
    }
  };
  return { request, log };
}

test('M16: a batch timeout keeps the batch id and the hash; checking again returns the tracking link, nothing resent', async () => {
  const me = ethers.Wallet.createRandom().address;
  const escrow = ethers.Wallet.createRandom().address;
    // Adapted 21/11 (v3, SignerIsPayer): Who approves is a second account, never the wallet that locks.
  const plan = setSelfTest(alonePlan(me, ethers.Wallet.createRandom().address), true, me);
  const pendingTx = `0x${'cd'.repeat(32)}`;
  const w = batchWallet({ me, escrow, pendingPolls: 4, pendingTx });
  let caught = null;
  await lockPlanFlow({
    request: w.request, account: me, plan, escrowAddress: escrow, tokenAddress: ethers.Wallet.createRandom().address, decimals: DEC, nowSec: NOW, sleep, pollMs: 0,
  }).catch((e) => { caught = e; });
  assert.equal(caught, null, 'a slow batch confirmed within the polls locks normally');

  // Short poll limit: the first check times out with the id and the hash, the second one finds the escrows.
  const w2 = batchWallet({ me, escrow, pendingPolls: 3, pendingTx });
  const sent = await w2.request({ method: 'wallet_sendCalls', params: [{ calls: buildLockCalls(plan, { escrowAddress: escrow, tokenAddress: ethers.Wallet.createRandom().address, decimals: DEC, nowSec: NOW }) }] });
  let timeout = null;
  await resumePlanLock({ request: w2.request, batchId: sent.id, plan, escrowAddress: escrow, sleep, maxPolls: 2 }).catch((e) => { timeout = e; });
  assert.ok(timeout);
  assert.equal(timeout.code, 'BATCH_TIMEOUT');
  assert.equal(timeout.batchId, 'batch-42');
  assert.deepEqual([...timeout.txHashes], [pendingTx]);
  assert.equal(timeout.message, COPY['builder.error.batchTimeout']);
  const out = await resumePlanLock({ request: w2.request, batchId: sent.id, plan, escrowAddress: escrow, sleep, maxPolls: 5 });
  assert.deepEqual([...out.ids], [700, 701]);
  assert.deepEqual(planFromHash(out.hash).steps.map((s) => s.escrowId), [700, 701]);
  assert.equal(w2.log.filter((m) => m === 'wallet_sendCalls').length, 1, 'checking again sends nothing');
});

test('M16: lockPlanFlow itself reports BATCH_TIMEOUT with the batch id when the polls run out', async () => {
  const me = ethers.Wallet.createRandom().address;
  const escrow = ethers.Wallet.createRandom().address;
    // Adapted 21/11 (v3, SignerIsPayer): Who approves is a second account, never the wallet that locks.
  const plan = setSelfTest(alonePlan(me, ethers.Wallet.createRandom().address), true, me);
  // Default limit is 100 polls: the batch stays pending longer than that.
  const w = batchWallet({ me, escrow, pendingPolls: 1000 });
  await assert.rejects(
    lockPlanFlow({ request: w.request, account: me, plan, escrowAddress: escrow, tokenAddress: ethers.Wallet.createRandom().address, decimals: DEC, nowSec: NOW, sleep, pollMs: 0 }),
    (err) => err.code === 'BATCH_TIMEOUT' && err.batchId === 'batch-42' && err.partialHash === null && Array.isArray(err.txHashes),
  );
});

test('M16: the form keeps the batch reference, its transaction links and a "Check the batch again" button', () => {
  const src = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(src, /pendingBatch && \(/);
  assert.match(src, /t\('builder\.batch\.id', \{ id: String\(pendingBatch\.batchId\) \}\)/);
  assert.match(src, /txUrl\('sepolia', h\)/);
  // A batch keeps its label; a sequence one call at a time says 'Check again' (audit, M16, plan-sequential-timeout).
  assert.match(src, /onClick=\{onResume\}>\{t\(pendingBatch\.batchId === null \? 'builder\.sequence\.resume' : 'builder\.batch\.resume'\)\}/);
  const hook = read('apps', 'web', 'src', 'hooks', 'usePlanWallet.js');
  assert.match(hook, /e\?\.code === 'BATCH_TIMEOUT' \? \{ batchId: e\.batchId, txHashes: e\.txHashes \?\? \[\], plan \}/);
  assert.match(hook, /resumePlanLock\(\{ request, batchId: pendingBatch\.batchId, plan: pendingBatch\.plan, escrowAddress: ESCROW \}\)/);
  for (const k of ['builder.error.batchTimeout', 'builder.batch.id', 'builder.batch.tx', 'builder.batch.resume']) {
    assert.ok(COPY[k], k);
    assert.doesNotMatch(COPY[k], /DAO|beneficiar|signer/i, k);
  }
});

// EIP-5792 batches and their receipts, with a simulated wallet (in memory, no network, no real key: random
// throwaway accounts of ethers, fake contract addresses). A wallet may return ONE receipt for the whole atomic batch
// (mined in a single transaction, e.g. MetaMask with EIP-7702) or one receipt per call: both are accepted when every
// receipt succeeded, and the FundsLocked logs are read across all of them. No receipt, or a failed one, is an
// explicit error; fewer FundsLocked than steps is the noLock error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { addStep, buildLockCalls, emptyPlan, updateStep } from '../apps/web/src/logic/plan-builder.js';
import { lockPlanFlow, sendPlanCalls } from '../apps/web/src/logic/plan-wallet.js';
import {
  batchLockIds, callsOutcome, checkBatchReceipts, receiptSucceeded, sendCallsParams, waitBatchLocks,
} from '../apps/web/src/logic/wallet-batch.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const ESC = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'DAOEscrow.json')));
const ERC20 = new ethers.utils.Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const DEC = JSON.parse(read('config', 'token.json')).decimals;
const NOW = Math.floor(Date.now() / 1000);
const sleep = async () => {};
const txHash = (n) => `0x${n.toString(16).padStart(64, '0')}`;

/**
 * Simulated EIP-5792 wallet that always batches. receipts: 'single' (one receipt for the whole batch), 'perCall' (one
 * per call), 'empty' (receipts: []), 'missing' (no receipts field). failAt: index of a receipt whose status is not a
 * success. dropLocks: number of FundsLocked removed from the logs. status: status value of the successful receipts.
 */
function batchWallet({ receipts = 'single', failAt = null, dropLocks = 0, status = '0x1', topStatus = 200, batch = true, pending = 0 } = {}) {
  const me = ethers.Wallet.createRandom();
  const addr = { escrow: ethers.Wallet.createRandom().address, usdc: ethers.Wallet.createRandom().address };
  const log = [];
  let nextId = 500;
  let stored = null;
  let polls = 0;
  const mined = new Map();
  function logsOf({ to, data }) {
    if (to === addr.usdc) {
      const a = ERC20.decodeFunctionData('approve', data);
      return [{ address: addr.usdc, topics: [ethers.utils.id('Approval(address,address,uint256)')], data: ethers.utils.hexZeroPad(a.amount.toHexString(), 32) }];
    }
    const a = ESC.decodeFunctionData('lock', data);
    const id = nextId++;
    return [{ address: addr.escrow, ...ESC.encodeEventLog(ESC.getEvent('FundsLocked'), [id, me.address, a.beneficiary, a.amount]) }];
  }
  async function request({ method, params }) {
    log.push(method);
    switch (method) {
      case 'eth_chainId': return '0xaa36a7';
      case 'wallet_getCapabilities': return batch ? { '0xaa36a7': { atomic: { status: 'ready' } } } : {};
      case 'eth_sendTransaction': {
        // One transaction per call, mined at once with its own receipt and logs.
        const hash = txHash(mined.size + 1);
        mined.set(hash, { status: '0x1', transactionHash: hash, logs: logsOf(params[0]) });
        return hash;
      }
      case 'eth_getTransactionReceipt': return mined.get(params[0]) ?? null;
      case 'wallet_sendCalls': {
        const perCall = params[0].calls.map(logsOf);
        let dropped = 0;
        const trimmed = perCall.map((logs) => logs.filter((l) => {
          if (l.address === addr.escrow && dropped < dropLocks) { dropped += 1; return false; }
          return true;
        }));
        if (receipts === 'single') stored = [{ status, transactionHash: txHash(1), logs: trimmed.flat() }];
        else if (receipts === 'perCall') stored = trimmed.map((logs, i) => ({ status, transactionHash: txHash(i + 1), logs }));
        else stored = receipts === 'empty' ? [] : undefined;
        if (failAt !== null && stored?.[failAt]) stored[failAt] = { ...stored[failAt], status: '0x0' };
        return { id: 'batch-1' };
      }
      case 'wallet_getCallsStatus':
        polls += 1;
        if (polls <= pending) return { status: 100 };
        return stored === undefined ? { status: topStatus } : { status: topStatus, receipts: stored };
      default: throw new Error(`unexpected ${method}`);
    }
  }
  return { me, addr, request, log };
}

// Adapted 21/11 (v3, SignerIsPayer): the plans locked through lockPlanFlow name a second account as Who approves.
const SECOND = ethers.Wallet.createRandom().address;
function plan3(approver) {
  let p = { ...emptyPlan(), approver: approver, name: 'Pool' };
  p = addStep(addStep(p));
  [['Deposit', '0.3'], ['Excavation', '0.2'], ['Handover', '0.1']].forEach(([label, amount], i) => {
    p = updateStep(p, i, 'label', label);
    p = updateStep(p, i, 'amount', amount);
    p = updateStep(p, i, 'trade', ethers.Wallet.createRandom().address);
    p = updateStep(p, i, 'deadlineMinutes', 30 + i * 30);
  });
  return p;
}

const lockArgs = (w, plan) => ({
  request: w.request, account: w.me.address, plan, escrowAddress: w.addr.escrow, tokenAddress: w.addr.usdc, decimals: DEC, nowSec: NOW, sleep,
});
const callsOf = (w, plan) => buildLockCalls(plan, { escrowAddress: w.addr.escrow, tokenAddress: w.addr.usdc, decimals: DEC, nowSec: NOW });

test('one receipt for the N + 1 calls of an atomic batch: the plan is followed with its N escrows, in step order', async () => {
  const w = batchWallet({ receipts: 'single' });
  const plan = plan3(w.me.address);
  const out = await sendPlanCalls({
    request: w.request, account: w.me.address, calls: callsOf(w, plan), sleep, expectLocks: { escrowAddress: w.addr.escrow, steps: 3 },
  });
  assert.equal(out.batched, true);
  assert.equal(out.receipts.length, 1, 'one receipt for four calls');
  const flow = await lockPlanFlow(lockArgs(batchWallet({ receipts: 'single' }), plan));
  assert.equal(flow.batched, true);
  assert.deepEqual([...flow.ids], [500, 501, 502]);
  assert.match(flow.hash, /^#\/plan\/yours\?/);
  assert.match(decodeURIComponent(flow.hash), /s=500:Deposit&s=501:Excavation&s=502:Handover/);
});

test('one receipt per call: same escrows, same order, same return shape', async () => {
  const plan = plan3(ethers.Wallet.createRandom().address);
  const single = batchWallet({ receipts: 'single' });
  const perCall = batchWallet({ receipts: 'perCall' });
  const a = await lockPlanFlow(lockArgs(single, { ...plan, approver: SECOND }));
  const b = await lockPlanFlow(lockArgs(perCall, { ...plan, approver: SECOND }));
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
  assert.deepEqual([...b.ids], [...a.ids]);
  assert.equal(b.batched, true);
  const again = batchWallet({ receipts: 'perCall' });
  const out = await sendPlanCalls({ request: again.request, account: again.me.address, calls: callsOf(again, plan), sleep });
  assert.equal(out.receipts.length, plan.steps.length + 1);
  assert.deepEqual(Object.keys(out).sort(), ['batched', 'receipts']);
});

test('zero receipts (empty list or no field): explicit error, the plan is not followed', async () => {
  for (const receipts of ['empty', 'missing']) {
    const w = batchWallet({ receipts });
    const plan = plan3(w.me.address);
    await assert.rejects(
      sendPlanCalls({ request: w.request, account: w.me.address, calls: callsOf(w, plan), sleep }),
      (err) => err.code === 'BATCH_NO_RECEIPTS' && err.message === COPY['builder.error.batchNoReceipts'],
      receipts,
    );
    await assert.rejects(
      lockPlanFlow(lockArgs(batchWallet({ receipts }), plan)),
      (err) => err.code === 'BATCH_NO_RECEIPTS' && err.partialHash === null && err.partialIds.length === 0,
    );
  }
  assert.doesNotMatch(COPY['builder.error.batchNoReceipts'], /for each call/);
});

test('a receipt that did not succeed: explicit error, no escrow id returned', async () => {
  for (const [receipts, failAt] of [['single', 0], ['perCall', 2]]) {
    const w = batchWallet({ receipts, failAt });
    const plan = plan3(SECOND);
    let caught = null;
    await lockPlanFlow(lockArgs(w, plan)).catch((e) => { caught = e; });
    assert.ok(caught, receipts);
    assert.equal(caught.code, 'BATCH_RECEIPT_FAILED');
    assert.equal(caught.message, COPY['builder.error.batchReceiptFailed']);
    assert.deepEqual(caught.partialIds, []);
    assert.equal(caught.partialHash, null);
  }
  // A receipt with an unknown status counts as a failure, even under a confirmed top-level status.
  assert.throws(() => checkBatchReceipts([{ status: 'reverted', logs: [] }]), (e) => e.code === 'BATCH_RECEIPT_FAILED');
  for (const s of ['0x1', 'success', 1]) assert.equal(receiptSucceeded({ status: s }), true, String(s));
  for (const s of ['0x0', 'reverted', 0, null, 'failure']) assert.equal(receiptSucceeded({ status: s }), false, String(s));
});

test('one successful receipt with fewer FundsLocked than steps: noLock error', async () => {
  const w = batchWallet({ receipts: 'single', dropLocks: 1 });
  const plan = plan3(w.me.address);
  await assert.rejects(
    sendPlanCalls({ request: w.request, account: w.me.address, calls: callsOf(w, plan), sleep, expectLocks: { escrowAddress: w.addr.escrow, steps: 3 } }),
    (err) => err.code === 'NO_LOCK' && err.message === COPY['builder.error.noLock'],
  );
  // The mined receipt goes with the error: the escrows it did lock stay reachable from a partial tracking page.
  let caught = null;
  await lockPlanFlow(lockArgs(batchWallet({ receipts: 'single', dropLocks: 1 }), plan)).catch((e) => { caught = e; });
  assert.ok(caught);
  assert.equal(caught.code, 'NO_LOCK');
  assert.equal(caught.message, COPY['builder.error.noLock']);
  assert.equal(caught.receipts.length, 1);
  assert.deepEqual([...caught.partialIds], [501, 502]);
  assert.match(caught.partialHash, /^#\/plan\/yours\?/);
});

test('one transaction per call (wallet without atomic batch): the N FundsLocked are found in the mined receipts', async () => {
  const w = batchWallet({ batch: false });
  const plan = plan3(w.me.address);
  const out = await sendPlanCalls({
    request: w.request, account: w.me.address, calls: callsOf(w, plan), sleep, expectLocks: { escrowAddress: w.addr.escrow, steps: 3 },
  });
  assert.equal(out.batched, false);
  assert.equal(out.receipts.length, plan.steps.length + 1);
  assert.equal(w.log.filter((m) => m === 'eth_sendTransaction').length, 4);
  assert.equal(w.log.includes('wallet_sendCalls'), false);
  const seq = batchWallet({ batch: false });
  const flow = await lockPlanFlow(lockArgs(seq, { ...plan, approver: SECOND }));
  assert.equal(flow.batched, false);
  assert.deepEqual([...flow.ids], [500, 501, 502]);
  assert.match(decodeURIComponent(flow.hash), /s=500:Deposit&s=501:Excavation&s=502:Handover/);
  // Mined receipts without the escrow's FundsLocked: noLock, with the receipts kept on the error.
  const other = batchWallet({ batch: false });
  await assert.rejects(
    sendPlanCalls({
      request: other.request, account: other.me.address, calls: callsOf(other, plan), sleep,
      expectLocks: { escrowAddress: ethers.Wallet.createRandom().address, steps: 3 },
    }),
    (err) => err.code === 'NO_LOCK' && err.receipts.length === 4,
  );
});

/** The 25 lock calls of the batch wallet scenario, sent through the simulated wallet; resolves to the batch id. */
async function sendScenarioBatch(w, count = 25) {
  const lockData = ESC.encodeFunctionData('lock', [w.me.address, 40000, w.me.address, NOW + 180]);
  const sent = await w.request({
    method: 'wallet_sendCalls',
    params: sendCallsParams({ from: w.me.address, calls: Array.from({ length: count }, () => ({ to: w.addr.escrow, data: lockData })) }),
  });
  return sent.id;
}
const follow = (w, callsId, expected = 25) => waitBatchLocks({
  request: w.request, callsId, escrowAddress: w.addr.escrow, dao: w.me.address, expected, sleep,
});
const ids25 = Array.from({ length: 25 }, (_, i) => String(500 + i));

test('wallet scenario batch, followed through the wallet: one receipt for the 25 locks is accepted', async () => {
  const w = batchWallet({ receipts: 'single', pending: 2 });
  const out = await follow(w, await sendScenarioBatch(w));
  assert.deepEqual([...out.ids], ids25);
  assert.deepEqual([...out.hashes], [txHash(1)], 'one transaction for the whole batch');
  assert.equal(w.log.filter((m) => m === 'wallet_getCallsStatus').length, 3, 'polled until confirmed');
});

test('wallet scenario batch, followed through the wallet: one receipt per call is unchanged', async () => {
  const w = batchWallet({ receipts: 'perCall' });
  const out = await follow(w, await sendScenarioBatch(w));
  assert.deepEqual([...out.ids], ids25);
  assert.equal(out.hashes.length, 25);
});

test('wallet scenario batch, followed through the wallet: zero, failed or short receipts are explicit errors', async () => {
  for (const receipts of ['empty', 'missing']) {
    const w = batchWallet({ receipts });
    await assert.rejects(follow(w, await sendScenarioBatch(w)),
      (e) => e.code === 'BATCH_NO_RECEIPTS' && e.message === COPY['wallet.batch.noReceipt'], receipts);
  }
  const failed = batchWallet({ receipts: 'perCall', failAt: 3 });
  await assert.rejects(follow(failed, await sendScenarioBatch(failed)),
    (e) => e.code === 'BATCH_RECEIPT_FAILED' && e.message === COPY['wallet.batch.receiptFailed']);
  const top = batchWallet({ receipts: 'empty', topStatus: 500 });
  await assert.rejects(follow(top, await sendScenarioBatch(top)),
    (e) => e.code === 'BATCH_FAILED' && e.message === COPY['wallet.batch.failed']);
  const short = batchWallet({ receipts: 'single', dropLocks: 1 });
  await assert.rejects(follow(short, await sendScenarioBatch(short)), (e) => e.code === 'NO_LOCK' && /24 of 25/.test(e.message));
  const never = batchWallet({ receipts: 'single', pending: 1000 });
  await assert.rejects(follow(never, await sendScenarioBatch(never)), (e) => e.code === 'BATCH_FAILED');
});

test('wallet scenarios: one receipt for the whole batch is accepted, one per call unchanged, zero is an explicit error', () => {
  const escrow = ethers.Wallet.createRandom().address;
  const dao = ethers.Wallet.createRandom().address;
  const lockLog = (id) => ({ address: escrow, ...ESC.encodeEventLog(ESC.getEvent('FundsLocked'), [id, dao, dao, 40000]) });
  const ids = Array.from({ length: 25 }, (_, i) => 900 + i);
  // One receipt for the 25 locks (single transaction).
  const single = callsOutcome({ status: 200, receipts: [{ status: 'success', transactionHash: txHash(9), logs: ids.map(lockLog) }] });
  assert.equal(single.state, 'ok');
  assert.deepEqual(batchLockIds(single.receipts, { escrowAddress: escrow, dao, expected: 25 }), ids.map(String));
  // One receipt per call: unchanged.
  const perCall = callsOutcome({ status: 'CONFIRMED', receipts: ids.map((id, i) => ({ status: '0x1', transactionHash: txHash(i + 1), logs: [lockLog(id)] })) });
  assert.equal(perCall.state, 'ok');
  assert.deepEqual(batchLockIds(perCall.receipts, { escrowAddress: escrow, dao, expected: 25 }), ids.map(String));
  // Zero receipts.
  for (const status of [{ status: 200, receipts: [] }, { status: 200 }]) {
    const out = callsOutcome(status);
    assert.equal(out.state, 'ok');
    assert.throws(() => batchLockIds(out.receipts, { escrowAddress: escrow, dao, expected: 25 }),
      (e) => e.code === 'BATCH_NO_RECEIPTS' && e.message === COPY['wallet.batch.noReceipt']);
  }
  // A failed receipt in a confirmed batch, and a short batch.
  const failed = callsOutcome({ status: 200, receipts: [{ status: '0x0', logs: [] }] });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.failedReceipt, true);
  assert.throws(() => checkBatchReceipts(failed.receipts), (e) => e.code === 'BATCH_RECEIPT_FAILED' && e.message === COPY['wallet.batch.receiptFailed']);
  assert.throws(() => batchLockIds([{ status: '0x1', logs: ids.slice(0, 24).map(lockLog) }], { escrowAddress: escrow, dao, expected: 25 }),
    (e) => e.code === 'NO_LOCK' && /24 of 25/.test(e.message));
});

test('the new messages are English and in copy/en.js', () => {
  for (const k of ['builder.error.batchNoReceipts', 'builder.error.batchReceiptFailed', 'builder.error.batchFailed',
    'wallet.batch.noReceipt', 'wallet.batch.receiptFailed', 'wallet.batch.noLock']) {
    assert.ok(COPY[k], k);
    assert.doesNotMatch(COPY[k], /[àâçéèêëîïôûùüÿœ]/i, k);
    assert.doesNotMatch(COPY[k], /\bDAO\b/, k);
  }
});

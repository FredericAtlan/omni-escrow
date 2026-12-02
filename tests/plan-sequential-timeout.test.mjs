// Lock one call at a time (audit, M16): a transaction not mined within the wait keeps every hash the wallet gave in a
// SEQUENCE_TIMEOUT error; resumeSequentialLock reads their receipts (nothing is sent again) and returns the tracking
// link, or the partial link of the escrows the late locks created, so none is an orphan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { addStep, buildLockCalls, emptyPlan, planFromHash, setSelfTest, updateStep } from '../apps/web/src/logic/plan-builder.js';
import { lockPlanFlow, resumeSequentialLock } from '../apps/web/src/logic/plan-wallet.js';
import { waitReceipt } from '../apps/web/src/logic/wallet.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const ESC = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'DAOEscrow.json')));
const DEC = JSON.parse(read('config', 'token.json')).decimals;
const NOW = Math.floor(Date.now() / 1000);
const sleep = async () => {};

function alonePlan(me, approver = me) {
  let p = { ...emptyPlan(), approver, name: 'Garden' };
  p = addStep(p);
  [['Fence', '0.4'], ['Lawn', '0.6']].forEach(([label, amount], i) => {
    p = updateStep(updateStep(updateStep(p, i, 'label', label), i, 'amount', amount), i, 'trade', me);
  });
  return setSelfTest(p, true, me);
}

/** Wallet without batching: each sent transaction gets a hash; `slow` hashes have no receipt until `mine()`. */
function sequentialWallet({ me, escrow, slowFrom = Infinity }) {
  const log = [];
  const receipts = new Map();
  const pending = new Map();
  let n = 0;
  let nextId = 900;
  const request = async ({ method, params }) => {
    log.push(method);
    switch (method) {
      case 'eth_chainId': return '0xaa36a7';
      case 'wallet_getCapabilities': return {};
      case 'eth_sendTransaction': {
        const tx = params[0];
        const hash = `0x${String(++n).padStart(64, '0')}`;
        const logs = tx.to === escrow ? (() => {
          const a = ESC.decodeFunctionData('lock', tx.data);
          return [{ address: escrow, ...ESC.encodeEventLog(ESC.getEvent('FundsLocked'), [nextId++, me, a.beneficiary, a.amount]) }];
        })() : [];
        const receipt = { status: '0x1', transactionHash: hash, logs };
        if (n >= slowFrom) pending.set(hash, receipt); else receipts.set(hash, receipt);
        return hash;
      }
      case 'eth_getTransactionReceipt': return receipts.get(params[0]) ?? null;
      default: throw new Error(`unexpected ${method}`);
    }
  };
  const mine = () => { for (const [h, r] of pending) receipts.set(h, r); pending.clear(); };
  return { request, log, mine };
}

test('waitReceipt: a transaction not mined in time throws TX_TIMEOUT with its hash', async () => {
  const hash = `0x${'1'.repeat(64)}`;
  await assert.rejects(waitReceipt({ request: async () => null }, hash, { timeoutMs: 0, sleep }), (e) => e.code === 'TX_TIMEOUT' && e.hash === hash);
});

test('a lock mined after the wait: SEQUENCE_TIMEOUT with the hashes; checking again finds its escrow, nothing resent', async () => {
  const me = ethers.Wallet.createRandom().address;
  const escrow = ethers.Wallet.createRandom().address;
    // Adapted 21/11 (v3, SignerIsPayer): Who approves is a second account, never the wallet that locks.
  const plan = alonePlan(me, ethers.Wallet.createRandom().address);
  // Call 1 approve, call 2 first lock (mined late), call 3 never sent.
  const w = sequentialWallet({ me, escrow, slowFrom: 2 });
  let err = null;
  await lockPlanFlow({
    request: w.request, account: me, plan, escrowAddress: escrow, tokenAddress: ethers.Wallet.createRandom().address, decimals: DEC, nowSec: NOW, sleep, pollMs: 0, receiptTimeoutMs: 20,
  }).catch((e) => { err = e; });
  assert.ok(err);
  assert.equal(err.code, 'SEQUENCE_TIMEOUT');
  assert.equal(err.message, COPY['builder.error.sequenceTimeout']);
  assert.equal(err.txHashes.length, 2, 'the approve and the pending lock');
  assert.equal(err.partialHash, null, 'nothing locked yet');
  const sentBefore = w.log.filter((m) => m === 'eth_sendTransaction').length;

  // Still not mined: SEQUENCE_TIMEOUT again, with the same hashes.
  await assert.rejects(resumeSequentialLock({ request: w.request, txHashes: err.txHashes, plan, escrowAddress: escrow }),
    (e) => e.code === 'SEQUENCE_TIMEOUT' && e.txHashes.length === 2);
  // Mined late: its escrow is found, in a partial tracking link (the second lock was never sent).
  w.mine();
  await assert.rejects(resumeSequentialLock({ request: w.request, txHashes: err.txHashes, plan, escrowAddress: escrow }), (e) => {
    assert.equal(e.code, 'NO_LOCK');
    assert.deepEqual(e.partialIds, [900]);
    assert.deepEqual(planFromHash(e.partialHash).steps.map((s) => s.escrowId), [900]);
    return true;
  });
  assert.equal(w.log.filter((m) => m === 'eth_sendTransaction').length, sentBefore, 'checking again sends nothing');
});

test('every lock mined late: checking again returns the full tracking link', async () => {
  const me = ethers.Wallet.createRandom().address;
  const escrow = ethers.Wallet.createRandom().address;
  const plan = alonePlan(me);
  const w = sequentialWallet({ me, escrow });
  const calls = buildLockCalls(plan, { escrowAddress: escrow, tokenAddress: ethers.Wallet.createRandom().address, decimals: DEC, nowSec: NOW });
  const hashes = [];
  for (const c of calls) hashes.push(await w.request({ method: 'eth_sendTransaction', params: [{ from: me, to: c.to, data: c.data }] }));
  const out = await resumeSequentialLock({ request: w.request, txHashes: hashes, plan, escrowAddress: escrow });
  assert.deepEqual([...out.ids], [900, 901]);
  assert.deepEqual(planFromHash(out.hash).steps.map((s) => s.escrowId), [900, 901]);
});

test('the form shows the hashes and a "Check again" button for a sequence, and the hook checks it by its hashes', () => {
  const builder = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(builder, /pendingBatch\.batchId === null \? t\('builder\.sequence\.note'\)/);
  assert.match(builder, /'builder\.sequence\.resume'/);
  assert.equal(COPY['builder.sequence.resume'], 'Check again');
  const hook = read('apps', 'web', 'src', 'hooks', 'usePlanWallet.js');
  assert.match(hook, /e\?\.code === 'SEQUENCE_TIMEOUT' \? \{ batchId: null, txHashes: e\.txHashes \?\? \[\], plan \}/);
  assert.match(hook, /resumeSequentialLock\(\{ request, txHashes: pendingBatch\.txHashes/);
});

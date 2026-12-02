// Your wallet mode, E5 (25 escrows): a single approve (25 × 0.04 USDC = 1 USDC), the 25 locks in one signature
// (EIP-5792 atomic batch) when the wallet allows it, otherwise 25 confirmations; ids extracted from every receipt;
// the scenario only closes once all 25 are refunded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import {
  callsOutcome, E5_AMOUNT, E5_BATCH_DEADLINE_S, E5_COUNT, E5_SEQUENTIAL_DEADLINE_S, escrowIdsFromReceipts, refundedCount,
  sendCallsParams, supportsAtomicBatch,
} from '../apps/web/src/logic/wallet-batch.js';
import { SEPOLIA_CHAIN_HEX, TRY_AMOUNT } from '../apps/web/src/logic/wallet.js';
import { nextWalletAction, WALLET_SCRIPTS } from '../apps/web/src/logic/wallet-scripts.js';
import { COPY } from '../apps/web/src/copy/en.js';

const ESCROW = `0x${'e'.repeat(40)}`;
const DAO = `0x${'d'.repeat(40)}`;
const topic = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const lockLog = (id, dao = DAO, address = ESCROW) => ({ address, topics: [topic(1), topic(id), `0x${'0'.repeat(24)}${dao.slice(2)}`, topic(9)] });

test('E5: 25 escrows of 0.04 USDC, 1 USDC in total, deadlines 3 min (batch) / 15 min (one by one)', () => {
  assert.equal(E5_COUNT, 25);
  assert.equal(E5_AMOUNT * BigInt(E5_COUNT), TRY_AMOUNT);
  assert.equal(E5_BATCH_DEADLINE_S, 180);
  assert.equal(E5_SEQUENTIAL_DEADLINE_S, 900);
  const E5 = WALLET_SCRIPTS.E5;
  assert.deepEqual([...E5.actions], ['approve', 'batch', 'watch']);
  assert.equal(E5.many, E5_COUNT);
  for (const k of [E5.introKey, E5.waitKey, E5.watchKey, 'wallet.step.batch', 'wallet.batch.progress', 'wallet.batch.back',
    'wallet.batch.late', 'wallet.batch.failed']) assert.ok(COPY[k], k);
});

test('E5: EIP-5792 capabilities (v2 atomic.status, v1 atomicBatch), hex chain key whatever the case', () => {
  assert.equal(supportsAtomicBatch({ [SEPOLIA_CHAIN_HEX]: { atomic: { status: 'supported' } } }), true);
  assert.equal(supportsAtomicBatch({ '0xAA36A7': { atomic: { status: 'ready' } } }), true);
  assert.equal(supportsAtomicBatch({ [SEPOLIA_CHAIN_HEX]: { atomicBatch: { supported: true } } }), true);
  assert.equal(supportsAtomicBatch({ [SEPOLIA_CHAIN_HEX]: { atomic: { status: 'unsupported' } } }), false);
  assert.equal(supportsAtomicBatch({ '0x1': { atomic: { status: 'supported' } } }), false, 'other chain');
  assert.equal(supportsAtomicBatch(null), false);
  const [p] = sendCallsParams({ from: DAO, calls: [{ to: ESCROW, data: '0x12' }] });
  assert.equal(p.version, '2.0.0');
  assert.equal(p.chainId, SEPOLIA_CHAIN_HEX);
  assert.equal(p.atomicRequired, true);
  assert.deepEqual(p.calls, [{ to: ESCROW, data: '0x12', value: '0x0' }]);
});

test('Plan your own (v3): the batch keeps the callback fee of each lock, the approve stays at 0', () => {
  const fee = 500000000000000n; // 0.0005 Sepolia ETH, callbackFee() of the v3 escrow
  const [p] = sendCallsParams({
    from: DAO,
    calls: [{ to: DAO, data: '0x01', value: 0n }, { to: ESCROW, data: '0x02', value: fee }, { to: ESCROW, data: '0x03', value: fee }],
  });
  assert.deepEqual(p.calls.map((c) => c.value), ['0x0', '0x1c6bf52634000', '0x1c6bf52634000']);
  assert.throws(() => sendCallsParams({ from: DAO, calls: [{ to: ESCROW, data: '0x02', value: -1n }] }));
});

test('E5: batch status (v2 numeric, v1 text), ids of every FundsLocked of the visitor, no duplicate', () => {
  assert.equal(callsOutcome({ status: 100 }).state, 'pending');
  assert.equal(callsOutcome({ status: 'PENDING' }).state, 'pending');
  assert.equal(callsOutcome({ status: 200, receipts: [{ status: '0x1', logs: [] }] }).state, 'ok');
  assert.equal(callsOutcome({ status: 'CONFIRMED', receipts: [{ status: '0x1' }] }).state, 'ok');
  assert.equal(callsOutcome({ status: 200, receipts: [{ status: '0x0' }] }).state, 'failed');
  assert.equal(callsOutcome({ status: 500 }).state, 'failed');
  const receipts = [
    { logs: [lockLog(31), lockLog(32), lockLog(33, `0x${'f'.repeat(40)}`), lockLog(34, DAO, `0x${'a'.repeat(40)}`)] },
    { logs: [lockLog(32), lockLog(35)] },
  ];
  assert.deepEqual(escrowIdsFromReceipts(receipts, ESCROW, DAO), ['31', '32', '35']);
  assert.equal(refundedCount([3, 1, 3, 3]), 3);
});

test('E5: approve, then batch (resuming missing escrows), then wait for the 25 refunds', () => {
  const E5 = WALLET_SCRIPTS.E5;
  const base = { connected: true, chainOk: true, allowanceOk: false, escrowId: null, many: 25, lockedMany: 0 };
  assert.equal(nextWalletAction(E5, base), 'approve');
  assert.equal(nextWalletAction(E5, { ...base, allowanceOk: true }), 'batch');
  assert.equal(nextWalletAction(E5, { ...base, escrowId: '40', lockedMany: 7 }), 'batch', 'reprise');
  assert.equal(nextWalletAction(E5, { ...base, escrowId: '40', lockedMany: 25 }), 'watch');
  const hook = readFileSync(join(ROOT, 'apps', 'web', 'src', 'hooks', 'useWalletRun.js'), 'utf8');
  assert.match(hook, /method: 'wallet_getCapabilities'/);
  assert.match(hook, /method: 'wallet_sendCalls'/);
  // The batch is followed through wallet-batch.js waitBatchLocks, which polls wallet_getCallsStatus.
  assert.match(hook, /await waitBatchLocks\(\{/);
  assert.match(readFileSync(join(ROOT, 'apps', 'web', 'src', 'logic', 'wallet-batch.js'), 'utf8'), /method: 'wallet_getCallsStatus'/);
  assert.match(hook, /calls\.approve\(ESCROW, script\?\.many \? E5_AMOUNT \* BigInt\(script\.many\) : TRY_AMOUNT\)/);
  assert.match(hook, /const allBack = !script\?\.many \|\| manyBack >= script\.many;/);
  // Third version (SignerIsPayer): Who approves is the run's stand-in key, never the visitor (adapted 21/11).
  assert.match(hook, /calls\.lock\(account, E5_AMOUNT, approver\.address, deadline\)/);
});

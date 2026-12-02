// v3 lock fee (20/11, decision of the homeowner side: show it): DAOEscrow.callbackFee() is the value of every lock; the
// cockpit says so before the wallet asks for it, in 'Your wallet' and in 'Plan your own', and sends exactly that value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatEth, lockFeeNote } from '../apps/web/src/logic/lock-fee.js';
import { buildLockCalls, emptyPlan, addStep, updateStep } from '../apps/web/src/logic/plan-builder.js';

const src = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');
const FEE = 500000000000000n;

test('fee in Sepolia ETH, without trailing zeros', () => {
  assert.equal(formatEth(FEE), '0.0005');
  assert.equal(formatEth(10n ** 18n), '1');
  assert.equal(formatEth(0n), '0');
  assert.equal(formatEth(-1n), null);
  assert.equal(formatEth(5), null);
});

test('one sentence per lock, or per batch with the total; nothing on v2 or while unknown', () => {
  assert.equal(lockFeeNote(FEE), 'This lock also sends 0.0005 Sepolia ETH: the network fee that pays the Reactive callback of this escrow. Your wallet shows it with the gas.');
  assert.match(lockFeeNote(FEE, { locks: 25 }), /These 25 locks also send 0\.0005 Sepolia ETH each \(0\.0125 in all\)/);
  assert.equal(lockFeeNote(0n), null);
  assert.equal(lockFeeNote(null), null);
  assert.doesNotMatch(lockFeeNote(FEE, { locks: 3 }), /\b(DAO|beneficiary|signer)\b/);
});

test("'Plan your own': each lock carries the fee read at the click; the approve carries nothing", () => {
  const ADDR = (n) => `0x${String(n).repeat(40)}`;
  let plan = { ...emptyPlan(), approver: ADDR(1), name: 'Kitchen' };
  const fill = (p, i, values) => Object.entries(values).reduce((acc, [k, v]) => updateStep(acc, i, k, v), p);
  plan = fill(plan, 0, { label: 'Tiles', trade: ADDR(2), amount: '0.1', deadlineMinutes: 60 });
  plan = addStep(plan);
  plan = fill(plan, 1, { label: 'Paint', trade: ADDR(3), amount: '0.1', deadlineMinutes: 60 });
  const o = { escrowAddress: ADDR(4), tokenAddress: ADDR(5), decimals: 6, nowSec: 1_800_000_000 };
  const list = buildLockCalls(plan, { ...o, lockValue: FEE });
  assert.equal(list[0].value, 0n);
  assert.deepEqual(list.slice(1).map((c) => c.value), [FEE, FEE]);
  assert.deepEqual(buildLockCalls(plan, o).slice(1).map((c) => c.value), [0n, 0n], 'v2: lock not payable');
  assert.throws(() => buildLockCalls(plan, { ...o, lockValue: -1n }), /non-negative bigint/);
  const hook = src('hooks/usePlanWallet.js');
  assert.match(hook, /const value = await readFee\(\);[\s\S]*?lockValue: value,/);
});

test('both screens show the sentence before the lock button; the wallet run reads the fee in one place', () => {
  assert.match(src('components/PlanBuilder.jsx'), /lockFeeNote\(lockFee, \{ locks: plan\.steps\.length \}\)/);
  const panel = src('components/WalletPanel.jsx');
  assert.match(panel, /\(step === 'lock' \|\| step === 'relock' \|\| step === 'batch'\)/);
  assert.ok(panel.indexOf('wallet-fee') < panel.indexOf('PRIMARY_KEY[step] && ('), 'said before the button');
  const run = src('hooks/useWalletRun.js');
  assert.match(run, /const \{ fee: feeWei, readFee: lockFee \} = useLockFee\(/);
  assert.match(src('hooks/useLockFee.js'), /lockValue\(deployment, decodeUint\(await readCall\(escrow, V3_CALLS\.callbackFee\(\)\)\)\)/);
});

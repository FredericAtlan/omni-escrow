// Pure logic of 'Plan your own' — validation, total, cap, deadlines, calls, escrow ids
// from FundsLocked logs, round trip of the tracking URL. Addresses are random (never written in the repository).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import {
  absoluteDeadline, addStep, buildLockCalls, emptyPlan, escrowIdsFromReceipts, fundsLockedTopic, MAX_LABEL_LENGTH, MAX_STEPS,
  parseAmount, PLAN_CAP_BASE_UNITS,
  planFromHash, planToHash, removeStep, updateStep, validatePlan,
} from '../apps/web/src/logic/plan-builder.js';
import { TRY_AMOUNT } from '../apps/web/src/logic/wallet.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const TOKEN = JSON.parse(read('config', 'token.json'));
const ABI = JSON.parse(read('packages', 'contracts', 'abi', 'DAOEscrow.json'));
const ESCROW_IFACE = new ethers.utils.Interface(ABI);
const ERC20 = new ethers.utils.Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const DEC = TOKEN.decimals;
const NOW = 1_800_000_000;
const ME = ethers.Wallet.createRandom().address;
const T1 = ethers.Wallet.createRandom().address;
const T2 = ethers.Wallet.createRandom().address;
const ESCROW = ethers.Wallet.createRandom().address;
const USDC = ethers.Wallet.createRandom().address;
const ZERO_ADDR = ethers.constants.AddressZero;

function goodPlan() {
  let p = { ...emptyPlan(), approver: ME };
  p = { ...p, name: 'Kitchen' };
  p = addStep(p);
  p = updateStep(p, 0, 'label', 'Cabinets');
  p = updateStep(p, 0, 'amount', '0.25');
  p = updateStep(p, 0, 'trade', T1);
  p = updateStep(p, 0, 'deadlineMinutes', 30);
  p = updateStep(p, 1, 'label', 'Worktop');
  p = updateStep(p, 1, 'amount', '0.5');
  p = updateStep(p, 1, 'trade', T2);
  p = updateStep(p, 1, 'deadlineMinutes', 90);
  return p;
}
const opts = { decimals: DEC, capBaseUnits: PLAN_CAP_BASE_UNITS, nowSec: NOW };
const codes = (r) => r.errors.map((e) => `${e.field}:${e.index ?? '-'}:${e.code}`);

// Adapted 21/11 (v3, SignerIsPayer): Who approves is no longer the visitor by default, it starts empty.
test('emptyPlan / addStep / removeStep: immutable, Who approves empty (never the visitor by default), at least one step', () => {
  const p = emptyPlan();
  assert.deepEqual({ name: p.name, approver: p.approver, n: p.steps.length }, { name: '', approver: '', n: 1 });
  const q = addStep(p);
  assert.equal(p.steps.length, 1, 'unchanged');
  assert.equal(q.steps.length, 2);
  assert.equal(removeStep(p, 0), p, 'the last step stays');
  assert.equal(removeStep(q, 1).steps.length, 1);
  let big = p;
  for (let i = 0; i < 20; i += 1) big = addStep(big);
  assert.equal(big.steps.length, MAX_STEPS);
});

test('a correct plan is ok with the exact total in base units (bigint)', () => {
  const r = validatePlan(goodPlan(), opts);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.equal(r.totalBaseUnits, 750_000n);
  assert.equal(typeof r.totalBaseUnits, 'bigint');
});

test('each invalid case is rejected with its code and step index', () => {
  const base = goodPlan();
  assert.deepEqual(codes(validatePlan({ ...base, name: '  ' }, opts)), ['name:-:EMPTY_NAME']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 1, 'label', ''), opts)), ['steps:1:EMPTY_LABEL']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 0, 'amount', 'abc'), opts)), ['steps:0:INVALID_AMOUNT']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 0, 'amount', '0.000'), opts)), ['steps:0:ZERO_AMOUNT']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 1, 'amount', `0.${'1'.repeat(DEC + 1)}`), opts)), ['steps:1:TOO_MANY_DECIMALS']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 0, 'trade', '0x1234'), opts)), ['steps:0:INVALID_ADDRESS']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 1, 'trade', ZERO_ADDR), opts)), ['steps:1:ZERO_ADDRESS']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 0, 'trade', ME.toLowerCase()), opts)), ['steps:0:TRADE_IS_APPROVER']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 1, 'deadlineMinutes', 0), opts)), ['steps:1:DEADLINE_IN_PAST']);
  assert.deepEqual(codes(validatePlan(updateStep(base, 0, 'deadlineMinutes', -5), opts)), ['steps:0:DEADLINE_IN_PAST']);
  assert.deepEqual(codes(validatePlan({ ...base, approver: 'me' }, opts)), ['approver:-:INVALID_ADDRESS']);
  assert.deepEqual(codes(validatePlan({ ...base, approver: ZERO_ADDR }, opts)), ['approver:-:ZERO_ADDRESS']);
  assert.deepEqual(parseAmount('1.5', 6), { value: 1_500_000n });
});

test('the cap is the 1 test USDC of the wallet scenarios; 1 USDC accepted, 1 USDC + 1 base unit rejected', () => {
  assert.equal(PLAN_CAP_BASE_UNITS, TRY_AMOUNT, 'same source as the other wallet scenarios');
  assert.equal(PLAN_CAP_BASE_UNITS, 10n ** BigInt(DEC), '1 USDC with the decimals of config/token.json');
  const one = updateStep(updateStep(goodPlan(), 0, 'amount', '0.5'), 1, 'amount', '0.5');
  const r1 = validatePlan(one, opts);
  assert.equal(r1.ok, true);
  assert.equal(r1.totalBaseUnits, 10n ** BigInt(DEC));
  // Second step: half the cap plus one base unit, written with the token decimals.
  const half = (10n ** BigInt(DEC)) / 2n + 1n;
  const halfText = `${half / 10n ** BigInt(DEC)}.${(half % 10n ** BigInt(DEC)).toString().padStart(DEC, '0')}`;
  const plus = updateStep(one, 1, 'amount', halfText);
  const r2 = validatePlan(plus, opts);
  assert.equal(r2.ok, false);
  assert.equal(r2.totalBaseUnits, 10n ** BigInt(DEC) + 1n);
  assert.deepEqual(codes(r2), ['steps:-:OVER_CAP']);
});

test('buildLockCalls — N + 1 calls: approve(escrow, total), then one lock per step (ABI selector, signer = approver)', () => {
  const plan = goodPlan();
  const list = buildLockCalls(plan, { escrowAddress: ESCROW, tokenAddress: USDC, decimals: DEC, nowSec: NOW });
  assert.equal(list.length, plan.steps.length + 1);
  for (const c of list) assert.equal(c.value, 0n);
  assert.equal(list[0].to, USDC);
  const ap = ERC20.decodeFunctionData('approve', list[0].data);
  assert.equal(ap.spender, ESCROW);
  assert.equal(ap.amount.toString(), '750000');
  const lockSel = ESCROW_IFACE.getSighash('lock');
  plan.steps.forEach((s, i) => {
    const c = list[i + 1];
    assert.equal(c.to, ESCROW);
    assert.equal(c.data.slice(0, 10), lockSel, 'selector of lock computed from the frozen ABI');
    const args = ESCROW_IFACE.decodeFunctionData('lock', c.data);
    assert.equal(args.beneficiary, s.trade);
    assert.equal(args.amount.toString(), parseAmount(s.amount, DEC).value.toString());
    assert.equal(args.signer, ME, 'the approver signs');
    assert.ok(args.deadline.toNumber() > NOW, 'absolute deadline in the future');
    assert.equal(args.deadline.toNumber(), absoluteDeadline(s.deadlineMinutes, NOW));
  });
  assert.throws(() => buildLockCalls({ ...plan, name: '' }, { escrowAddress: ESCROW, tokenAddress: USDC, decimals: DEC, nowSec: NOW }), /EMPTY_NAME/);
});

test('APPROVER_IS_PAYER: Who approves equal to the wallet that locks is refused (any case), before any call is built', () => {
  const plan = goodPlan();
  assert.deepEqual(codes(validatePlan(plan, { ...opts, payer: ME.toLowerCase() })), ['approver:-:APPROVER_IS_PAYER']);
  assert.deepEqual(validatePlan(plan, { ...opts, payer: T1 }).errors, [], 'another payer: ok');
  assert.deepEqual(validatePlan(plan, opts).errors, [], 'payer unknown (not connected): not checked');
  assert.throws(() => buildLockCalls(plan, { escrowAddress: ESCROW, tokenAddress: USDC, decimals: DEC, nowSec: NOW, payer: ME }), /APPROVER_IS_PAYER/);
});

test('escrowIdsFromReceipts — ids of fake FundsLocked logs, in order, other logs ignored', () => {
  const ev = ESCROW_IFACE.getEvent('FundsLocked');
  const log = (id, beneficiary) => ESCROW_IFACE.encodeEventLog(ev, [id, ME, beneficiary, 1000]);
  const lockLog = (id, b) => ({ address: ESCROW, ...log(id, b) });
  const terms = ESCROW_IFACE.encodeEventLog(ESCROW_IFACE.getEvent('EscrowTermsSet'), [41, ME, NOW + 60]);
  const receipts = [
    { logs: [{ address: USDC, topics: [ethers.utils.id('Approval(address,address,uint256)')], data: '0x' }] },
    { logs: [{ address: ESCROW, ...terms }, lockLog(41, T1)] },
    { logs: [lockLog(42, T2)] },
    { logs: [lockLog(43, T1), lockLog(43, T1)] },
  ];
  assert.deepEqual(escrowIdsFromReceipts(receipts), [41, 42, 43]);
  assert.deepEqual(escrowIdsFromReceipts(receipts, { escrowAddress: ESCROW, topic0: ESCROW_IFACE.getEventTopic('FundsLocked') }), [41, 42, 43]);
  assert.deepEqual(escrowIdsFromReceipts(receipts, { escrowAddress: USDC }), []);
});

test('FundsLocked is recognised by its topic0 from the frozen ABI; another four-topic event is never read as a lock', () => {
  assert.equal(fundsLockedTopic(), ESCROW_IFACE.getEventTopic('FundsLocked'));
  const VER = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'ProofVerifier.json')));
  // MilestoneVerified has four topics too (escrowId, proofHash, signer indexed): emitted at the escrow address on
  // purpose, it must be ignored, with or without escrowAddress.
  const fake = { address: ESCROW, ...VER.encodeEventLog(VER.getEvent('MilestoneVerified'), [99, ethers.constants.HashZero, ME, ME]) };
  assert.equal(fake.topics.length, 4);
  const lock = { address: ESCROW, ...ESCROW_IFACE.encodeEventLog(ESCROW_IFACE.getEvent('FundsLocked'), [7, ME, T1, 1000]) };
  assert.deepEqual(escrowIdsFromReceipts([{ logs: [fake, lock] }]), [7]);
  assert.deepEqual(escrowIdsFromReceipts([{ logs: [fake, lock] }], { escrowAddress: ESCROW }), [7]);
  assert.deepEqual(escrowIdsFromReceipts([{ logs: [fake] }]), []);
});

test('labels with ":", "&", "%", a line break and non-ASCII text round-trip; long labels are bounded', () => {
  const plan = goodPlan();
  const labels = ['Phase 1: walls & roof', 'Line one\nline two', 'Façade – 100% done ✓'];
  const p = { ...plan, name: 'A: b & c', steps: labels.map((label, i) => ({ ...plan.steps[i % 2], label })) };
  const hash = planToHash(p, [1, 2, 3]);
  const back = planFromHash(hash);
  assert.equal(back.name, 'A: b & c');
  assert.deepEqual(back.steps.map((s) => s.label), labels);
  assert.deepEqual(back.steps.map((s) => s.escrowId), [1, 2, 3]);
  const long = 'x'.repeat(MAX_LABEL_LENGTH + 1);
  assert.deepEqual(codes(validatePlan(updateStep(plan, 0, 'label', long), opts)), ['steps:0:LABEL_TOO_LONG']);
  assert.equal(validatePlan(updateStep(plan, 0, 'label', 'x'.repeat(MAX_LABEL_LENGTH)), opts).ok, true);
  assert.equal(planFromHash(planToHash({ ...p, steps: [{ label: long }] }, [1])), null, 'a forged long label is refused');
  assert.equal(planFromHash('#/plan/yours?n=x&s=1%3A%25E0%25A4'), null, 'a malformed escape is refused');
});

test('a plan without steps has its own code; the total counts only the valid amounts', () => {
  assert.deepEqual(codes(validatePlan({ ...goodPlan(), steps: [] }, opts)), ['steps:-:NO_STEPS']);
  const r = validatePlan(updateStep(goodPlan(), 0, 'amount', 'abc'), opts);
  assert.equal(r.ok, false);
  assert.equal(r.totalBaseUnits, 500_000n, 'only the valid step (0.5) is counted; the invalid one carries its error');
  assert.deepEqual(codes(r), ['steps:0:INVALID_AMOUNT']);
});

test('planFromHash(planToHash(...)) is the identity on name, labels and ids; the URL holds no address', () => {
  const plan = { ...goodPlan(), name: 'My pool: phase 2 & more' };
  plan.steps = [{ ...plan.steps[0], label: 'Deck: wood + stain' }, plan.steps[1]];
  const hash = planToHash(plan, [165, 166]);
  assert.match(hash, /^#\/plan\/yours\?/);
  assert.doesNotMatch(hash, /0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(hash.toLowerCase(), new RegExp(T1.slice(2).toLowerCase()));
  const back = planFromHash(hash);
  assert.equal(back.name, plan.name);
  assert.deepEqual(back.steps.map((s) => ({ ...s })), [{ label: 'Deck: wood + stain', escrowId: 165 }, { label: 'Worktop', escrowId: 166 }]);
  assert.equal(planFromHash('#/plan/yours?n=x'), null, 'no step');
  assert.equal(planFromHash('#/plan/yours?n=x&s=abc'), null, 'malformed step');
  assert.equal(planFromHash('#/scenario/P1'), null);
});

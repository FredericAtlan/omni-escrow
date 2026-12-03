// Penalty ladder of a signed plan (logic/signed-plan-ladder.js): tranches, escrows, builder plan, proof fingerprint,
// outcome, limits and approval order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3.js';
import {
  stepLadder, ladderEscrows, ladderToBuilderPlan, stepProofHash, ladderOutcome,
  maxTranchesFor, maxStepsFor, approvalQueue,
} from '../apps/web/src/logic/signed-plan-ladder.js';
import { validatePlan } from '../apps/web/src/logic/plan-builder.js';
import { t } from '../apps/web/src/copy/en.js';

const H = '0x' + '11'.repeat(20);
const T = '0x' + '22'.repeat(20);
const P = '0x' + '33'.repeat(20);
const NOW = 1_000_000;
const PLAN_HASH = '0x' + 'ab'.repeat(32);
const STATUS = { LOCKED: 'LOCKED', PAID: 'PAID', REFUNDED: 'REFUNDED', DEADLINE_PASSED: 'DEADLINE_PASSED' };

/** Plan of the brief: one step 0.50, plannedMinutes 30, finalMinutes 60, 2 tranches of 5 %, every 10 minutes. */
const plan = Object.freeze({
  v: 1,
  chainId: 11155111,
  escrow: '0x' + '44'.repeat(20),
  name: 'Kitchen',
  homeowner: H,
  trade: T,
  approver: P,
  steps: [{ label: 'Cabinet', amount: '0.50', plannedMinutes: 30, finalMinutes: 60 }],
  penalty: { tranches: 2, percent: 5, everyMinutes: 10 },
  revision: 1,
  previous: null,
});

const twoSteps = Object.freeze({
  ...plan,
  steps: [
    { label: 'Cabinet', amount: '0.50', plannedMinutes: 30, finalMinutes: 60 },
    { label: 'Floor', amount: '1.00', plannedMinutes: 30, finalMinutes: 90 },
  ],
});

test('stepLadder: the principal and the tranches add up to the amount', () => {
  const l = stepLadder(500_000n, { tranches: 2, percent: 5 });
  assert.equal(l.main, 450_000n);
  assert.deepEqual([...l.tranches], [25_000n, 25_000n]);
  assert.equal(l.main + l.tranches.reduce((a, b) => a + b, 0n), 500_000n);

  const odd = stepLadder(333_333n, { tranches: 3, percent: 7 });
  assert.deepEqual([...odd.tranches], [23_333n, 23_333n, 23_333n]);
  assert.equal(odd.main + odd.tranches.reduce((a, b) => a + b, 0n), 333_333n);
});

test('stepLadder: no tranche leaves the whole amount as principal', () => {
  const l = stepLadder(500_000n, { tranches: 0, percent: 5 });
  assert.equal(l.main, 500_000n);
  assert.deepEqual([...l.tranches], []);
});

test('ladderEscrows: principal then tranches, with deadlines and labels', () => {
  const escrows = ladderEscrows(plan, 6);
  assert.equal(escrows.length, 3);
  assert.deepEqual(escrows.map((e) => e.kind), ['main', 'tranche', 'tranche']);
  assert.deepEqual(escrows.map((e) => e.deadlineMinutes), [60, 30, 40]);
  assert.deepEqual(escrows.map((e) => e.tranche), [0, 1, 2]);
  assert.deepEqual(escrows.map((e) => e.label), [
    'Cabinet',
    t('signed.ladder.tranche', { label: 'Cabinet', n: 1, total: 2 }),
    t('signed.ladder.tranche', { label: 'Cabinet', n: 2, total: 2 }),
  ]);
  assert.equal(escrows[1].label, 'Cabinet · on time 1/2');
  assert.equal(escrows[2].label, 'Cabinet · on time 2/2');
  assert.ok(Object.isFrozen(escrows));
  assert.ok(Object.isFrozen(escrows[0]));
});

test('ladderEscrows: two steps keep the blocking order principal, tranches, principal, tranches', () => {
  const escrows = ladderEscrows(twoSteps, 6);
  assert.deepEqual(escrows.map((e) => `${e.stepIndex}:${e.kind}`), [
    '0:main', '0:tranche', '0:tranche', '1:main', '1:tranche', '1:tranche',
  ]);
});

test('ladderToBuilderPlan: accepted by validatePlan, exact amounts, approval third', () => {
  const builder = ladderToBuilderPlan(plan, 6);
  assert.equal(builder.approval, 'third');
  assert.equal(builder.approver, P);
  assert.equal(builder.name, 'Kitchen');
  assert.deepEqual(builder.steps.map((s) => s.amount), ['0.45', '0.025', '0.025']);
  assert.deepEqual(builder.steps.map((s) => s.deadlineMinutes), [60, 30, 40]);
  assert.ok(builder.steps.every((s) => s.trade === T));
  const check = validatePlan(builder, { decimals: 6, capBaseUnits: 1_000_000n, nowSec: NOW, payer: H });
  assert.equal(check.ok, true, JSON.stringify(check.errors));
  assert.equal(check.totalBaseUnits, 500_000n);
});

test('stepProofHash: 0x + 64 hex, changes with the fingerprint and with the escrow id', () => {
  const h = stepProofHash(PLAN_HASH, 7);
  assert.match(h, /^0x[0-9a-f]{64}$/);
  assert.notEqual(h, stepProofHash('0x' + 'cd'.repeat(32), 7));
  assert.notEqual(h, stepProofHash(PLAN_HASH, 8));
});

test('stepProofHash: keccak-256 of the 64 bytes built by hand', () => {
  const bytes = new Uint8Array(64);
  bytes.set(Buffer.from('ab'.repeat(32), 'hex'), 0);
  bytes[63] = 7;
  const expected = '0x' + Buffer.from(keccak_256(bytes)).toString('hex');
  assert.equal(stepProofHash(PLAN_HASH, 7), expected);
});

test('ladderOutcome: all PAID', () => {
  const out = ladderOutcome(plan, 6, [STATUS.PAID, STATUS.PAID, STATUS.PAID]);
  assert.equal(out.paid, 500_000n);
  assert.equal(out.returned, 0n);
  assert.equal(out.pending, 0n);
  assert.equal(out.steps[0].lateTranches, 0);
  assert.equal(out.steps[0].closed, true);
});

test('ladderOutcome: principal PAID, first tranche REFUNDED, second PAID', () => {
  const out = ladderOutcome(plan, 6, [STATUS.PAID, STATUS.REFUNDED, STATUS.PAID]);
  assert.equal(out.paid, 475_000n);
  assert.equal(out.returned, 25_000n);
  assert.equal(out.steps[0].lateTranches, 1);
  assert.equal(out.steps[0].closed, true);
});

test('ladderOutcome: all REFUNDED, and null statuses are pending', () => {
  const refunded = ladderOutcome(plan, 6, [STATUS.REFUNDED, STATUS.REFUNDED, STATUS.REFUNDED]);
  assert.equal(refunded.returned, 500_000n);
  assert.equal(refunded.steps[0].lateTranches, 2);

  const open = ladderOutcome(plan, 6, [null, null, null]);
  assert.equal(open.pending, 500_000n);
  assert.equal(open.paid, 0n);
  assert.equal(open.returned, 0n);
  assert.equal(open.steps[0].closed, false);
});

test('ladderOutcome: DEADLINE_PASSED tranche counts as late', () => {
  const out = ladderOutcome(plan, 6, [STATUS.PAID, STATUS.DEADLINE_PASSED, STATUS.PAID]);
  assert.equal(out.steps[0].lateTranches, 1);
});

test('maxTranchesFor and maxStepsFor keep steps × (1 + tranches) within 10', () => {
  assert.equal(maxTranchesFor(1), 3);
  assert.equal(maxTranchesFor(2), 3);
  assert.equal(maxTranchesFor(3), 2);
  assert.equal(maxTranchesFor(4), 1);

  assert.equal(maxStepsFor(0), 4);
  assert.equal(maxStepsFor(1), 4);
  assert.equal(maxStepsFor(2), 3);
  assert.equal(maxStepsFor(3), 2);

  for (let steps = 1; steps <= 4; steps += 1) {
    const k = maxTranchesFor(steps);
    assert.ok(steps * (1 + k) <= 10, `steps ${steps}, tranches ${k}`);
  }
  for (let k = 0; k <= 3; k += 1) {
    const steps = maxStepsFor(k);
    assert.ok(steps * (1 + k) <= 10, `tranches ${k}, steps ${steps}`);
  }
});

test('approvalQueue: a tranche too close is skipped, the rest is sent with tranches first and the principal last', () => {
  const entries = [
    { escrowId: 1, kind: 'main', deadline: NOW + 1800, status: STATUS.LOCKED },
    { escrowId: 2, kind: 'tranche', deadline: NOW + 10, status: STATUS.LOCKED },
    { escrowId: 3, kind: 'tranche', deadline: NOW + 300, status: STATUS.LOCKED },
  ];
  const q = approvalQueue(entries, NOW);
  assert.deepEqual(q.send.map((e) => e.escrowId), [3, 1]);
  assert.deepEqual(q.skipped.map((e) => e.escrowId), [2]);
});

test('approvalQueue: only LOCKED escrows are kept, the principal stays last', () => {
  const entries = [
    { escrowId: 1, kind: 'main', deadline: NOW + 100, status: STATUS.LOCKED },
    { escrowId: 2, kind: 'tranche', deadline: NOW + 500, status: STATUS.LOCKED },
    { escrowId: 4, kind: 'tranche', deadline: NOW + 200, status: STATUS.PAID },
    { escrowId: 5, kind: 'main', deadline: NOW + 900, status: STATUS.REFUNDED },
  ];
  const q = approvalQueue(entries, NOW);
  const seen = [...q.send, ...q.skipped].map((e) => e.escrowId);
  assert.equal(seen.includes(4), false);
  assert.equal(seen.includes(5), false);
  assert.deepEqual(q.send.map((e) => e.escrowId), [2, 1]);
  assert.equal(q.send[q.send.length - 1].kind, 'main');
  assert.deepEqual(q.skipped, []);
});

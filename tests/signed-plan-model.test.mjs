// Signed plan, data model (apps/web/src/logic/signed-plan.js): shape, normalization, validation codes, canonical text,
// fingerprint and revisions. Contract: the signed-plan contract, sections 4.1 and 4.2.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SIGNED_PLAN_VERSION,
  MAX_SIGNED_STEPS,
  MAX_TRANCHES,
  MIN_ESCROW_BASE_UNITS,
  MAX_NAME_LENGTH,
  MAX_STEP_LABEL_LENGTH,
  emptySignedPlan,
  normalizeSignedPlan,
  validateSignedPlan,
  canonicalJson,
  planHash,
  reviseSignedPlan,
  planTotalBaseUnits,
} from '../apps/web/src/logic/signed-plan.js';

const HOME = '0x' + '11'.repeat(20);
const TRADE = '0x' + '22'.repeat(20);
const APPROVER = '0x' + '33'.repeat(20);
const ESCROW = '0x' + '44'.repeat(20);
const ZERO = '0x' + '00'.repeat(20);
const OPTS = { decimals: 6, capBaseUnits: 1_000_000n };
const KEYS = ['v', 'chainId', 'escrow', 'name', 'homeowner', 'trade', 'approver', 'steps', 'penalty', 'revision', 'previous'];

const BASE = {
  v: 1,
  chainId: 11155111,
  escrow: ESCROW,
  name: 'Kitchen',
  homeowner: HOME,
  trade: TRADE,
  approver: APPROVER,
  steps: [
    { label: 'Cabinet', amount: '0.40', plannedMinutes: 30, finalMinutes: 60 },
    { label: 'Tiles', amount: '0.30', plannedMinutes: 30, finalMinutes: 60 },
  ],
  penalty: { tranches: 2, percent: 5, everyMinutes: 10 },
  revision: 1,
  previous: null,
};

const plan = (over = {}) => ({ ...structuredClone(BASE), ...over });
const step = (over = {}) => ({ ...structuredClone(BASE.steps[0]), ...over });
const check = (over = {}, opts = OPTS) => validateSignedPlan(plan(over), opts);
const codes = (result) => result.errors.map((e) => e.code);
const hasError = (result, code, field) => result.errors.some((e) => e.code === code && (field === undefined || e.field === field));

test('emptySignedPlan has the shape of the contract and normalizeSignedPlan leaves it unchanged', () => {
  const empty = emptySignedPlan({ escrow: ESCROW, homeowner: HOME });
  assert.deepEqual(Object.keys(empty), KEYS);
  assert.equal(empty.v, SIGNED_PLAN_VERSION);
  assert.equal(empty.chainId, 11155111);
  assert.equal(empty.escrow, ESCROW);
  assert.equal(empty.homeowner, HOME);
  assert.equal(empty.revision, 1);
  assert.equal(empty.previous, null);
  assert.deepEqual(empty.penalty, { tranches: 2, percent: 5, everyMinutes: 10 });
  assert.equal(empty.steps.length, 1);
  assert.deepEqual(normalizeSignedPlan(empty), empty);
  assert.ok(Object.isFrozen(empty) && Object.isFrozen(empty.steps) && Object.isFrozen(empty.penalty));
});

test('normalizeSignedPlan lower-cases addresses, trims texts and keeps canonical key order', () => {
  const messy = {
    penalty: { everyMinutes: 10, percent: 5, tranches: 2 },
    steps: [{ finalMinutes: 60, plannedMinutes: 30, amount: ' 0.40 ', label: '  Cabinet ' }],
    previous: null,
    revision: 1,
    approver: APPROVER.toUpperCase().replace('0X', '0x'),
    trade: '  ' + TRADE.toUpperCase().replace('0X', '0x') + ' ',
    homeowner: HOME.toUpperCase().replace('0X', '0x'),
    name: '  Kitchen  ',
    escrow: ESCROW.toUpperCase().replace('0X', '0x'),
    chainId: 11155111,
    v: 1,
    unknownKey: 'dropped',
  };
  const out = normalizeSignedPlan(messy);
  assert.deepEqual(Object.keys(out), KEYS);
  assert.equal(out.escrow, ESCROW);
  assert.equal(out.homeowner, HOME);
  assert.equal(out.trade, TRADE);
  assert.equal(out.approver, APPROVER);
  assert.equal(out.name, 'Kitchen');
  assert.deepEqual(out.steps, [{ label: 'Cabinet', amount: '0.40', plannedMinutes: 30, finalMinutes: 60 }]);
  assert.deepEqual(Object.keys(out.steps[0]), ['label', 'amount', 'plannedMinutes', 'finalMinutes']);
});

test('normalizeSignedPlan returns null for anything that is not a plan', () => {
  assert.equal(normalizeSignedPlan(null), null);
  assert.equal(normalizeSignedPlan({}), null);
  const { steps, ...noSteps } = BASE;
  assert.equal(normalizeSignedPlan(noSteps), null);
  assert.equal(normalizeSignedPlan(plan({ steps: [{ ...BASE.steps[0], amount: 0.4 }] })), null);
  assert.equal(normalizeSignedPlan(plan({ steps: [{ ...BASE.steps[0], plannedMinutes: '30' }] })), null);
  assert.equal(normalizeSignedPlan(plan({ penalty: null })), null);
});

test('a valid plan has no error and its total is the sum of its steps in base units', () => {
  const result = check();
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.totalBaseUnits, 700_000n);
  assert.equal(planTotalBaseUnits(BASE, 6), 700_000n);
  assert.equal(planTotalBaseUnits(plan({ steps: [step({ amount: 'x' })] }), 6), 0n);
});

test('EMPTY_NAME and NAME_TOO_LONG', () => {
  assert.ok(hasError(check({ name: '   ' }), 'EMPTY_NAME', 'name'));
  assert.ok(hasError(check({ name: 'n'.repeat(MAX_NAME_LENGTH + 1) }), 'NAME_TOO_LONG', 'name'));
  assert.ok(check({ name: 'n'.repeat(MAX_NAME_LENGTH) }).ok);
});

test('INVALID_ADDRESS and ZERO_ADDRESS on the four addresses', () => {
  assert.ok(hasError(check({ homeowner: '0x1234' }), 'INVALID_ADDRESS', 'homeowner'));
  assert.ok(hasError(check({ escrow: 'not an address' }), 'INVALID_ADDRESS', 'escrow'));
  assert.ok(hasError(check({ trade: ZERO }), 'ZERO_ADDRESS', 'trade'));
  assert.ok(hasError(check({ approver: ZERO }), 'ZERO_ADDRESS', 'approver'));
  assert.ok(hasError(check({ escrow: ZERO }), 'ZERO_ADDRESS', 'escrow'));
});

test('PARTIES_NOT_DISTINCT, whatever the case of the addresses', () => {
  assert.ok(hasError(check({ approver: HOME.toUpperCase().replace('0X', '0x') }), 'PARTIES_NOT_DISTINCT', 'parties'));
  assert.ok(hasError(check({ trade: HOME }), 'PARTIES_NOT_DISTINCT', 'parties'));
});

test('NO_STEPS and TOO_MANY_STEPS', () => {
  assert.ok(hasError(check({ steps: [] }), 'NO_STEPS', 'steps'));
  const five = Array.from({ length: MAX_SIGNED_STEPS + 1 }, () => step({ amount: '0.10' }));
  assert.ok(hasError(check({ steps: five }), 'TOO_MANY_STEPS', 'steps'));
});

test('EMPTY_LABEL and LABEL_TOO_LONG', () => {
  assert.ok(hasError(check({ steps: [step({ label: ' ' }), BASE.steps[1]] }), 'EMPTY_LABEL', 'steps'));
  const r = check({ steps: [step({ label: 'l'.repeat(MAX_STEP_LABEL_LENGTH + 1) }), BASE.steps[1]] });
  assert.ok(hasError(r, 'LABEL_TOO_LONG', 'steps'));
  assert.equal(r.errors.find((e) => e.code === 'LABEL_TOO_LONG').index, 0);
});

test('INVALID_AMOUNT, ZERO_AMOUNT and TOO_MANY_DECIMALS come from parseAmount', () => {
  assert.ok(hasError(check({ steps: [step({ amount: 'abc' }), BASE.steps[1]] }), 'INVALID_AMOUNT', 'steps'));
  assert.ok(hasError(check({ steps: [step({ amount: '0' }), BASE.steps[1]] }), 'ZERO_AMOUNT', 'steps'));
  assert.ok(hasError(check({ steps: [step({ amount: '0.0000001' }), BASE.steps[1]] }), 'TOO_MANY_DECIMALS', 'steps'));
});

test('INVALID_DATES: planned minutes must be an integer of at least 2, final minutes an integer', () => {
  const r1 = check({ steps: [step({ plannedMinutes: 1 }), BASE.steps[1]] });
  assert.ok(hasError(r1, 'INVALID_DATES', 'steps'));
  assert.equal(r1.errors.find((e) => e.code === 'INVALID_DATES').index, 0);
  assert.ok(hasError(check({ steps: [step({ plannedMinutes: 30.5 }), BASE.steps[1]] }), 'INVALID_DATES', 'steps'));
  assert.ok(hasError(check({ steps: [step({ finalMinutes: 60.5 }), BASE.steps[1]] }), 'INVALID_DATES', 'steps'));
});

test('FINAL_BEFORE_LAST_TRANCHE: the last tranche must fall before the final deadline, and with no tranche the planned date before it', () => {
  // Two tranches every 10 minutes after 30: the last one is at 40, so a final deadline at 40 is too early.
  const r = check({ steps: [step({ finalMinutes: 40 }), BASE.steps[1]] });
  assert.ok(check({ steps: [step({ finalMinutes: 41 }), BASE.steps[1]] }).ok);
  assert.ok(hasError(r, 'FINAL_BEFORE_LAST_TRANCHE', 'steps'));
  assert.equal(r.errors.find((e) => e.code === 'FINAL_BEFORE_LAST_TRANCHE').index, 0);
  const none = { penalty: { tranches: 0, percent: 5, everyMinutes: 10 }, steps: [step({ plannedMinutes: 60, finalMinutes: 50 }), BASE.steps[1]] };
  assert.ok(hasError(check(none), 'FINAL_BEFORE_LAST_TRANCHE', 'steps'));
});

test('INVALID_PENALTY: tranches outside 0..3, or percent and every-minutes outside their range when tranches > 0', () => {
  assert.ok(hasError(check({ penalty: { tranches: MAX_TRANCHES + 1, percent: 5, everyMinutes: 10 } }), 'INVALID_PENALTY', 'penalty'));
  assert.ok(hasError(check({ penalty: { tranches: 2, percent: 0, everyMinutes: 10 } }), 'INVALID_PENALTY', 'penalty'));
  assert.ok(hasError(check({ penalty: { tranches: 2, percent: 21, everyMinutes: 10 } }), 'INVALID_PENALTY', 'penalty'));
  assert.ok(hasError(check({ penalty: { tranches: 2, percent: 5, everyMinutes: 0 } }), 'INVALID_PENALTY', 'penalty'));
  // With no tranche, percent and everyMinutes are ignored.
  assert.ok(check({ penalty: { tranches: 0, percent: 0, everyMinutes: 0 }, steps: [step({ finalMinutes: 60 }), BASE.steps[1]] }).ok);
});

test('PENALTY_OVER_HALF: tranches × percent above 50', () => {
  const r = check({ penalty: { tranches: 3, percent: 20, everyMinutes: 10 } });
  assert.ok(hasError(r, 'PENALTY_OVER_HALF', 'penalty'));
  assert.equal(codes(r).filter((c) => c === 'INVALID_PENALTY').length, 0);
});

test('PART_BELOW_MINIMUM: a 0.05 step with two tranches of 5 % has 2 500-unit tranches', () => {
  const r = check({ steps: [step({ amount: '0.05' }), BASE.steps[1]] });
  assert.ok(hasError(r, 'PART_BELOW_MINIMUM', 'steps'));
  assert.equal(r.errors.find((e) => e.code === 'PART_BELOW_MINIMUM').index, 0);
  assert.equal(MIN_ESCROW_BASE_UNITS, 10_000n);
  // 0.20 gives tranches of 10 000 units: no error.
  assert.ok(check({ steps: [step({ amount: '0.20' }), BASE.steps[1]] }).ok);
});

test('TOO_MANY_ESCROWS: steps × (1 + tranches) above 10', () => {
  // Four steps of 0.20 with three tranches: 4 × 4 = 16 escrows, all other rules respected.
  const four = Array.from({ length: 4 }, (_, i) => step({ label: `S${i}`, amount: '0.20', plannedMinutes: 30, finalMinutes: 60 }));
  const r = check({ steps: four, penalty: { tranches: 3, percent: 5, everyMinutes: 10 } });
  assert.ok(hasError(r, 'TOO_MANY_ESCROWS', 'steps'));
  assert.equal(codes(r).filter((c) => c !== 'TOO_MANY_ESCROWS').length, 0);
});

test('OVER_CAP: total above the cap', () => {
  assert.ok(hasError(check({}, { decimals: 6, capBaseUnits: 100_000n }), 'OVER_CAP', 'steps'));
});

test('INVALID_REVISION: revision outside 1..99, previous missing or set on the first version', () => {
  assert.ok(hasError(check({ revision: 0 }), 'INVALID_REVISION', 'revision'));
  assert.ok(hasError(check({ revision: 100 }), 'INVALID_REVISION', 'revision'));
  assert.ok(hasError(check({ revision: 2, previous: null }), 'INVALID_REVISION', 'revision'));
  assert.ok(hasError(check({ revision: 2, previous: '0x1234' }), 'INVALID_REVISION', 'revision'));
  assert.ok(hasError(check({ revision: 1, previous: '0x' + 'ab'.repeat(32) }), 'INVALID_REVISION', 'revision'));
  assert.ok(check({ revision: 2, previous: '0x' + 'ab'.repeat(32) }).ok);
});

test('canonicalJson gives the same text whatever the key order, without spaces', () => {
  const reversed = Object.fromEntries(Object.entries(BASE).reverse());
  reversed.steps = BASE.steps.map((s) => Object.fromEntries(Object.entries(s).reverse()));
  reversed.penalty = Object.fromEntries(Object.entries(BASE.penalty).reverse());
  const text = canonicalJson(BASE);
  assert.equal(canonicalJson(reversed), text);
  assert.equal(text.includes(' '), false);
  assert.ok(text.startsWith('{"v":1,"chainId":11155111,"escrow":"'));
  assert.equal(JSON.parse(text).steps[0].label, 'Cabinet');
});

test('planHash is 0x + 64 hex, changes with amounts, dates, addresses and name, and ignores address case', () => {
  const h = planHash(BASE);
  assert.match(h, /^0x[0-9a-f]{64}$/);
  assert.notEqual(planHash(plan({ steps: [step({ amount: '0.41' }), BASE.steps[1]] })), h);
  assert.notEqual(planHash(plan({ steps: [step({ plannedMinutes: 31 }), BASE.steps[1]] })), h);
  assert.notEqual(planHash(plan({ trade: '0x' + '55'.repeat(20) })), h);
  assert.notEqual(planHash(plan({ name: 'Bathroom' })), h);
  assert.equal(planHash(plan({ homeowner: HOME.toUpperCase().replace('0X', '0x') })), h);
});

test('reviseSignedPlan: revision + 1, previous is the fingerprint of the old version, fixed keys ignored', () => {
  const next = reviseSignedPlan(BASE, { name: 'Bathroom', escrow: '0x' + '66'.repeat(20), revision: 9, previous: '0x' + 'cd'.repeat(32), chainId: 1 });
  assert.equal(next.revision, 2);
  assert.equal(next.previous, planHash(BASE));
  assert.equal(next.name, 'Bathroom');
  assert.equal(next.escrow, ESCROW);
  assert.equal(next.chainId, 11155111);
  assert.equal(next.v, 1);
  assert.deepEqual(Object.keys(next), KEYS);
  assert.ok(validateSignedPlan(next, OPTS).ok);
  assert.equal(reviseSignedPlan(next, {}).previous, planHash(next));
  assert.ok(Object.isFrozen(next));
});

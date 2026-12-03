// Compact link of a signed plan agreement (logic/signed-plan-link.js): round trips, alphabet, size, rejections.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_AGREEMENT_CHARS, encodeAgreement, decodeAgreement, signHash, agreementFromSignHash, withAgreement,
  agreementFromTracking,
} from '../apps/web/src/logic/signed-plan-link.js';
import { planFromHash } from '../apps/web/src/logic/plan-builder.js';

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const C = '0x' + '33'.repeat(20);
const E = '0x' + 'ab'.repeat(20);
const H = '0x' + 'cd'.repeat(32);
const sig = (b) => '0x' + b.repeat(65);

const plan = (over = {}) => ({
  v: 1, chainId: 11155111, escrow: E, name: 'Kitchen', homeowner: A, trade: B, approver: C,
  steps: [
    { label: 'Cabinet', amount: '0.50', plannedMinutes: 30, finalMinutes: 60 },
    { label: 'Tiles', amount: '1', plannedMinutes: 40, finalMinutes: 90 },
  ],
  penalty: { tranches: 2, percent: 5, everyMinutes: 10 }, revision: 1, previous: null, ...over,
});
const agreement = (p = plan(), signatures = { homeowner: sig('aa'), trade: sig('bb'), approver: sig('cc') }) => ({ plan: p, signatures });

test('round trip with a hostile name, 2 steps and 3 signatures', () => {
  const a = agreement(plan({ name: 'Café & bar: \u{1F600}\nline' }));
  assert.deepEqual(decodeAgreement(encodeAgreement(a)), a);
});

test('round trip with previous, without previous, with one or no signature', () => {
  for (const a of [
    agreement(plan({ previous: H, revision: 2 })),
    agreement(plan({ previous: null })),
    agreement(plan(), { trade: sig('bb') }),
    agreement(plan(), {}),
  ]) assert.deepEqual(decodeAgreement(encodeAgreement(a)), a);
});

test('the encoded text only uses the URL-safe alphabet', () => {
  assert.match(encodeAgreement(agreement(plan({ name: 'é&:\u{1F600}\n' }))), /^[A-Za-z0-9_.*-]+$/);
});

test('the biggest ASCII plan stays under 1800 characters', () => {
  const steps = [1, 2, 3, 4].map((i) => ({ label: String(i).repeat(40), amount: '0.123456', plannedMinutes: 100000 + i, finalMinutes: 900000 + i }));
  const a = agreement(plan({ name: 'N'.repeat(60), steps, previous: H }));
  const len = signHash(a).length;
  console.log(`largest link: ${len} characters`);
  assert.ok(len < 1800);
  assert.deepEqual(decodeAgreement(encodeAgreement(a)), a);
});

test('decodeAgreement returns null for malformed input', () => {
  const good = encodeAgreement(agreement());
  const f = good.split('.');
  const mut = (fn) => { const c = [...f]; fn(c); return c.join('.'); };
  const cases = [
    null, undefined, 42, '', '%%%', '2.' + good.slice(2), good + '.x',
    mut((c) => { c[2] = c[2].slice(1); }),
    mut((c) => { c[c.length - 1] = c[c.length - 3].slice(1); }),
    mut((c) => { c[12] = '0'; }), mut((c) => { c[12] = '5'; }),
    mut((c) => { c[14] = '1*2*3'; }),
    'x'.repeat(MAX_AGREEMENT_CHARS + 1),
  ];
  for (const c of cases) assert.equal(decodeAgreement(c), null, String(c).slice(0, 40));
});

test('encodeAgreement throws on invalid input', () => {
  assert.throws(() => encodeAgreement(agreement(plan({ escrow: '0x12' }))));
  assert.throws(() => encodeAgreement(agreement(plan({ name: 'x'.repeat(10000) }))));
  const s = plan().steps[0];
  assert.throws(() => encodeAgreement(agreement(plan({ steps: [s, s, s, s, s] }))));
  assert.throws(() => encodeAgreement(agreement(plan({ steps: [] }))));
  assert.throws(() => encodeAgreement(agreement(plan({ steps: [{ ...s, amount: '1e5' }] }))));
});

test('signHash and agreementFromSignHash round trip, with and without #', () => {
  const a = agreement();
  const h = signHash(a);
  assert.ok(h.startsWith('#/plan/sign?d='));
  assert.deepEqual(agreementFromSignHash(h), a);
  assert.deepEqual(agreementFromSignHash(h.slice(1)), a);
  assert.equal(agreementFromSignHash('#/plan/yours?n=x'), null);
  assert.equal(agreementFromSignHash('#/plan/sign?d=%%%'), null);
});

test('withAgreement keeps the original hash and the plan stays readable', () => {
  const a = agreement();
  const base = '#/plan/yours?n=Kitchen&s=90%3ACabinet';
  const h = withAgreement(base, a);
  assert.ok(h.startsWith(base + '&a='));
  assert.deepEqual(planFromHash(h), planFromHash(base));
  assert.deepEqual(agreementFromTracking(h), a);
  assert.equal(agreementFromTracking(base), null);
});

test('withAgreement twice leaves a single a parameter', () => {
  const base = '#/plan/yours?n=Kitchen&s=90%3ACabinet';
  const twice = withAgreement(withAgreement(base, agreement()), agreement(plan({ revision: 2 }), {}));
  assert.equal(twice.match(/&a=/g).length, 1);
  assert.equal(agreementFromTracking(twice).plan.revision, 2);
});

test('decoded addresses are lowercase even if encoded from uppercase', () => {
  const up = (x) => '0x' + x.slice(2).toUpperCase();
  const out = decodeAgreement(encodeAgreement(agreement(plan({ escrow: up(E), homeowner: up(A) }))));
  assert.equal(out.plan.escrow, E);
  assert.equal(out.plan.homeowner, A);
});

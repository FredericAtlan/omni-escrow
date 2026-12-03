// Banner of the signed plan (logic/signed-plan-banner.js, components/SignedPlanBanner.jsx, its CSS and its copy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bannerView, formatBaseUnits, shortHex } from '../apps/web/src/logic/signed-plan-banner.js';
import { agreementDigest, signatureStatus } from '../apps/web/src/logic/signed-plan-sign.js';
import { planHash } from '../apps/web/src/logic/signed-plan.js';
import { STEP_STATUS } from '../apps/web/src/logic/plan.js';
import { SIGNED_COPY } from '../apps/web/src/copy/en-signed.js';

const hex = (b) => `0x${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
const unhex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((x) => parseInt(x, 16)));
function makeKey() {
  const secret = secp256k1.utils.randomSecretKey();
  return { secret, address: hex(keccak_256(secp256k1.getPublicKey(secret, false).slice(1)).slice(12)) };
}
function sign(digest, key) {
  const raw = secp256k1.sign(unhex(digest), key.secret, { prehash: false, format: 'recovered' });
  const out = new Uint8Array(65);
  out.set(raw.slice(1, 65), 0);
  out[64] = 27 + raw[0];
  return hex(out);
}

const DECIMALS = 6;
const keys = { homeowner: makeKey(), trade: makeKey(), approver: makeKey() };
// One step of 0.50 with two tranches of 5 %: three escrows (principal + 2 tranches).
const plan = {
  v: 1,
  chainId: 11155111,
  escrow: '0x' + '22'.repeat(20),
  name: 'Kitchen',
  homeowner: keys.homeowner.address,
  trade: keys.trade.address,
  approver: keys.approver.address,
  steps: [{ label: 'Cabinet', amount: '0.50', plannedMinutes: 30, finalMinutes: 60 }],
  penalty: { tranches: 2, percent: 5, everyMinutes: 10 },
  revision: 1,
  previous: null,
};
const HASH = planHash(plan);
const signaturesOf = (skip = []) => {
  const d = agreementDigest(plan, HASH);
  const all = { homeowner: sign(d, keys.homeowner), trade: sign(d, keys.trade), approver: sign(d, keys.approver) };
  for (const role of skip) delete all[role];
  return all;
};
const agreement = (skip = []) => ({ plan, signatures: signaturesOf(skip) });
const escrowsWith = (status, count = 3) => Array.from({ length: count }, (_, i) => ({ escrowId: String(i + 1), status }));

test('no agreement, no banner', () => {
  assert.equal(bannerView({ agreement: null }), null);
  assert.equal(bannerView({ agreement: null, decimals: DECIMALS, escrows: escrowsWith(STEP_STATUS.PAID) }), null);
});

test('complete agreement with three paid escrows: complete, matching, paid 0.5 in total', () => {
  const view = bannerView({ agreement: agreement(), decimals: DECIMALS, escrows: escrowsWith(STEP_STATUS.PAID) });
  assert.equal(view.status.complete, true);
  assert.equal(view.matches, true);
  assert.equal(view.outcome.paid, 500_000n);
  assert.equal(view.outcome.returned, 0n);
  assert.equal(view.outcome.pending, 0n);
  assert.equal(view.outcome.steps[0].closed, true);
  assert.equal(view.hash, HASH);
  assert.equal(view.revision, 1);
  assert.deepEqual(view.parties.map((p) => p.role), ['homeowner', 'trade', 'approver']);
  assert.ok(view.parties.every((p) => p.signed));
});

test('two escrows instead of three: no match, no outcome', () => {
  const view = bannerView({ agreement: agreement(), decimals: DECIMALS, escrows: escrowsWith(STEP_STATUS.PAID, 2) });
  assert.equal(view.matches, false);
  assert.equal(view.outcome, null);
});

test('a missing signature is reported for its role only', () => {
  const view = bannerView({ agreement: agreement(['trade']), decimals: DECIMALS, escrows: escrowsWith(STEP_STATUS.LOCKED) });
  assert.equal(view.status.complete, false);
  assert.deepEqual([...view.status.missing], ['trade']);
  const byRole = Object.fromEntries(view.parties.map((p) => [p.role, p.signed]));
  assert.deepEqual(byRole, { homeowner: true, trade: false, approver: true });
});

test('a late tranche and a refund are counted per step', () => {
  const statuses = [STEP_STATUS.PAID, STEP_STATUS.REFUNDED, STEP_STATUS.LOCKED];
  const view = bannerView({
    agreement: agreement(),
    decimals: DECIMALS,
    escrows: statuses.map((status, i) => ({ escrowId: String(i + 1), status })),
  });
  assert.equal(view.outcome.steps[0].lateTranches, 1);
  assert.equal(view.outcome.returned, 25_000n);
  assert.equal(view.outcome.pending, 25_000n);
});

test('formatBaseUnits and shortHex keep exact decimal texts', () => {
  assert.equal(formatBaseUnits(500_000n, 6), '0.5');
  assert.equal(formatBaseUnits(1_000_000n, 6), '1');
  assert.equal(formatBaseUnits(1_050_001n, 6), '1.050001');
  assert.equal(formatBaseUnits(0n, 6), '0');
  assert.equal(formatBaseUnits(7n, 0), '7');
  const long = '0x' + 'ab'.repeat(32).slice(0, 40);
  assert.equal(shortHex(long), `${long.slice(0, 6)}…${long.slice(-4)}`);
  assert.equal(shortHex('0x12'), '0x12');
});

const COMPONENT = readFileSync(new URL('../apps/web/src/components/SignedPlanBanner.jsx', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../apps/web/src/signed-plan-banner.css', import.meta.url), 'utf8');

test('the component renders nothing without a view', () => {
  assert.match(COMPONENT, /if \(!view\) return null;/);
});

test('every banner key used by the component exists in the signed copy', () => {
  const used = [...COMPONENT.matchAll(/'(signed\.banner\.[\w.]+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 15, 'keys are read from the component');
  for (const key of new Set(used)) assert.ok(Object.hasOwn(SIGNED_COPY, key), key);
});

test('the component has no visible text outside t()', () => {
  // A text node between a tag and the next tag would be a literal string in the rendered page.
  assert.doesNotMatch(COMPONENT, />\s*[A-Za-z][^<{}\n]*</);
});

test('the component carries no address, URL or colour literal', () => {
  assert.doesNotMatch(COMPONENT, /0x[0-9a-fA-F]{40}\b/);
  assert.doesNotMatch(COMPONENT, /https?:/);
});

test('the CSS uses no colour literal and only classes of the banner', () => {
  const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(rules, /\b(rgba?|hsla?)\(/);
  assert.doesNotMatch(rules, /:\s*(white|black|red|green|blue|gray|grey)\b/);
  for (const selector of rules.match(/\.[a-z][\w-]*/gi) ?? []) assert.match(selector, /^\.(signed-|is-)/, selector);
});

test('the component imports the banner stylesheet and the icons it uses exist', () => {
  assert.match(COMPONENT, /import '\.\.\/signed-plan-banner\.css';/);
  assert.match(COMPONENT, /name=\{complete \? 'check' : 'cross'\}/);
});

// Review of a signed plan: the pure helpers of the hook (withSignature, withProposal) and the source checks of the hook,
// the component and the stylesheet. JSX files cannot be imported by node, so the hook is loaded from its source with the
// three browser-only imports removed (they are used inside the hook function only, never at load time).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { agreementDigest } from '../apps/web/src/logic/signed-plan-sign.js';
import { planHash } from '../apps/web/src/logic/signed-plan.js';
import { hasCopy } from '../apps/web/src/copy/en.js';

const SRC = new URL('../apps/web/src/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, SRC), 'utf8');

const hookSource = read('hooks/useSignedPlan.js');
const dir = mkdtempSync(join(tmpdir(), 'signed-review-'));
const loadable = hookSource
  .split('\n')
  .filter((line) => !/from 'react'|copy\/en\.js|wallet-connection\.jsx/.test(line))
  .join('\n')
  .replace(/from '\.\.\/logic\/([\w-]+\.js)'/g, (_, f) => `from '${new URL(`logic/${f}`, SRC).href}'`);
const file = join(dir, 'hook.mjs');
writeFileSync(file, loadable);
const { withSignature, withProposal } = await import(pathToFileURL(file).href);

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

const keys = { homeowner: makeKey(), trade: makeKey(), approver: makeKey() };
const stranger = makeKey();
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
const digest = agreementDigest(plan, planHash(plan));

test('withSignature stores a valid Trade signature under trade and keeps the others', () => {
  const homeownerSig = sign(digest, keys.homeowner);
  const tradeSig = sign(digest, keys.trade);
  const next = withSignature({ plan, signatures: { homeowner: homeownerSig } }, keys.trade.address, tradeSig);
  assert.equal(next.signatures.trade, tradeSig);
  assert.equal(next.signatures.homeowner, homeownerSig);
  assert.equal(next.plan, plan);
  assert.ok(Object.isFrozen(next) && Object.isFrozen(next.signatures));
  const upper = `0x${keys.trade.address.slice(2).toUpperCase()}`;
  assert.equal(withSignature({ plan, signatures: {} }, upper, tradeSig).signatures.trade, tradeSig);
});

test('withSignature refuses an account outside the plan', () => {
  assert.throws(() => withSignature({ plan, signatures: {} }, stranger.address, sign(digest, stranger)), { code: 'NOT_PARTY' });
});

test('withSignature refuses the signature of another account', () => {
  assert.throws(() => withSignature({ plan, signatures: {} }, keys.trade.address, sign(digest, keys.approver)), { code: 'BAD_SIGNATURE' });
  assert.throws(() => withSignature({ plan, signatures: {} }, keys.trade.address, '0x12'), { code: 'BAD_SIGNATURE' });
});

test('withProposal replaces the plan and clears every signature', () => {
  const agreement = { plan, signatures: { homeowner: sign(digest, keys.homeowner), trade: sign(digest, keys.trade) } };
  const nextPlan = { ...plan, revision: 2, previous: planHash(plan) };
  const next = withProposal(agreement, nextPlan);
  assert.equal(next.plan, nextPlan);
  assert.deepEqual(next.signatures, {});
  assert.ok(Object.isFrozen(next));
});

test('hook source: chain checked before the request, one typed-data request, no transaction, no effect signing', () => {
  assert.ok(hookSource.indexOf('!chainOk') !== -1);
  assert.ok(hookSource.indexOf('!chainOk') < hookSource.indexOf('eth_signTypedData_v4'));
  assert.equal(hookSource.match(/eth_signTypedData_v4/g).length, 1);
  assert.equal(/eth_sendTransaction/.test(hookSource), false);
  assert.equal(/wallet_sendCalls/.test(hookSource), false);
  assert.equal(hookSource.match(/provider\.request/g).length, 1);
  assert.ok(hookSource.includes('signed.review.error.chain'));
  assert.ok(hookSource.includes('signed.review.error.rejected') && /4001/.test(hookSource));
  assert.equal(/useEffect/.test(hookSource), false);
});

test('component source: no literal text, every copy key exists, alert and guarded clipboard', () => {
  const src = read('components/SignedPlanReview.jsx');
  const used = new Set([...src.matchAll(/'(signed\.review\.[A-Za-z.]+)'/g)].map((m) => m[1]));
  for (const status of ['valid', 'missing', 'invalid']) used.add(`signed.review.signature.${status}`);
  for (const role of ['homeowner', 'trade', 'approver']) used.add(`signed.review.party.${role}`);
  assert.ok(used.size > 10);
  for (const key of used) assert.ok(hasCopy(key), `missing copy key ${key}`);
  for (const m of hookSource.matchAll(/'(signed\.review\.[A-Za-z.]+)'/g)) assert.ok(hasCopy(m[1]), m[1]);
  // No text node written in the markup: every visible string is a copy lookup or an expression.
  assert.equal(/>\s*[A-Za-z][^<>{}]*</.test(src.replace(/=>/g, '')), false);
  assert.ok(/role="alert"/.test(read('components/SignedPlanScreen.jsx')), 'sign errors are an alert on the page');
  // The buttons moved to 'What to do now' on the page: the review keeps the plan, the signature table and 'Propose a change'.
  const screen = read('components/SignedPlanScreen.jsx');
  assert.ok(/try\s*{\s*await navigator\.clipboard\.writeText/.test(screen));
  assert.ok(/onSwitchChain=\{conn\.switchChain\}/.test(screen) && /onSign=\{state\.sign\}/.test(screen) && /onLock=\{onLock\}/.test(screen));
  assert.equal(/clipboard|switchChain|useWalletConnection|agreementGuide|onLock/.test(src), false);
  assert.ok(/title=\{hash\}/.test(src));
  assert.ok(/import '\.\.\/signed-plan-review\.css'/.test(src));
  assert.equal(/\b0x[0-9a-fA-F]{40}\b|https?:\/\//.test(src + hookSource), false);
});

test('stylesheet has no literal color and only signed- classes', () => {
  const css = read('signed-plan-review.css');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), false);
  for (const sel of css.match(/^\.[\w-]+/gm)) assert.ok(sel.startsWith('.signed-'), sel);
});

test('once the three signatures are there, changing the plan is labelled as such and asks for confirmation', () => {
  const src = readFileSync(new URL('../apps/web/src/components/SignedPlanReview.jsx', import.meta.url), 'utf8');
  assert.match(src, /!status\.complete \|\| window\.confirm\(t\('signed\.review\.confirm\.propose'\)\)/);
  assert.match(src, /status\.complete \? t\('signed\.review\.action\.proposeComplete'\)/);
  assert.match(src, /onClick=\{askPropose\}/);
  for (const k of ['signed.review.action.proposeComplete', 'signed.review.confirm.propose']) assert.ok(hasCopy(k), k);
});

test('page: step bar, four blocks, the buttons in block 4, the first block not done is open', () => {
  const screen = read('components/SignedPlanScreen.jsx');
  assert.match(screen, /<SignedPlanStepBar current=\{active\}/);
  for (const n of [1, 2, 3, 4]) assert.match(screen, new RegExp(`<SignedPlanBlock\\s+n=\\{${n}\\}`));
  assert.match(screen, /const active = \[1, 2, 3, 4\]\.find\(\(n\) => !doneOf\[n\]\)/);
  assert.match(screen, /<SignedPlanActions[\s\S]*onConnect=\{onConnect\}[\s\S]*onSwitchAccount=[\s\S]*onCopy=\{copyLink\}/);
  assert.match(screen, /actionsModel\(\{ plan, status, account, chainOk/);
  assert.match(screen, /fundsNeeds\(plan, \{ decimals, callbackFeeWei: lockFee \?\? FALLBACK_CALLBACK_FEE_WEI \}\)/);
});

test('the funds blocks never understate the ETH needed: a fallback callback fee is used until a wallet reads the real one', () => {
  const src = readFileSync(new URL('../apps/web/src/components/SignedPlanScreen.jsx', import.meta.url), 'utf8');
  assert.match(src, /FALLBACK_CALLBACK_FEE_WEI = 500_000_000_000_000n/);
  assert.equal((src.match(/callbackFeeWei: lockFee \?\? FALLBACK_CALLBACK_FEE_WEI/g) ?? []).length, 2);
  assert.doesNotMatch(src, /lockFee \?\? 0n/);
});

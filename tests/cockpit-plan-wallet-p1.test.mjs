// 'Your wallet' of P1. The pool preset of the 'Plan your own' form, the lock calls built
// from it (frozen ABI), the cap, nothing sent without a click, the routes of 'Your wallet' and 'Test with your
// wallet', and the field validation on blur without any wallet. The visitor address is a random throwaway account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import {
  buildLockCalls, PLAN_CAP_BASE_UNITS, parseAmount, updateStep, validateField, validatePlan,
} from '../apps/web/src/logic/plan-builder.js';
import { POOL_PRESET, POOL_SHORT_DEADLINE_MINUTES, presetById, presetToForm } from '../apps/web/src/logic/plan-preset.js';
import { parseRoute, planNewRoute, PLAN_NEW, routeHash } from '../apps/web/src/logic/routes.js';
import { COPY } from '../apps/web/src/copy/en.js';
import { heroCards } from '../apps/web/src/logic/hero-routes.js';
import { read } from './cockpit-scenario-helpers.mjs';

const ESC = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'DAOEscrow.json')));
const ERC20 = new ethers.utils.Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const DEC = JSON.parse(read('config', 'token.json')).decimals;
const NOW = Math.floor(Date.now() / 1000);
const LABELS = ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover'];

/** EIP-1193 spy: counts every request; any sending method is recorded apart. */
function spyProvider() {
  const requests = [];
  return {
    requests,
    sends: () => requests.filter((r) => /^(eth_sendTransaction|wallet_sendCalls|eth_signTypedData|personal_sign)/.test(r.method)).length,
    request: async (args) => { requests.push(args); return null; },
  };
}

test('presetToForm(POOL_PRESET): 5 imposed steps, 0.30/0.20/0.25/0.15/0.10 (1.00), short heating deadline, visitor homeowner and trades, Who approves to fill', () => {
  const me = ethers.Wallet.createRandom().address;
  const second = ethers.Wallet.createRandom().address;
  assert.equal(POOL_PRESET.scenarioId, 'P1');
  assert.deepEqual(POOL_PRESET.steps.map((s) => s.artisan), ['Pool builder', 'Excavation crew', 'Pool builder', 'Heating installer', 'Pool builder']);
  const form = presetToForm(POOL_PRESET, { visitorAddress: me, now: NOW });
  assert.equal(form.name, 'Pool project');
  assert.deepEqual(form.steps.map((s) => s.label), LABELS);
  assert.deepEqual(form.steps.map((s) => s.amount), ['0.30', '0.20', '0.25', '0.15', '0.10']);
  const total = form.steps.reduce((sum, s) => sum + parseAmount(s.amount, 6).value, 0n);
  assert.equal(total, 1_000_000n, '1.00 test USDC');
  const deadlines = form.steps.map((s) => s.deadlineMinutes);
  assert.equal(deadlines[3], POOL_SHORT_DEADLINE_MINUTES);
  assert.ok(deadlines.every((d, i) => i === 3 || d > deadlines[3]), 'the heating deadline is the shortest');
  assert.ok(form.steps.every((s) => s.trade === me), 'trades = the visitor');
  // Adapted 21/11 (v3, SignerIsPayer): Who approves is no longer the visitor; it is left empty for a second account.
  assert.equal(form.approver, '', 'Who approves: never the visitor');
  // By default the homeowner approves from this tab (approval 'self': a key created at the lock), one wallet is enough.
  assert.equal(form.approval, 'self');
  assert.deepEqual(validatePlan(form, { decimals: DEC, nowSec: NOW, payer: me }).errors, [], 'one wallet: valid as is');
  // A trusted third party: its wallet is checked like any address, and never the visitor's own (SignerIsPayer).
  const third = { ...form, approval: 'third' };
  assert.deepEqual(validatePlan(third, { decimals: DEC, nowSec: NOW }).errors.map((e) => e.code), ['INVALID_ADDRESS']);
  assert.deepEqual(validatePlan({ ...third, approver: me }, { decimals: DEC, nowSec: NOW, payer: me }).errors.map((e) => e.code), ['APPROVER_IS_PAYER']);
  const check = validatePlan({ ...third, approver: second }, { decimals: DEC, nowSec: NOW, payer: me });
  assert.deepEqual(check.errors, [], 'with a second account as Who approves, the preset passes the form validation');
  assert.ok(check.totalBaseUnits <= PLAN_CAP_BASE_UNITS, 'cap included');
  // Without a wallet: empty addresses, the visitor fills them by connecting.
  const anon = presetToForm(POOL_PRESET, {});
  assert.ok(anon.steps.every((s) => s.trade === '') && anon.approver === '');
  // The interface guard stays for any other plan: a trade equal to the approver is refused.
  const plain = { ...form, approver: me, selfTest: false };
  assert.ok(validatePlan(plain, { decimals: DEC, nowSec: NOW }).errors.some((e) => e.code === 'TRADE_IS_APPROVER'));
});

test('lock calls of the preset follow the frozen ABI; over the cap is refused; nothing is sent without the click', () => {
  const me = ethers.Wallet.createRandom().address;
  const escrowAddress = ethers.Wallet.createRandom().address;
  const tokenAddress = ethers.Wallet.createRandom().address;
  const wallet = spyProvider();
  const second = ethers.Wallet.createRandom().address;
  const form = { ...presetToForm(POOL_PRESET, { visitorAddress: me, now: NOW }), approver: second };
  const built = buildLockCalls(form, { escrowAddress, tokenAddress, decimals: DEC, nowSec: NOW, payer: me });
  assert.equal(built.length, 6, 'approve of the total + one lock per step');
  assert.equal(built[0].to, tokenAddress);
  assert.equal(ERC20.decodeFunctionData('approve', built[0].data).amount.toString(), (10n ** BigInt(DEC)).toString());
  const amounts = ['0.30', '0.20', '0.25', '0.15', '0.10'].map((a) => parseAmount(a, DEC).value.toString());
  built.slice(1).forEach((c, i) => {
    assert.equal(c.to, escrowAddress);
    assert.equal(c.data.slice(0, 10), ESC.getSighash('lock'), 'selector of lock in the frozen ABI');
    const a = ESC.decodeFunctionData('lock', c.data);
    assert.equal(a.beneficiary, me);
    assert.equal(a.signer, second, 'Who approves: the second account, not the payer');
    assert.equal(a.amount.toString(), amounts[i]);
    const minutes = i === 3 ? POOL_SHORT_DEADLINE_MINUTES : form.steps[i].deadlineMinutes;
    assert.equal(a.deadline.toNumber(), NOW + minutes * 60);
  });
  const over = updateStep(form, 0, 'amount', '0.31');
  assert.ok(validatePlan(over, { decimals: DEC, nowSec: NOW }).errors.some((e) => e.code === 'OVER_CAP'));
  assert.throws(() => buildLockCalls(over, { escrowAddress, tokenAddress, decimals: DEC, nowSec: NOW }), /OVER_CAP/);
  // Preparing, validating and building send nothing: the wallet spy saw no request at all.
  validateField('total', null, { plan: over, decimals: DEC });
  assert.equal(wallet.requests.length, 0);
  assert.equal(wallet.sends(), 0);
  // The only sender of the form is the click handler.
  const builder = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.equal((builder.match(/lockPlan\(/g) ?? []).length, 1);
  assert.match(builder, /const onLock = async \(\) => \{[\s\S]*?lockPlan\(plan\)/);
  assert.match(builder, /onClick=\{onLock\}/);
  assert.doesNotMatch(builder, /onBlur=\{[^}]*lockPlan/);
});

test('"Your wallet" of P1 and "Test with your wallet" of the home page open the pre-filled form', () => {
  assert.equal(presetById('P1'), POOL_PRESET);
  assert.equal(presetById('X9'), null);
  const route = planNewRoute('P1');
  assert.deepEqual({ ...route }, { screen: 'planNew', preset: 'P1' });
  assert.equal(routeHash(route), '#/plan/new?preset=P1');
  assert.deepEqual({ ...parseRoute('#/plan/new?preset=P1') }, { screen: 'planNew', preset: 'P1' });
  assert.equal(parseRoute('#/plan/new?preset=nope'), PLAN_NEW);
  assert.equal(parseRoute('#/plan/new'), PLAN_NEW);
  assert.equal(COPY['home.hero.testWallet'], 'Test with your wallet');
  const app = read('apps', 'web', 'src', 'App.jsx');
  assert.match(app, /onOpenWallet=\{planWithPreset\}/);
  assert.match(app, /go\(planNewRoute\(id\)\)/);
  assert.match(app, /<PlanBuilder [^>]*preset=\{route\.preset \?\? null\}/);
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  // Lot 2 (18/11): 'Your wallet' is no longer a mode of the switch but the 'Try it yourself' door of the trio, to the
  // same pre-filled form.
  assert.match(screen, /showWallet=\{false\}/);
  assert.match(screen, /walletHref=\{onOpenWallet \? routeHash\(planNewRoute\(plan\.id\)\) : null\}/);
  assert.match(screen, /next === 'wallet'[\s\S]{0,40}onOpenWallet\?\.\(plan\.id\)/);
  const hero = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
  // Signed plan (03/12): the P1 card no longer carries 'Try with your wallet'; the pre-filled form stays one click
  // away on the pool project's screen (the trio's walletHref, asserted above).
  assert.match(hero, /card\.links\.map\(/);
  assert.equal(heroCards({})[0].links.find((l) => l.key === 'wallet'), undefined);
  assert.equal(COPY['home.hero.card.wallet'], 'Try with your wallet');
  const builder = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(builder, /presetToForm\(/);
});

test('validateField gives the English message with wallet === null, and the form calls it on blur', () => {
  const ctx = { wallet: null, decimals: DEC };
  const me = ethers.Wallet.createRandom().address;
  const form = presetToForm(POOL_PRESET, { visitorAddress: me });
  assert.equal(validateField('total', null, { ...ctx, plan: updateStep(form, 1, 'amount', '0.5') }), COPY['builder.error.OVER_CAP']);
  assert.equal(validateField('total', null, { ...ctx, plan: form }), null);
  assert.equal(validateField('trade', '0x1234', ctx), COPY['builder.error.INVALID_ADDRESS']);
  assert.equal(validateField('approver', 'nobody', ctx), COPY['builder.error.INVALID_ADDRESS']);
  assert.equal(validateField('trade', `0x${'0'.repeat(40)}`, ctx), COPY['builder.error.ZERO_ADDRESS']);
  assert.equal(validateField('trade', me, { ...ctx, approver: me }), COPY['builder.error.TRADE_IS_APPROVER']);
  assert.equal(validateField('trade', me, { ...ctx, approver: me, selfTest: true }), null);
  assert.equal(validateField('amount', 'abc', ctx), COPY['builder.error.INVALID_AMOUNT']);
  assert.equal(validateField('amount', '0', ctx), COPY['builder.error.ZERO_AMOUNT']);
  assert.equal(validateField('amount', '0.1234567', { ...ctx, decimals: 6 }), COPY['builder.error.TOO_MANY_DECIMALS']);
  assert.equal(validateField('amount', '0.25', ctx), null);
  assert.equal(validateField('deadlineMinutes', 0, ctx), COPY['builder.error.DEADLINE_IN_PAST']);
  assert.equal(validateField('label', '', ctx), COPY['builder.error.EMPTY_LABEL']);
  assert.equal(validateField('name', '  ', ctx), COPY['builder.error.EMPTY_NAME']);
  for (const msg of [validateField('total', null, { ...ctx, plan: updateStep(form, 1, 'amount', '0.5') })]) assert.doesNotMatch(msg, /\bDAO\b/);

  const builder = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  for (const field of ['name', 'approver', 'label', 'amount', 'deadlineMinutes', 'trade']) {
    assert.match(builder, new RegExp(`onBlur=\\{[^\\n]*'${field}'`), `${field} checked on blur`);
  }
  assert.match(builder, /validateField\(name, value, context\)/);
  // The blur messages do not depend on the wallet; only the lock button does.
  const leave = /const leave = [^\n]*/.exec(builder)[0];
  assert.doesNotMatch(leave, /account/);
  const onLock = /const onLock = async \(\) => \{[\s\S]*?\n {2}\};/.exec(builder)[0];
  assert.doesNotMatch(onLock, /validateField/, 'not only on the click on "Lock the plan"');
  // Cockpit style: dark fields and compact steps.
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, /\.builder-field input \{[^}]*background: var\(--oe-surface-2\);[^}]*color-scheme: dark;/);
  assert.match(css, /\.builder-step \{[^}]*grid-template-columns:/);
});

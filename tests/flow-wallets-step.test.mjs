// Wallets step of the signed plan flow (components/flow/FlowWalletsStep.jsx, copy/signed/flowwallets.js, flow-wallets.css).
// The component is checked by reading its source, since JSX is not rendered here; the rules it relies on are checked by value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSignedPlan } from '../apps/web/src/logic/signed-plan.js';
import { fundsNeeds, fundsReport, formatEth, GAS_PER_TX_WEI } from '../apps/web/src/logic/signed-plan-funds.js';
import { SIGNED_COPY } from '../apps/web/src/copy/en-signed.js';
import { hasCopy } from '../apps/web/src/copy/en.js';
import flowwallets from '../apps/web/src/copy/signed/flowwallets.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const COMPONENT = read('../apps/web/src/components/flow/FlowWalletsStep.jsx');
const CSS = read('../apps/web/src/components/flow/flow-wallets.css');
const COPY_SOURCE = read('../apps/web/src/copy/signed/flowwallets.js');

// Words the copy and the code must never carry: built from pieces so that this file does not carry them either.
const FORBIDDEN = new RegExp(`\\b(${['wa' + 've', 'ses' + 'sion', 'sign' + 'er', 'DA' + 'O', 'benefi' + 'ciary', 'atel' + 'ier', 'work' + 'shop', 'company' + 'os', 'cla' + 'ude', 'gemi' + 'ni'].join('|')})\\b`, 'i');
const ICON_NAMES = Object.freeze(['lock', 'unlock', 'check', 'shield', 'undo', 'lifebuoy', 'clock', 'bolt', 'help', 'play', 'replay', 'pending', 'dot', 'external', 'bell', 'cross', 'back', 'next', 'stop', 'board', 'wallet']);

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const C = '0x' + '33'.repeat(20);
const ESCROW = '0x' + '44'.repeat(20);

/** Complete plan of the examples (one step of 0.20, 2 tranches of 5 % every 2 minutes), with the given parties. */
function planWith(parties = {}) {
  return Object.freeze({
    v: 1,
    chainId: 11155111,
    escrow: ESCROW,
    name: 'Kitchen',
    homeowner: parties.homeowner ?? A,
    trade: parties.trade ?? B,
    approver: parties.approver ?? C,
    steps: [{ label: 'Cabinet', amount: '0.20', plannedMinutes: 3, finalMinutes: 10 }],
    penalty: { tranches: 2, percent: 5, everyMinutes: 2 },
    revision: 1,
    previous: null,
  });
}

const partyCodes = (plan) => validateSignedPlan(plan, { decimals: 6 }).errors
  .filter((e) => ['homeowner', 'trade', 'approver', 'parties'].includes(e.field))
  .map((e) => `${e.field}:${e.code}`);

test('the fragment is wired into the signed copy and every key has the prefix', () => {
  for (const key of Object.keys(flowwallets)) {
    assert.match(key, /^signed\.flowwallets\./, key);
    assert.equal(SIGNED_COPY[key], flowwallets[key], key);
    assert.equal(hasCopy(key), true, key);
  }
  assert.match(COPY_SOURCE, /Object\.freeze/);
});

test('every copy key the component reads exists in the fragment', () => {
  const literalKeys = [...COMPONENT.matchAll(/t\('([^']+)'/g)].map((m) => m[1]);
  assert.ok(literalKeys.length >= 15, 'the component reads its copy through t()');
  for (const key of literalKeys) assert.equal(hasCopy(key), true, key);
  // Dynamic keys: the role names and the state texts used through the lookup maps.
  for (const key of ['signed.flowwallets.role.homeowner', 'signed.flowwallets.role.trade', 'signed.flowwallets.role.approver',
    'signed.flowwallets.role.homeowner.text', 'signed.flowwallets.role.trade.text', 'signed.flowwallets.role.approver.text']) {
    assert.equal(hasCopy(key), true, key);
  }
  // The address errors come from the shared form copy: the three codes this step can show.
  for (const code of ['INVALID_ADDRESS', 'ZERO_ADDRESS', 'PARTIES_NOT_DISTINCT']) {
    assert.equal(hasCopy(`signed.form.error.${code}`), true, code);
  }
});

test('the copy names the three parties with the imposed vocabulary and the role lines', () => {
  assert.equal(flowwallets['signed.flowwallets.role.homeowner'], 'Homeowner');
  assert.equal(flowwallets['signed.flowwallets.role.trade'], 'Trade');
  assert.equal(flowwallets['signed.flowwallets.role.approver'], 'Who approves');
  assert.equal(flowwallets['signed.flowwallets.role.homeowner.text'], 'Pays and locks the budget');
  assert.equal(flowwallets['signed.flowwallets.role.trade.text'], 'Receives the payments');
  assert.equal(flowwallets['signed.flowwallets.role.approver.text'], 'Signs off each step');
  assert.equal(flowwallets['signed.flowwallets.refresh'], 'Refresh balances');
});

test('no visible text and no code of the step uses a forbidden word', () => {
  for (const [key, text] of Object.entries(flowwallets)) assert.equal(FORBIDDEN.test(text), false, key);
  assert.equal(FORBIDDEN.test(COMPONENT), false);
  assert.equal(FORBIDDEN.test(CSS), false);
});

test('the component hard-codes no address and no URL', () => {
  assert.equal(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/.test(COMPONENT), false);
  assert.equal(/https?:\/\//.test(COMPONENT), false);
});

test('the component uses only the allowed icons', () => {
  const block = COMPONENT.match(/const STATE_ICON = Object\.freeze\(\{([^}]*)\}\)/);
  assert.ok(block, 'the state icon map is found');
  const names = [...block[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ['check', 'cross', 'dot', 'pending']);
  for (const name of names) assert.ok(ICON_NAMES.includes(name), name);
  assert.ok(ICON_NAMES.includes('help'), 'the fallback icon is allowed');
});

test('the component reuses the faucet list and the funds formatters, and does not copy the funds block', () => {
  assert.match(COMPONENT, /import FaucetList from '\.\.\/FaucetList\.jsx'/);
  assert.match(COMPONENT, /<FaucetList \/>/);
  assert.match(COMPONENT, /import \{ formatEth \} from '\.\.\/\.\.\/logic\/signed-plan-funds\.js'/);
  assert.match(COMPONENT, /import \{ formatBaseUnits \} from '\.\.\/\.\.\/logic\/signed-plan-banner\.js'/);
  assert.equal(COMPONENT.includes('SignedPlanFunds'), false);
});

test('the component imports its own stylesheet and nothing else from the styles', () => {
  assert.match(COMPONENT, /import '\.\/flow-wallets\.css';/);
  assert.equal(/import '\.\.\/signed-plan-funds\.css'/.test(COMPONENT), false);
});

test('the address fields are labelled, linked to their error and announce it', () => {
  assert.match(COMPONENT, /<label className="signed-wallets-label" htmlFor=\{id\}>/);
  assert.match(COMPONENT, /aria-describedby=\{message \? `\$\{id\}-error` : undefined\}/);
  assert.match(COMPONENT, /aria-invalid=\{message \? 'true' : undefined\}/);
  assert.match(COMPONENT, /role="alert"/);
});

test('the Homeowner card is read-only and shows the connected account when no address is set', () => {
  assert.match(COMPONENT, /const homeowner = plan\.homeowner \|\| account \|\| '';/);
  assert.match(COMPONENT, /if \(role === 'homeowner'\)|role === 'homeowner' \?/);
  assert.equal(/setAddress\('homeowner'/.test(COMPONENT), false);
});

test('the refresh button and the faucet list appear under the cards only when a wallet is short', () => {
  assert.match(COMPONENT, /\(anyMissing \|\| report\.anyUnknown\) && onRefresh/);
  assert.match(COMPONENT, /\{anyMissing && \(/);
  assert.match(COMPONENT, /type="button" className="signed-wallets-refresh" onClick=\{onRefresh\}/);
});

test('the step leaves the plan rules to validateSignedPlan and the funds to fundsReport', () => {
  assert.match(COMPONENT, /validateSignedPlan\(plan, \{ decimals: USDC_DECIMALS \}\)/);
  assert.match(COMPONENT, /import \{ validateSignedPlan \} from '\.\.\/\.\.\/logic\/signed-plan\.js'/);
  assert.equal(/\bfundsNeeds\b/.test(COMPONENT), false);
});

test('the stylesheet has no colour literal, only shared tokens, and every class is prefixed signed-', () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(CSS), false, 'no hex colour');
  assert.equal(/\b(rgb|rgba|hsl|hsla)\(/.test(CSS), false, 'no functional colour');
  for (const line of CSS.split('\n').filter((l) => l.trim().endsWith('{'))) {
    const selector = line.replace('{', '');
    // A state modifier (is-ok, is-error) may follow the block class in a compound selector.
    for (const m of selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) assert.match(m[1], /^(signed-|is-)/, m[1]);
  }
  for (const m of CSS.matchAll(/var\((--[\w-]+)\)/g)) assert.match(m[1], /^--oe-/, m[1]);
});

test('the stylesheet is mobile first: the only breakpoint widens the layout', () => {
  assert.deepEqual([...CSS.matchAll(/@media \(([^)]*)\)/g)].map((m) => m[1]), ['min-width: 600px']);
  assert.match(CSS, /overflow-wrap: anywhere/);
});

test('the validator flags a blank address, the zero address and two identical parties', () => {
  assert.deepEqual(partyCodes(planWith({ trade: '' })), ['trade:INVALID_ADDRESS']);
  assert.deepEqual(partyCodes(planWith({ approver: '0x' + '00'.repeat(20) })), ['approver:ZERO_ADDRESS']);
  assert.deepEqual(partyCodes(planWith({ trade: A })), ['parties:PARTIES_NOT_DISTINCT']);
  assert.deepEqual(partyCodes(planWith()), []);
});

test('the funds report names each wallet as ready, missing, unknown or nothing to provide', () => {
  const plan = planWith();
  const needs = fundsNeeds(plan, { decimals: 6, callbackFeeWei: 2_000_000_000_000_000n });
  const full = fundsReport(needs, {
    homeowner: { usdc: 200000n, eth: 10n ** 18n },
    trade: { usdc: 0n, eth: 0n },
    approver: { usdc: 0n, eth: 10n ** 18n },
  }, plan);
  assert.deepEqual(full.rows.map((r) => r.state), ['ok', 'none', 'ok']);
  assert.equal(full.anyUnknown, false);

  const short = fundsReport(needs, {
    homeowner: { usdc: 100000n, eth: 0n },
    trade: { usdc: 0n, eth: 0n },
    approver: { usdc: 0n, eth: null },
  }, plan);
  assert.equal(short.rows[0].state, 'missing');
  assert.equal(short.rows[0].missingUsdc, 100000n);
  assert.equal(short.rows[2].state, 'unknown');
  assert.equal(short.anyUnknown, true);
  assert.equal(formatEth(GAS_PER_TX_WEI * 3n), '0.0003');
});

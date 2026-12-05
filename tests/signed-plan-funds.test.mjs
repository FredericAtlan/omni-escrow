// Funds of the signed plan (logic/signed-plan-funds.js, hooks/useWalletBalances.js, components/SignedPlanFunds.jsx):
// the logic is checked by value, the hook and the component by reading their source, since JSX is not rendered here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GAS_PER_TX_WEI, fundsNeeds, fundsReport, formatEth, balanceOfData,
} from '../apps/web/src/logic/signed-plan-funds.js';
import { hasCopy, t } from '../apps/web/src/copy/en.js';
import funds from '../apps/web/src/copy/signed/funds.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const HOOK = read('../apps/web/src/hooks/useWalletBalances.js');
const COMPONENT = read('../apps/web/src/components/SignedPlanFunds.jsx');
const CSS = read('../apps/web/src/signed-plan-funds.css');

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const C = '0x' + '33'.repeat(20);
const ESCROW = '0x' + '44'.repeat(20);
const DECIMALS = 6;
const FEE = 2_000_000_000_000_000n;
const G = GAS_PER_TX_WEI;

/** Example plan: one step of 0.20 USDC, 2 tranches of 5 % every 2 minutes: 3 escrows (180000, 10000, 10000). */
const plan = Object.freeze({
  v: 1,
  chainId: 11155111,
  escrow: ESCROW,
  name: 'Kitchen',
  homeowner: A,
  trade: B,
  approver: C,
  steps: [{ label: 'Cabinet', amount: '0.20', plannedMinutes: 3, finalMinutes: 10 }],
  penalty: { tranches: 2, percent: 5, everyMinutes: 2 },
  revision: 1,
  previous: null,
});

const needs = fundsNeeds(plan, { decimals: DECIMALS, callbackFeeWei: FEE });
const full = Object.freeze({
  homeowner: { usdc: 200000n, eth: 10n ** 18n },
  trade: { usdc: 0n, eth: 0n },
  approver: { usdc: 0n, eth: 10n ** 18n },
});

test('fundsNeeds: the homeowner pays the budget and the gas of each lock; the trade needs nothing', () => {
  assert.equal(needs.escrows, 3);
  assert.equal(needs.homeowner.usdc, 200000n);
  assert.equal(needs.homeowner.eth, 3n * FEE + 4n * G);
  assert.deepEqual(needs.trade, { usdc: 0n, eth: 0n });
  assert.equal(needs.approver.usdc, 0n);
  assert.equal(needs.approver.eth, 3n * G);
});

test('fundsNeeds: the result is frozen', () => {
  assert.equal(Object.isFrozen(needs), true);
  assert.equal(Object.isFrozen(needs.homeowner), true);
});

test('fundsReport: every wallet covered gives allOk; the trade shows none', () => {
  const report = fundsReport(needs, full, plan);
  assert.deepEqual(report.rows.map((r) => r.state), ['ok', 'none', 'ok']);
  assert.equal(report.allOk, true);
  assert.equal(report.anyUnknown, false);
  assert.deepEqual(report.rows.map((r) => r.n), [1, 2, 3]);
  assert.equal(report.rows[0].address, A);
});

test('fundsReport: a known shortfall is missing, with the exact amounts', () => {
  const short = { ...full, homeowner: { usdc: 150000n, eth: 10n ** 18n } };
  const report = fundsReport(needs, short, plan);
  const row = report.rows[0];
  assert.equal(row.state, 'missing');
  assert.equal(row.missingUsdc, 50000n);
  assert.equal(row.missingEth, 0n);
  assert.equal(report.allOk, false);
});

test('fundsReport: a needed balance read as null is unknown, and anyUnknown is set', () => {
  const unknown = { ...full, approver: { usdc: 0n, eth: null } };
  const report = fundsReport(needs, unknown, plan);
  assert.equal(report.rows[2].state, 'unknown');
  assert.equal(report.rows[2].missingEth, null);
  assert.equal(report.anyUnknown, true);
  assert.equal(report.allOk, false);
});

test('fundsReport: the trade is none even when its balances are unknown', () => {
  const none = { ...full, trade: { usdc: null, eth: null } };
  const report = fundsReport(needs, none, plan);
  assert.equal(report.rows[1].state, 'none');
  assert.equal(report.anyUnknown, false);
  assert.equal(report.allOk, true);
});

test('fundsReport: without balances every needing wallet is unknown', () => {
  const report = fundsReport(needs, null, plan);
  assert.deepEqual(report.rows.map((r) => r.state), ['unknown', 'none', 'unknown']);
});

test('formatEth: at most 4 decimals, no useless zeros, rounded half up', () => {
  assert.equal(formatEth(3_500_000_000_000_000n), '0.0035');
  assert.equal(formatEth(1_000_000_000_000_000_000n), '1');
  assert.equal(formatEth(1_500_000_000_000_000_000n), '1.5');
  assert.equal(formatEth(0n), '0');
  assert.equal(formatEth(50_000_000_000_000n), '0.0001');
  assert.equal(formatEth(49_999_999_999_999n), '0');
});

test('balanceOfData: balanceOf selector, then the address on 32 bytes', () => {
  const data = balanceOfData(A);
  assert.equal(data.length, 2 + 8 + 64);
  assert.equal(data.slice(0, 10), '0x70a08231');
  assert.equal(data.slice(10), '0'.repeat(24) + '11'.repeat(20));
});

test('the hook reads through the connected wallet only: no URL, no network call of its own', () => {
  assert.equal(/https?:|fetch\(|XMLHttpRequest|WebSocket/.test(HOOK), false);
  assert.match(HOOK, /useWalletConnection/);
  assert.match(HOOK, /contractsFor\(null\)\.usdc/);
  assert.match(HOOK, /eth_getBalance/);
  assert.match(HOOK, /balanceOfData/);
  assert.match(HOOK, /readCall/);
});

test('the hook exports useWalletBalances returning balances, refresh and loading', () => {
  assert.match(HOOK, /export function useWalletBalances\(plan\)/);
  assert.match(HOOK, /return \{ balances, refresh, loading \}/);
});

test('the component reuses the faucet list and the shared icon, and imports its stylesheet', () => {
  assert.match(COMPONENT, /import FaucetList from '\.\/FaucetList\.jsx';/);
  assert.match(COMPONENT, /import Icon from '\.\/Icon\.jsx';/);
  assert.match(COMPONENT, /import '\.\.\/signed-plan-funds\.css';/);
  assert.match(COMPONENT, /export default function SignedPlanFunds\(\{ plan, report, symbol \}\)/);
});

test('no visible text is written in the JSX: children are copy calls or expressions', () => {
  const offenders = COMPONENT.split('\n').flatMap((line) => [...line.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map((m) => m[1]));
  assert.deepEqual(offenders, []);
});

test('every copy key used by the component exists, and every key of the funds fragment is used', () => {
  const used = [...COMPONENT.matchAll(/'(signed\.funds\.[a-z.]+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 0);
  for (const key of used) assert.equal(hasCopy(key), true, key);
  for (const key of Object.keys(funds)) assert.ok(COMPONENT.includes(`'${key}'`), `unused key ${key}`);
});

test('the funds copy reads in plain words, with the vocabulary of the signed plan', () => {
  const forbidden = new RegExp(`\\b(${['sig' + 'ner', 'DAO', 'benefi' + 'ciary'].join('|')})\\b`, 'i');
  for (const [key, text] of Object.entries(funds)) {
    assert.match(key, /^signed\.funds\./);
    assert.equal(forbidden.test(text), false, key);
  }
  assert.equal(t('signed.funds.wallet', { n: 2 }), 'Wallet 2');
  assert.equal(t('signed.funds.missing.usdc', { amount: '0.05', symbol: 'USDC' }), 'Missing 0.05 USDC');
});

test('the stylesheet has no literal colour and only signed-funds classes', () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(CSS), false);
  // Class names: the block class (signed-funds…) and its state modifiers (is-ok, is-missing…) only.
  const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, name] of rules.matchAll(/\.([a-zA-Z][\w-]*)/g)) assert.match(name, /^(signed-funds|is-)/, name);
});

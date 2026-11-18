// Budget vault of the pool project at the replay cursor: when the heating step is refunded by the cron, the vault says
// what is still locked AND what came back to you; once the step is locked again for the new heating installer, it adds
// 're-locked'. Amounts come from the escrows of the replay, never from the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { vaultEvents, vaultLines } from '../apps/web/src/logic/budget-labels.js';
import { formatTokenAmount, readToken } from '../apps/web/src/logic/token-amount.js';
import { planEscrowsFromFixture, planView, summaryLines } from '../apps/web/src/logic/plan.js';
import { MAIN_PLAN_ID, planById } from '../apps/web/src/logic/scenarios.js';
import VaultLines from '../apps/web/src/components/VaultLines.js';
import { readFixture } from './cockpit-scenario-helpers.mjs';
import { importComponent, render } from './render-jsx.mjs';

const PLAN = planById(MAIN_PLAN_ID);
const ESCROWS = planEscrowsFromFixture(PLAN, readFixture(PLAN.fixture));
const EVENTS = vaultEvents(ESCROWS);
const TOKEN = readToken();
const fmt = (v) => formatTokenAmount(v, TOKEN);

const refund = EVENTS.find((e) => e.name === 'FundsRefunded');
const relock = EVENTS.find((e) => e.name === 'FundsLocked' && e.replaces !== null);

test('the replay of P1 has a cron refund, then the lock of the replacement escrow', () => {
  assert.ok(refund && relock);
  assert.ok(relock.at > refund.at);
  assert.equal(relock.replaces, refund.escrowId);
});

test('before any refund: one line, what is still locked', () => {
  const lines = vaultLines({ events: EVENTS, cursor: refund.at - 1, token: TOKEN });
  assert.equal(lines.length, 1);
  assert.match(lines[0], / still locked$/);
});

// Independent reading of the fixture, escrow by escrow (not the event flow of vaultLines): an escrow is still locked
// at the cursor if its lock is passed and none of its closing events is; it came back to you if its refund is passed.
const CLOSING = new Set(['FundsReleased', 'FallbackClaimed', 'FundsRefunded']);
function escrowsAt(cursor) {
  let locked = 0n;
  let back = 0n;
  for (const e of ESCROWS) {
    if (!e) continue;
    const passed = e.events.filter((ev) => Number(ev.timestamp) <= cursor);
    if (!passed.some((ev) => ev.name === 'FundsLocked')) continue;
    const closing = passed.find((ev) => CLOSING.has(ev.name));
    if (!closing) locked += BigInt(e.amount);
    else if (closing.name === 'FundsRefunded') back += BigInt(e.amount);
  }
  return { locked, back };
}

test('cursor just after the refund: still locked, then back to you (sum of the refunds up to the cursor)', () => {
  const lines = vaultLines({ events: EVENTS, cursor: refund.at, token: TOKEN });
  const expected = escrowsAt(refund.at);
  assert.deepEqual(lines, [`${fmt(expected.locked)} still locked`, `${fmt(expected.back)} back to you`]);
  // The replay of P1: 0.1 USDC still locked, 0.15 USDC back to you.
  assert.deepEqual(lines, [`0.1 test ${TOKEN.symbol} still locked`, `0.15 test ${TOKEN.symbol} back to you`]);
  // Same reading at every event of the replay.
  for (const ev of EVENTS) {
    const at = escrowsAt(ev.at);
    const got = vaultLines({ events: EVENTS, cursor: ev.at, token: TOKEN });
    assert.equal(got[0], `${fmt(at.locked)} still locked`, `at ${ev.at}`);
    if (at.back > 0n) assert.equal(got[1], `${fmt(at.back)} back to you`, `at ${ev.at}`);
  }
});

test('several refunds: back to you is their sum, still locked what no payment or refund has closed', () => {
  const unit = 10n ** BigInt(TOKEN.decimals);
  const ev = (name, escrowId, amount, at, replaces = null) => ({ name, escrowId, amount, at, replaces });
  const events = [
    ev('FundsLocked', '1', unit, 10), ev('FundsLocked', '2', unit, 10),
    ev('FundsLocked', '3', unit / 2n, 10), ev('FundsLocked', '4', unit / 4n, 10),
    ev('FundsReleased', '1', unit, 20), ev('FundsRefunded', '2', unit, 30), ev('FundsRefunded', '3', unit / 2n, 40),
  ];
  assert.deepEqual(vaultLines({ events, cursor: 25, token: TOKEN }), [`1.75 test ${TOKEN.symbol} still locked`]);
  assert.deepEqual(vaultLines({ events, cursor: 30, token: TOKEN }), [`0.75 test ${TOKEN.symbol} still locked`, `1 test ${TOKEN.symbol} back to you`]);
  assert.deepEqual(vaultLines({ events, cursor: 40, token: TOKEN }), [`0.25 test ${TOKEN.symbol} still locked`, `1.5 test ${TOKEN.symbol} back to you`]);
  const relocked = [...events, ev('FundsLocked', '5', unit / 2n, 50, '3')];
  assert.deepEqual(vaultLines({ events: relocked, cursor: 50, token: TOKEN }), [`0.75 test ${TOKEN.symbol} still locked`, `1.5 test ${TOKEN.symbol} back to you`, 're-locked']);
});

test('rendered BudgetVault at the refund, then at the re-lock of the replacement escrow', async () => {
  const BudgetVault = await importComponent('components/BudgetVault.jsx');
  const at = (cursor) => {
    const view = planView(PLAN, planEscrowsFromFixture(PLAN, readFixture(PLAN.fixture), { until: cursor }), cursor);
    const lines = vaultLines({ events: EVENTS, cursor, token: TOKEN });
    return { lines, html: render(BudgetVault, { total: view.vault.total, remaining: view.vault.remaining, lines }) };
  };
  const afterRefund = at(refund.at);
  assert.ok(afterRefund.html.includes(`0.1 test ${TOKEN.symbol} still locked`), afterRefund.html);
  assert.ok(afterRefund.html.includes(`0.15 test ${TOKEN.symbol} back to you`), afterRefund.html);
  assert.ok(!afterRefund.html.includes('re-locked'));
  const afterRelock = at(relock.at);
  for (const line of afterRelock.lines) assert.ok(afterRelock.html.includes(`<li class="plan-vault-line">${line}</li>`), line);
  assert.ok(afterRelock.html.includes('<li class="plan-vault-line">re-locked</li>'), afterRelock.html);
});

test('cursor after the lock of the replacement escrow: re-locked is added', () => {
  const lines = vaultLines({ events: EVENTS, cursor: relock.at, token: TOKEN });
  assert.equal(lines.length, 3);
  assert.match(lines[0], / still locked$/);
  assert.equal(lines[1], `0.15 test ${TOKEN.symbol} back to you`);
  assert.equal(lines[2], 're-locked');
  assert.equal(vaultLines({ events: [], cursor: 0, token: TOKEN }).length, 1);
});

test('the vault renders these lines at the same cursor', () => {
  const lines = vaultLines({ events: EVENTS, cursor: relock.at, token: TOKEN });
  const html = renderToStaticMarkup(createElement(VaultLines, { lines }));
  for (const line of lines) assert.ok(html.includes(`<li class="plan-vault-line">${line}</li>`), line);
  assert.match(html, /^<ul class="plan-vault-lines"/);
  assert.equal(renderToStaticMarkup(createElement(VaultLines, { lines: [] })), '');
  const vault = readFileSync(new URL('../apps/web/src/components/BudgetVault.jsx', import.meta.url), 'utf8');
  assert.match(vault, /import VaultLines from '\.\/VaultLines\.js';/);
  assert.match(vault, /<VaultLines lines=\{lines\} \/>/);
  const screen = readFileSync(new URL('../apps/web/src/components/PlanScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /lines=\{vaultLines\(\{ events: vaultEvents\(fullEscrows\), cursor: nowSec \}\)\}/);
});

test("P1 summary is '5 approvals · 1 re-lock', and no comment of the app still says '4 approvals'", () => {
  const view = planView(PLAN, ESCROWS, Infinity);
  const actions = summaryLines(view.totals).find((l) => l.key === 'actions');
  assert.match(actions.value, /^5 approvals · 1 re-lock/);
  const files = ['copy/en.js', 'logic/plan.js', 'components/PlanSummary.jsx'];
  for (const f of files) {
    const text = readFileSync(new URL(`../apps/web/src/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /4 approvals/, f);
    assert.match(text, /5 approvals · 1 re-lock/, f);
  }
});

// Final summary of the Pool project: each value and its detail are two separate elements, the detail on its own line
// (block, small, muted), never glued to the value ('1 USDC' then 'of which 0.15 USDC to the New heating installer').
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planEscrows, planEscrowsFromFixture, planView, summaryLines } from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { tokenOptions } from '../apps/web/src/logic/token-amount.js';
import { AT, IDS, liveEvents, STAGES } from './cockpit-p1r-helpers.mjs';

const read = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');
const FIXTURE = JSON.parse(readFileSync(new URL('../packages/subgraph/mock/fixtures/p1.json', import.meta.url), 'utf8'));

async function realLines() {
  const view = planView(PLAN_P1, planEscrows(await liveEvents(), IDS, { stages: STAGES }), AT.end);
  return summaryLines(view.totals, { live: true, ...tokenOptions() });
}

/** Text of the summary as rendered: each element on its own line (value, then detail), as the browser lays it out. */
const renderedText = (lines) => lines.flatMap((l) => [l.label, l.value, ...(l.detail ? [l.detail] : [])]).join('\n');

test('Real run: the paid line shows the value and the per-trade detail as two distinct elements', async () => {
  const lines = await realLines();
  const paid = lines.find((l) => l.key === 'paid');
  assert.equal(paid.label, 'Paid to the trades');
  assert.equal(paid.value, '1 test USDC');
  assert.equal(paid.detail, 'of which 0.15 test USDC to the New heating installer');
  const text = renderedText(lines);
  assert.doesNotMatch(text, /USDCof/);
  assert.doesNotMatch(text, /USDCthen/);
  for (const l of lines) {
    assert.doesNotMatch(l.value, /of which|then re-locked/, `${l.key}: the value carries no detail`);
  }
});

test('Real run: the returned line separates 0.15 test USDC from the re-locked amount; the actions line is unchanged', async () => {
  const lines = await realLines();
  const returned = lines.find((l) => l.key === 'returned');
  assert.equal(returned.label, 'Returned to you');
  assert.equal(returned.value, '0.15 test USDC');
  assert.equal(returned.detail, 'then re-locked: 0.15 test USDC');
  const actions = lines.find((l) => l.key === 'actions');
  assert.equal(actions.value, '5 approvals · 1 re-lock · nothing else to do');
  assert.equal(actions.detail, undefined);
  assert.deepEqual(lines.map((l) => l.key), ['paid', 'returned', 'actions']);
});

test('Simulate: same separation on the fixture; a plan without re-lock has no detail', () => {
  const end = Math.max(...FIXTURE.events.map((e) => e.timestamp));
  const view = planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE), end);
  const lines = summaryLines(view.totals, { live: false });
  assert.match(lines[0].detail, /^of which .+ to the New heating installer$/);
  assert.match(lines[1].detail, /^then re-locked: /);
  assert.doesNotMatch(renderedText(lines), /USDCof|USDCthen/);
  const plain = summaryLines({ paidToTrades: 5n, returnedToOwner: 0n, approvals: 1, otherActions: 0, relocks: 0 }, { live: false });
  assert.ok(plain.every((l) => l.detail === undefined));
});

test('the component renders the value and the detail in separate elements; the detail is a block, small and muted', () => {
  const jsx = read('components/PlanSummary.jsx');
  assert.match(jsx, /summaryLines\(totals/);
  assert.match(jsx, /<span className="plan-summary-value">\{l\.value\}<\/span>/);
  assert.match(jsx, /<span className="plan-summary__detail">\{l\.detail\}<\/span>/);
  assert.doesNotMatch(jsx, /\{l\.value\}\s*\{l\.detail\}/, 'never concatenated');
  const css = read('plan.css');
  const rule = css.match(/\.plan-summary__detail\s*\{([^}]*)\}/);
  assert.ok(rule, 'style of the detail');
  assert.match(rule[1], /display:\s*block/);
  assert.match(rule[1], /font-size:\s*var\(--oe-fs-sm\)/);
  assert.match(rule[1], /color:\s*var\(--oe-text-muted\)/);
});

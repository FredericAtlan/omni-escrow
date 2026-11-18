// Final summary of the Pool project: value and detail are separate fields, rendered in separate elements.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planEscrows, planView, summaryLines } from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { tokenOptions } from '../apps/web/src/logic/token-amount.js';
import { t } from '../apps/web/src/copy/en.js';
import { AT, IDS, liveEvents, STAGES } from './cockpit-p1r-helpers.mjs';

const read = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

const lines = async () => summaryLines(
  planView(PLAN_P1, planEscrows(await liveEvents(), IDS, { stages: STAGES }), AT.end).totals,
  { live: true, ...tokenOptions() },
);

test('paid to the trades: value 1 test USDC, detail of which 0.15 test USDC to the New heating installer', async () => {
  const paid = (await lines()).find((l) => l.key === 'paid');
  assert.equal(paid.value, '1 test USDC');
  assert.equal(paid.detail, t('plan.summary.paidTo', { amount: '0.15 test USDC', trade: 'New heating installer' }));
  assert.equal(paid.detail, 'of which 0.15 test USDC to the New heating installer');
});

test('returned to you: value 0.15 test USDC, detail then re-locked: 0.15 test USDC; nothing glued', async () => {
  const all = await lines();
  const returned = all.find((l) => l.key === 'returned');
  assert.equal(returned.value, '0.15 test USDC');
  assert.equal(returned.detail, 'then re-locked: 0.15 test USDC');
  for (const l of all) {
    assert.doesNotMatch(l.value, /of which|then re-locked|USDCof|USDCthen/);
    assert.doesNotMatch(l.detail ?? '', /USDCof|USDCthen/);
  }
});

test('PlanSummary puts the detail in its own block element; the style is block, smaller and muted', () => {
  const jsx = read('components/PlanSummary.jsx');
  assert.match(jsx, /<span className="plan-summary-value">\{l\.value\}<\/span>\s*\{l\.detail && <span className="plan-summary__detail">\{l\.detail\}<\/span>\}/);
  assert.doesNotMatch(jsx, /\{`\$\{l\.value\}\$\{l\.detail/);
  assert.doesNotMatch(jsx, /\{l\.value\}\s*\{l\.detail\}/);
  const css = read('plan.css');
  const detail = css.match(/\.plan-summary__detail\s*\{([^}]*)\}/)[1];
  assert.match(detail, /display:\s*block/);
  assert.match(detail, /font-size:\s*var\(--oe-fs-sm\)/);
  assert.match(detail, /color:\s*var\(--oe-text-muted\)/);
  const value = css.match(/\.plan-summary-value\s*\{([^}]*)\}/)[1];
  assert.doesNotMatch(value, /font-size:\s*var\(--oe-fs-sm\)/);
});

test('summary sources hold no address and no URL', () => {
  for (const p of ['components/PlanSummary.jsx', 'plan.css', 'logic/plan.js']) {
    assert.doesNotMatch(read(p), /0x[0-9a-fA-F]{40}\b/, p);
  }
  for (const p of ['components/PlanSummary.jsx', 'plan.css']) {
    assert.doesNotMatch(read(p), /https?:\/\//, p);
  }
});

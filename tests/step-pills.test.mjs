// Step cards of the real run (decision of 20/11): the transactions of a step stay visible as pills with their network,
// next to 'Full audit ↗'; no Proof toggle in the three columns; the 3D links to the audit say where they lead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t } from '../apps/web/src/copy/en.js';
import { renderPlanPanel } from '../apps/web/src/pool3d/plan-panel.js';

const src = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

test('every transaction name of a step has a pill label, and both networks a name', () => {
  const en = src('copy/en.js');
  const names = [...en.matchAll(/'plan\.tx\.(\w+)'/g)].map((m) => m[1]);
  assert.ok(names.length >= 8);
  for (const n of names) assert.notEqual(t(`plan.pill.${n}`), `plan.pill.${n}`, n);
  assert.equal(t('plan.pill.ReactiveCallback'), '⚡ Reactive callback');
  assert.equal(t('plan.net.sepolia'), 'Sepolia');
  assert.equal(t('plan.net.lasna'), 'Lasna');
});

test('P1 and P4 cards: pills in the three columns, the toggle elsewhere, no rule line repeating the badge', () => {
  const card = src('components/PlanStepCard.jsx');
  assert.match(card, /reactive: l\.name === 'ReactiveCallback'/);
  assert.match(card, /<small>\{t\(`plan\.net\.\$\{l\.net\}`\)\}<\/small>/);
  assert.match(card, /\{rule && rule !== 'none' && <p/);
  const p4 = src('components/StreamPlanScreen.jsx');
  assert.match(p4, /\{auditHref\s*\? <TxPills items=\{row\.txs\.map/);
  assert.match(p4, /const REACTIVE_KINDS = new Set\(\['release', 'paused', 'settled'\]\)/);
  assert.match(p4, /\{rule && rule !== 'none' && <p/);
});

test('3D: the audit link names the step in progress, or the whole run in planning', () => {
  const playing = renderPlanPanel('P1', { mode: { open: true, readOnly: true, activeIndex: 2 } });
  assert.ok(playing.includes('>Check this step in the cockpit →</a>'));
  const planning = renderPlanPanel('P1', { mode: { open: true, readOnly: false, activeIndex: null } });
  assert.ok(planning.includes('>Check the real run in the cockpit →</a>'));
  assert.ok(!planning.includes('🔍 Audit the real run'));
});

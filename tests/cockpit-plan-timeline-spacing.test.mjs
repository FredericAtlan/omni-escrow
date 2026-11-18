// Plan timeline in pixels (logic/plan-timeline.js layoutTimeline): one row per escrow with a short label, points of a
// row never closer than 8 px, a title on every point, one 'later →' mark for a deadline after the run, graduations
// inside the track, and the rendering rules of plan.css (no wrap, points above the needle).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { layoutTimeline, LATER_GUTTER_PX, MIN_POINT_GAP_PX, spreadPoints } from '../apps/web/src/logic/plan-timeline.js';
import { planEscrows, planEscrowsFromFixture, vaultLevel } from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { t } from '../apps/web/src/copy/en.js';
import { IDS, liveEvents, STAGES } from './cockpit-p1r-helpers.mjs';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const FIXTURE = JSON.parse(read('packages', 'subgraph', 'mock', 'fixtures', 'p1.json'));
const WIDTHS = [1280, 390];
const STEP_LABELS = new Set(PLAN_P1.steps.map((s) => t(s.labelKey)));

async function realLayout(widthPx) {
  const escrows = planEscrows(await liveEvents(), IDS, { stages: STAGES });
  return layoutTimeline({ plan: PLAN_P1, escrows, widthPx, mode: 'real' });
}
const simLayout = (widthPx) => layoutTimeline({ plan: PLAN_P1, escrows: planEscrowsFromFixture(PLAN_P1, FIXTURE), widthPx, mode: 'sim' });

function checkRows(layout, widthPx, unit) {
  assert.equal(layout.rows.length, 6, 'one row per escrow');
  for (const row of layout.rows) {
    assert.ok(typeof row.shortLabel === 'string' && row.shortLabel.length > 0 && row.shortLabel.length <= 20, row.shortLabel);
    const xs = row.points.map((p) => p.xPx);
    for (let i = 1; i < xs.length; i += 1) assert.ok(xs[i] - xs[i - 1] >= 8, `${row.shortLabel}: ${xs[i - 1]} → ${xs[i]} at ${widthPx}px`);
    for (const p of row.points) {
      assert.ok(p.xPx >= 0 && p.xPx <= widthPx);
      const m = new RegExp(`^(.+) · (.+) · ${unit} (\\d+)$`).exec(p.title);
      assert.ok(m, p.title);
      assert.ok(STEP_LABELS.has(m[1]), m[1]);
    }
  }
}

function checkTicks(layout, widthPx) {
  assert.ok(layout.ticks.length >= 2);
  for (const tk of layout.ticks) assert.ok(tk.xPx >= 0 && tk.xPx <= widthPx, `${tk.label} at ${tk.xPx}`);
  assert.equal(layout.ticks[0].align, 'start');
  assert.equal(layout.ticks[0].xPx, 0);
  assert.equal(layout.ticks.at(-1).align, 'end');
  assert.ok(layout.ticks.slice(1, -1).every((tk) => tk.align === 'middle'));
  for (let i = 1; i < layout.ticks.length; i += 1) assert.ok(layout.ticks[i].xPx > layout.ticks[i - 1].xPx);
}

for (const widthPx of WIDTHS) {
  test(`Real run at ${widthPx}px: six rows, points at least 8 px apart, titles in minutes`, async () => {
    const layout = await realLayout(widthPx);
    checkRows(layout, widthPx, 'minute');
    checkTicks(layout, widthPx);
    assert.deepEqual(layout.rows.map((r) => r.escrowId), [...IDS]);
    const relock = layout.rows.find((r) => r.escrowId === '219');
    assert.equal(relock.shortLabel, 'Heating (new)');
    assert.equal(layout.rows.find((r) => r.escrowId === '217').shortLabel, 'Heating');
    assert.ok(layout.rows.some((r) => r.points.some((p) => p.title === 'Deposit · paid · minute 3')));
  });

  test(`Simulate at ${widthPx}px: six rows, points at least 8 px apart, titles in weeks`, () => {
    const layout = simLayout(widthPx);
    checkRows(layout, widthPx, 'week');
    checkTicks(layout, widthPx);
    assert.equal(layout.ticks[0].label, 'W0');
    assert.equal(layout.ticks.at(-1).label, 'W10');
  });

  test(`Real run at ${widthPx}px: a deadline after the run is one 'later →' mark, never on an event`, async () => {
    const layout = await realLayout(widthPx);
    const withLater = layout.rows.filter((r) => r.later);
    assert.ok(withLater.length > 0);
    assert.equal(layout.axisPx, widthPx - LATER_GUTTER_PX);
    for (const row of layout.rows) {
      const marks = row.later ? [row.later] : [];
      assert.ok(marks.length <= 1);
      for (const m of marks) {
        assert.equal(m.xPx, widthPx, 'at the end of the row');
        for (const p of row.points) assert.ok(m.xPx - p.xPx >= 8, `${row.shortLabel}: later at ${m.xPx}, event at ${p.xPx}`);
        assert.match(m.title, / · deadline · minute \d+$/);
        assert.ok(!row.points.some((p) => p.kind === 'deadline'), 'the off-scale deadline is not also a point');
      }
    }
    // The heating escrow refunded by the cron: its deadline inside the run is a point of its row.
    assert.ok(layout.rows.find((r) => r.escrowId === '217').points.some((p) => p.kind === 'deadline'));
    assert.equal(t('plan.timeline.later'), 'later →');
  });
}

test('points closer than 12 px are moved apart and stay inside the track', () => {
  assert.deepEqual(spreadPoints([100, 100, 100], MIN_POINT_GAP_PX, 500), [100, 112, 124]);
  assert.deepEqual(spreadPoints([500, 500], MIN_POINT_GAP_PX, 500), [488, 500]);
  assert.deepEqual(spreadPoints([0, 3], MIN_POINT_GAP_PX, 500), [0, 12]);
  const empty = layoutTimeline({ plan: PLAN_P1, escrows: [], widthPx: 390, mode: 'real' });
  assert.deepEqual([...empty.rows], []);
  assert.deepEqual([...empty.ticks], []);
});

test('rendering: graduations without wrap, points above the needle, one row per escrow with its label and title', () => {
  const css = read('apps', 'web', 'src', 'plan.css');
  const block = (sel) => {
    const m = new RegExp(`${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(m, sel);
    return m[1];
  };
  assert.match(block('.plan-timeline-ticks li'), /white-space:\s*nowrap/);
  assert.match(block('.plan-timeline-later'), /white-space:\s*nowrap/);
  const z = (sel) => Number(/z-index:\s*(\d+)/.exec(block(sel))?.[1]);
  assert.ok(z('.plan-dot') > z('.plan-timeline-overlay'), 'points above the needle');
  assert.match(block('.plan-timeline-ticks li.is-start'), /transform:\s*none/);
  assert.match(block('.plan-timeline-ticks li.is-end'), /translateX\(-100%\)/);
  const jsx = read('apps', 'web', 'src', 'components', 'PlanTimeline.jsx');
  assert.match(jsx, /layoutTimeline\(/);
  assert.match(jsx, /title=\{p\.title\}/);
  assert.match(jsx, /row\.shortLabel/);
  assert.match(jsx, /plan\.timeline\.later/);
});

test('cards: the deadline on one line; an empty vault is a level line', () => {
  assert.deepEqual({ ...vaultLevel(1000000n, 0n) }, { ratio: 0, empty: true });
  assert.deepEqual({ ...vaultLevel(1000000n, 250000n) }, { ratio: 0.25, empty: false });
  const vault = read('apps', 'web', 'src', 'components', 'BudgetVault.jsx');
  assert.match(vault, /empty \? \(/);
  assert.match(vault, /className="plan-vault-level"/);
  assert.match(read('apps', 'web', 'src', 'plan.css'), /\.plan-vault-level\s*\{[^}]*height:\s*2px/);
  assert.equal(t('plan.card.deadlineShort', { time: '22:39', n: 60 }), '22:39 · min 60');
});

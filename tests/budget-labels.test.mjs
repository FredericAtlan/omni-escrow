// Budget schema under the home hero: the step name and the trade never overlap, from 320 to 1440 px. node --test does
// no real layout, so this is the documented measure of logic/budget-labels.js (0.6 em per character, an upper bound
// for Inter, at the largest font size the CSS gives the row), plus the CSS rules that make the trade sit under the name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { t } from '../apps/web/src/copy/en.js';
import { planById, MAIN_PLAN_ID } from '../apps/web/src/logic/scenarios.js';
import { boxesOverlap, budgetTextWidth, layoutBudgetLabels, wrapText } from '../apps/web/src/logic/budget-labels.js';

const PLAN_CSS = readFileSync(join(ROOT, 'apps', 'web', 'src', 'plan.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const HERO = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'HomeHero.jsx'), 'utf8');
const WIDTHS = [320, 375, 390, 768, 1024, 1440];

// The five steps of P1 and their trades, as the hero shows them (the refunded step shows 'back to you').
const STEPS = planById(MAIN_PLAN_ID).steps.map((s) => ({
  title: t(s.labelKey),
  artisan: s.expected === 'REFUNDED' ? t('home.hero.anim.back') : t(`plan.trade.${s.trade}`),
}));
const TRADES = planById(MAIN_PLAN_ID).steps.map((s) => t(`plan.trade.${s.trade}`));

test('the five steps of P1 and their three trades', () => {
  assert.deepEqual(STEPS.map((s) => s.title), ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']);
  assert.deepEqual([...new Set(TRADES)].sort(), ['Excavation crew', 'Heating installer', 'Pool builder']);
});

test('layout: no title box overlaps a trade box, every box fits the width, at 320 to 1440 px', () => {
  // Check the hero rows and also every trade name in its own right (the refunded row too).
  const sets = [STEPS, STEPS.map((s, i) => ({ title: s.title, artisan: TRADES[i] }))];
  for (const vw of WIDTHS) {
    const { width, fontPx } = budgetTextWidth(vw);
    assert.ok(width >= 100, `${vw} px: a usable text column (${width})`);
    for (const steps of sets) {
      const boxes = layoutBudgetLabels(steps, width, { fontPx });
      const all = boxes.flatMap((b) => [b.title, b.artisan]);
      for (const b of all) {
        assert.ok(b.x >= 0 && b.x + b.w <= width + 1e-9, `${vw} px: fits (${b.lines.join('|')})`);
        for (const l of b.lines) assert.ok(l.length * fontPx * 0.6 <= width + 1e-9, `${vw} px: line '${l}' fits`);
      }
      for (const a of boxes) for (const b of boxes) assert.equal(boxesOverlap(a.title, b.artisan), false, `${vw} px: ${a.title.lines} vs ${b.artisan.lines}`);
      for (let i = 0; i < all.length; i += 1) for (let j = i + 1; j < all.length; j += 1) assert.equal(boxesOverlap(all[i], all[j]), false, `${vw} px: boxes ${i} and ${j}`);
    }
  }
});

test("layout: 'Excavation' and 'Excavation crew' at 375 px, by name", () => {
  const { width, fontPx } = budgetTextWidth(375);
  const [row] = layoutBudgetLabels([{ title: 'Excavation', artisan: 'Excavation crew' }], width, { fontPx });
  assert.deepEqual([...row.title.lines], ['Excavation']);
  assert.ok(row.artisan.y >= row.title.y + row.title.h, 'the trade sits under the step name');
  assert.equal(boxesOverlap(row.title, row.artisan), false);
  assert.ok(row.artisan.w <= width);
});

test('wrapping keeps every word, breaks only a word longer than a line', () => {
  assert.deepEqual(wrapText('Filtration, pump & heating', 12), ['Filtration,', 'pump &', 'heating']);
  assert.deepEqual(wrapText('Supercalifragilistic', 8), ['Supercal', 'ifragili', 'stic']);
  assert.deepEqual(wrapText('', 8), ['']);
});

test('CSS: the CSS puts the trade under the step name, no absolute position nor fixed height on the trade', () => {
  const rule = (sel) => {
    const m = PLAN_CSS.match(new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`));
    assert.ok(m, sel);
    return m[1];
  };
  const step = rule('.home-anim-step');
  assert.match(step, /grid-template-columns: 16px minmax\(0, 1fr\);/);
  assert.match(step, /grid-template-areas: 'coin label' 'coin trade';/);
  const trade = rule('.home-anim-trade');
  assert.match(trade, /grid-area: trade;/);
  assert.match(trade, /overflow-wrap: anywhere;/);
  assert.match(rule('.home-anim-label'), /overflow-wrap: anywhere;/);
  for (const m of PLAN_CSS.matchAll(/([^{}]*home-anim-(?:trade|label)[^{}]*)\{([^}]*)\}/g)) {
    assert.doesNotMatch(m[2], /position\s*:\s*absolute/, m[1]);
    assert.doesNotMatch(m[2], /(?:^|;|\s)(?:height|max-height)\s*:/, m[1]);
    assert.doesNotMatch(m[2], /white-space\s*:\s*nowrap/, m[1]);
  }
  // Narrow vault column on phones, as measured by budgetTextWidth.
  assert.match(PLAN_CSS, /@media \(max-width: 480px\) \{\s*\.home-anim \{ grid-template-columns: 64px minmax\(0, 1fr\);/);
  assert.match(HERO, /className="home-anim-label"/);
  assert.match(HERO, /className="home-anim-trade"/);
});

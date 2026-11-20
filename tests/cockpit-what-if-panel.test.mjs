// 'What if…?' as a list and a detail panel: three groups of compact rows, one panel for the selected scenario (title,
// story, loop), its actions once each, ↑ ↓ to choose and Enter to open; the loop leaves 'Under the hood'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../apps/web/src/copy/en.js';
import { parseRoute } from '../apps/web/src/logic/routes.js';
import { SCENARIOS } from '../apps/web/src/logic/scenarios.js';
import { panelFor, rowIds, selectNext, selectPrev, whatIfKey, whatIfModel } from '../apps/web/src/logic/what-if.js';
import { read } from './cockpit-scenario-helpers.mjs';

const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));
const MODEL = whatIfModel(SCENARIOS, CONFIG);

test('three groups of compact rows { id, title, outcome, negative } with no action', () => {
  assert.deepEqual(MODEL.groups.map((g) => g.title), ['Single job', 'Your money is safe', 'It keeps running']);
  for (const g of MODEL.groups) {
    for (const row of g.rows) {
      assert.deepEqual(Object.keys(row).sort(), ['id', 'negative', 'outcome', 'simulated', 'title']);
      assert.ok(row.title && row.outcome, row.id);
    }
  }
  assert.equal(rowIds(MODEL).length, SCENARIOS.length);
});

test('selecting a row gives the panel of the same scenario; each action once', () => {
  for (const id of rowIds(MODEL)) {
    const panel = panelFor(id, CONFIG);
    assert.equal(panel.id, id);
    assert.equal(panel.loop, id, 'the loop drawn is the selected scenario');
    const row = MODEL.groups.flatMap((g) => g.rows).find((r) => r.id === id);
    assert.equal(panel.title, row.title);
    assert.ok(panel.story);
    const kinds = panel.actions.map((a) => a.kind);
    assert.equal(new Set(kinds).size, kinds.length, `${id}: no action twice`);
    assert.equal(kinds.filter((k) => k === 'run').length, 1, `${id}: ran on testnet`);
    assert.equal(kinds.filter((k) => k === 'sim').length, 1);
    for (const a of panel.actions) {
      const route = parseRoute(a.href);
      assert.equal(route.id, id);
      assert.equal(route.mode, a.mode);
    }
  }
  const s1 = panelFor('S1', CONFIG);
  // Lot 2 (18/11): the proof first. 'Real run, with proofs' leads and is the primary action; the wallet comes last.
  assert.deepEqual(s1.actions.map((a) => a.label), ['Real run, with proofs', 'Simulation', 'Test with your wallet']);
  assert.deepEqual(s1.actions.map((a) => a.primary), [true, false, false]);
  // Without a real run the wallet is the primary action again.
  assert.deepEqual(panelFor('S1', {}).actions.filter((a) => a.primary).map((a) => a.kind), ['wallet']);
  assert.equal(t('whatIf.action.wallet'), 'Test with your wallet');
  // Without association: no 'Real run, with proofs'.
  assert.equal(panelFor('S1', {}).actions.some((a) => a.kind === 'run'), false);
  assert.equal(panelFor('ZZ', CONFIG), null);
});

test('keyboard: ↓ ↑ walk the list (bounded), Enter opens the scenario route', () => {
  const ids = rowIds(MODEL);
  let id = ids[0];
  for (let i = 1; i < ids.length; i += 1) {
    id = selectNext(MODEL, id);
    assert.equal(id, ids[i]);
  }
  assert.equal(selectNext(MODEL, id), ids.at(-1), 'stays on the last row');
  for (let i = ids.length - 2; i >= 0; i -= 1) {
    id = selectPrev(MODEL, id);
    assert.equal(id, ids[i]);
  }
  assert.equal(selectPrev(MODEL, id), ids[0], 'stays on the first row');
  assert.deepEqual(whatIfKey(MODEL, ids[0], 'ArrowDown'), { type: 'select', id: ids[1] });
  assert.deepEqual(whatIfKey(MODEL, ids[1], 'ArrowUp'), { type: 'select', id: ids[0] });
  const open = whatIfKey(MODEL, 'E4', 'Enter');
  assert.equal(open.type, 'open');
  assert.deepEqual({ ...parseRoute(open.href) }, { screen: 'scenario', id: 'E4' });
  assert.equal(whatIfKey(MODEL, 'E4', 'a'), null);
});

test('HeroLoop is rendered by the panel of "What if…?" and no longer by "Under the hood"; sticky panel, phone accordion', () => {
  const section = read('apps', 'web', 'src', 'components', 'WhatIfSection.jsx');
  assert.match(section, /import HeroLoop from '\.\/HeroLoop\.jsx';/);
  assert.match(section, /<HeroLoop scenarioId=\{panel\.loop\}/);
  assert.equal((section.match(/<WhatIfPanel\b/g) ?? []).length, 2, 'inline (phone) or aside (desktop), never both');
  assert.match(section, /\{mobile && on && panel && <WhatIfPanel/);
  assert.match(section, /\{!mobile && panel && <WhatIfPanel/);
  assert.match(section, /panel\.actions\.map/);
  assert.match(section, /onKeyDown=\{onKey\}/);
  const app = read('apps', 'web', 'src', 'App.jsx');
  assert.doesNotMatch(app, /HeroLoop/);
  const hood = app.slice(app.indexOf('<section className="home-hood"'), app.indexOf('</section>', app.indexOf('<section className="home-hood"')));
  assert.match(hood, /<BoardsBar \/>/);
  assert.match(hood, /<MeasuredHero \/>/);
  assert.doesNotMatch(read('apps', 'web', 'src', 'components', 'BoardsBar.jsx'), /HeroLoop/);
  const css = read('apps', 'web', 'src', 'launchpad.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.what-if-panel \{[^}]*position: sticky;/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*?\.what-if-panel\.is-accordion \{[^}]*position: static;/);
});

test('What if…?: the animated architecture right under the title, sticky; three actions with a hint each', () => {
  const section = read('apps', 'web', 'src', 'components', 'WhatIfSection.jsx');
  const dock = section.indexOf('<div className="what-if-dock">');
  assert.ok(dock > section.indexOf("t('whatIf.lead')") && dock < section.indexOf('<div className="what-if-layout">'), 'title, loop, then the list');
  assert.ok(section.indexOf('<HeroLoop') > dock && section.indexOf('<HeroLoop') < section.indexOf('<div className="what-if-layout">'));
  assert.match(section, /<span className="what-if-action-hint">\{a\.hint\}<\/span>/);
  const css = read('apps', 'web', 'src', 'launchpad.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.what-if-dock \{\n\s*position: sticky; top: 0;/);
  for (const a of panelFor('S1', {}).actions) assert.ok(a.hint, a.kind);
});

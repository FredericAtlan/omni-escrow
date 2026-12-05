// Home page of the pool story: P1 is the main scenario, every existing scenario sits in exactly one
// 'What if…?' group (S1 in 'Single job'), 'Plan your own' stays hidden until enabled, imposed English labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { heroCards } from '../apps/web/src/logic/hero-routes.js';
import { isPlayed } from '../apps/web/src/logic/picker.js';
import { HOME, parseRoute, PLAN_NEW, planRoute, routeHash } from '../apps/web/src/logic/routes.js';
import {
  homeHeroActions, MAIN_PLAN_ID, PLAN_P1, PLAN_YOUR_OWN_ENABLED, planById, SCENARIO_IDS, SCENARIOS, whatIfGroups,
} from '../apps/web/src/logic/scenarios.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));

test('P1 is the main scenario of the home page, first card of the hero', () => {
  assert.equal(MAIN_PLAN_ID, 'P1');
  assert.equal(planById(MAIN_PLAN_ID), PLAN_P1);
  const app = read('apps', 'web', 'src', 'App.jsx');
  assert.match(app, /<HomeHero\b/);
  assert.match(app, /<WhatIfSection\b/);
  assert.match(read('apps', 'web', 'src', 'logic', 'hero-routes.js'), /export const HERO_PLAN_ID = 'P1';/);
  assert.ok(app.indexOf('<HomeHero') < app.indexOf('<WhatIfSection'), 'hero first, then What if…?');
  assert.ok(app.indexOf('<WhatIfSection') < app.indexOf('<section className="home-hood"'), 'boards and measures at the bottom');
  assert.doesNotMatch(app, /home\.hood\.lead|hood-title/, 'no heading nor lead over the boards');
  assert.match(app, /<BoardsBar \/>/);
  assert.match(app, /<MeasuredHero \/>/);
});

test('every existing scenario is in exactly one "What if…?" group; S1 in "Single job"; none removed', () => {
  assert.deepEqual(whatIfGroups.map((g) => g.key), ['single', 'safe', 'running']);
  const placed = whatIfGroups.flatMap((g) => g.ids);
  assert.equal(placed.length, new Set(placed).size, 'no scenario twice');
  assert.deepEqual([...placed].sort(), [...SCENARIO_IDS].sort(), 'the whole catalog');
  assert.deepEqual(whatIfGroups.find((g) => g.key === 'single').ids, ['S1']);
  assert.equal(SCENARIOS.length, 11, 'the 11 scenarios are kept');
  assert.equal(t('whatIf.group.safe'), 'Your money is safe');
  assert.equal(t('whatIf.group.running'), 'It keeps running');
  assert.equal(t('whatIf.group.single'), 'Single job');
  assert.equal(t('whatIf.title'), 'What if…?');
});

test('"Simulated" badge for a scenario without testnet association', () => {
  assert.equal(t('whatIf.simulated'), 'Simulated');
  const section = read('apps', 'web', 'src', 'components', 'WhatIfSection.jsx');
  assert.match(section, /row\.simulated && <span className="what-if-sim">\{t\('whatIf\.simulated'\)\}/);
  // With the current record every catalog scenario was played, so none is marked.
  for (const s of SCENARIOS) assert.equal(isPlayed(s, CONFIG), true, s.id);
  assert.equal(isPlayed(SCENARIOS[0], {}), false);
});

test('"Plan your own": the form #/plan/new, reached from the hero pre-filled with the pool plan', () => {
  assert.equal(PLAN_YOUR_OWN_ENABLED, true, 'Plan your own enabled');
  assert.equal(t('home.hero.planOwn'), 'Plan your own');
  // Rendered list of hero buttons: 'Watch the pool project' then 'Plan your own'.
  assert.deepEqual(homeHeroActions().map((a) => a.key), ['watch', 'planOwn']);
  assert.deepEqual(homeHeroActions({ planYourOwnEnabled: false }).map((a) => a.key), ['watch'], 'the switch still works');
  assert.equal(routeHash(PLAN_NEW), '#/plan/new');
  assert.equal(parseRoute('#/plan/new'), PLAN_NEW);
  const app = read('apps', 'web', 'src', 'App.jsx');
  // Signed plan (03/12): the pre-filled form is reached from the pool project's screen, no longer from the P1 card.
  assert.equal(heroCards(null)[0].links.find((l) => l.key === 'wallet'), undefined, 'no wallet button on the P1 card');
  assert.match(app, /<PlanBuilder\b/);
  assert.deepEqual(homeHeroActions({ planYourOwnEnabled: true }).map((a) => a.key), ['watch', 'planOwn'], 'Plan your own switch');
  assert.equal(t(homeHeroActions({ planYourOwnEnabled: true })[1].labelKey), 'Plan your own');
  const hero = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
  // The hero has no button element (its card actions are links); since 02/12 (owner request) it links the empty form.
  const code = hero.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal((code.match(/<button\b/g) ?? []).length, 0, 'no button element: links styled as buttons');
  assert.match(code, /<SignedPlanWhy planHref=\{SIGNED_PLAN_HREF\} \/>/, "the 'Why a signed plan' rectangle under the cards (it replaced the explainer and its 'Your projects' link, 05/12)");
  assert.doesNotMatch(code, /PLAN_YOUR_OWN_ENABLED|heroStats/);
});

test('imposed labels present in copy/en.js (steps, trades, scenario name)', () => {
  const values = new Set(Object.values(COPY));
  for (const label of ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover',
    'Excavation crew', 'Pool builder', 'Heating installer', 'Pool project']) {
    assert.ok(values.has(label), label);
  }
  for (const s of PLAN_P1.steps) assert.ok(COPY[s.labelKey], s.labelKey);
  assert.equal(t(PLAN_P1.titleKey), 'Pool project');
  assert.equal(t('plan.owner'), 'You');
  assert.equal(t('plan.owner.name'), 'Homeowner');
});

test('new plan and home copy is English and never says DAO', () => {
  for (const [k, v] of Object.entries(COPY)) {
    if (!/^(plan|home|whatIf)\./.test(k)) continue;
    assert.doesNotMatch(v, /\bDAO\b/, k);
    assert.doesNotMatch(v, /[àâçéèêëîïôûùüÿœ]/i, `${k}: English only`);
  }
});

test('routes: #/scenario/P1 opens the plan screen (Simulate or Real run), unknown ids still go home', () => {
  assert.deepEqual({ ...parseRoute('#/scenario/P1') }, { screen: 'plan', id: 'P1' });
  assert.deepEqual({ ...parseRoute('#/scenario/p1/real-run') }, { screen: 'plan', id: 'P1', mode: 'live' });
  assert.deepEqual({ ...parseRoute('#/scenario/P1/simulate') }, { screen: 'plan', id: 'P1', mode: 'simulate' });
  assert.equal(parseRoute('#/scenario/P1/wallet'), HOME, 'no wallet route for a plan');
  assert.equal(parseRoute('#/scenario/P9'), HOME);
  assert.equal(routeHash(planRoute('P1', 'live')), '#/scenario/P1/real-run');
  assert.equal(routeHash(planRoute('P1')), '#/scenario/P1');
  assert.deepEqual({ ...parseRoute('#/scenario/S1') }, { screen: 'scenario', id: 'S1' }, 'scenarios unchanged');
});

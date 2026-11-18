// Links between the cockpit and the 3D page: 'See it in 3D' in the home hero (beside 'See the proofs') and on the
// Real run screen of the pool project; 'Back to the cockpit' on the 3D page. Relative URLs only (base './').
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { t } from '../apps/web/src/copy/en.js';
import { heroCards } from '../apps/web/src/logic/hero-routes.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const HERO = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
const PLAN = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
const PAGE = read('apps', 'web', 'pool-3d.html');
const LINK = /<a\b[^>]*href="\.\/pool-3d\.html\?scenario=P1&amp;view=3d"[^>]*>\{t\('home\.hero\.see3d'\)\}<\/a>/;

test("copy key home.hero.see3d is 'See it in 3D'", () => {
  assert.equal(t('home.hero.see3d'), 'See it in 3D');
});

// B11 finish (17/11), then the card buttons: 'Replay in 3D' is the primary button of the P1 card, right before
// 'On-chain proofs', and opens the replay of P1 directly (./pool-3d.html?scenario=P1&view=3d).
test("the home hero's P1 card links to the 3D page beside 'On-chain proofs'", () => {
  const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));
  const p1 = heroCards(CONFIG)[0];
  const keys = p1.links.map((l) => l.key);
  const see3d = p1.links.find((l) => l.key === 'see3d');
  assert.equal(see3d.labelKey, 'home.hero.card.replay3d');
  assert.equal(see3d.label, t('home.hero.card.replay3d'));
  assert.equal(see3d.label, 'Replay in 3D');
  assert.equal(see3d.primary, true);
  assert.equal(see3d.href, './pool-3d.html?scenario=P1&view=3d');
  assert.match(see3d.href, /^\.\/pool-3d\.html\?/, 'relative URL');
  assert.equal(keys.indexOf('proofs'), keys.indexOf('see3d') + 1, 'On-chain proofs right beside it');
  assert.match(HERO, /card\.links\.map\(/, 'rendered from the card links');
});

test('the Real run screen of the pool project links to the 3D replay of the same project (./pool-3d.html?scenario=P1&view=3d)', () => {
  assert.match(PLAN, LINK);
  assert.match(PLAN, /\{live && plan\.id === MAIN_PLAN_ID && liveIds !== null && \(/, 'only for P1 in Real run');
});

test("the 3D page has 'Back to the cockpit' to ./index.html#/", () => {
  assert.match(PAGE, /<a\b[^>]*href="\.\/index\.html#\/"[^>]*>Back to the cockpit<\/a>/);
  for (const m of PAGE.matchAll(/\b(?:href|src)="([^"]+)"/g)) assert.match(m[1], /^\.\//, `relative URL: ${m[1]}`);
});

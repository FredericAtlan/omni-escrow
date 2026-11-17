// Links between the cockpit and the 3D page: 'See it in 3D' in the home hero (beside 'See the proofs') and on the
// Real run screen of the pool project; 'Back to the cockpit' on the 3D page. Relative URLs only (base './').
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { t } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const HERO = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
const PLAN = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
const PAGE = read('apps', 'web', 'pool-3d.html');
const LINK = /<a\b[^>]*href="\.\/pool-3d\.html"[^>]*>\{t\('home\.hero\.see3d'\)\}<\/a>/;

test("copy key home.hero.see3d is 'See it in 3D'", () => {
  assert.equal(t('home.hero.see3d'), 'See it in 3D');
});

test("the home hero links to ./pool-3d.html beside 'See the proofs'", () => {
  assert.match(HERO, LINK);
  const proofs = HERO.indexOf('links.proof.linkKey');
  const see3d = HERO.indexOf("t('home.hero.see3d')");
  assert.ok(proofs > 0 && see3d > proofs, 'right after See the proofs');
  const block = HERO.slice(HERO.indexOf('{links.proof && ('), HERO.indexOf('home-hero-actions'));
  assert.ok(block.includes("t('home.hero.see3d')"), 'inside the proof line (shown when P1 ran on testnet)');
});

test('the Real run screen of the pool project links to ./pool-3d.html', () => {
  assert.match(PLAN, LINK);
  assert.match(PLAN, /\{live && plan\.id === MAIN_PLAN_ID && liveIds !== null && \(/, 'only for P1 in Real run');
});

test("the 3D page has 'Back to the cockpit' to ./index.html#/", () => {
  assert.match(PAGE, /<a\b[^>]*href="\.\/index\.html#\/"[^>]*>Back to the cockpit<\/a>/);
  for (const m of PAGE.matchAll(/\b(?:href|src)="([^"]+)"/g)) assert.match(m[1], /^\.\//, `relative URL: ${m[1]}`);
});

// Home hero: the home hero shows the two ways to build the pool side by side: 'I pay each trade when its step is done' (proof line of
// the real run, 'See the proofs', 'See it in 3D') and 'I buy the kit and hire the trades' (8 steps, 7 trades, 2 paid
// by the day, materials bought directly, 'Simulated' until its run is recorded, 'The plan', 'Replay in 3D' and 'On-chain proofs').
// The title no longer speaks of one mode; pool-3d.html?scenario=P4 opens scenario 2 without the entry card.
// Cross-checks (part): no 0x value, English only, stacked on phones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { COPY, t } from '../apps/web/src/copy/en.js';
import { heroCardCounts, heroCards, homeHeroLinks, P4_3D_HREF, P4_PLAN_HREF } from '../apps/web/src/logic/hero-routes.js';
import { initialRoute } from '../apps/web/src/pool3d/opening.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const HERO = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
const CODE = HERO.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const CSS = read('apps', 'web', 'src', 'launchpad.css');
const MAIN = read('apps', 'web', 'src', 'pool3d', 'main.js');
const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));

test('the title speaks of the three ways to pay', () => {
  assert.equal(t('home.hero.title'), 'Build a pool. The budget is locked; Reactive pays each trade — per task, continuously or on a signed plan.');
});

test('two cards, side by side, with the labels of the 3D entry card', () => {
  const [p1, p4] = heroCards(CONFIG);
  assert.deepEqual([p1.id, p4.id], ['P1', 'P4'], 'P1 first, then P4');
  assert.equal(t(p1.titleKey), 'I pay each trade when its step is done');
  assert.equal(t(p4.titleKey), 'I buy the kit and hire the trades');
  assert.equal(p1.title, 'I pay each trade when its step is done');
  assert.equal(p4.title, 'I buy the kit and hire the trades');
  assert.match(t(p1.modeKey), /One escrow per step/);
  assert.equal(p1.pay, '⏹ PAY PER TASK', 'lot 3: the way to pay heads the card');
  // One template renders both cards (one <article className="home-hero-card …"> inside cards.map).
  assert.equal((CODE.match(/<article\b[^>]*className=\{`home-hero-card /g) ?? []).length, 1);
  assert.match(CODE, /\{cards\.map\(\(card\) => \(/);
  assert.match(CSS, /\.home-hero-cards \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  // Signed plan (03/12): a third card; one row from 1100 px, two columns from 900 px (05/12: was 700), stacked below.
  assert.match(CSS, /@media \(min-width: 1100px\) \{\s*\.home-hero-cards \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/, 'three on one row');
  assert.match(CSS, /@media \(max-width: 899px\) \{\s*\.home-hero-cards \{ grid-template-columns: minmax\(0, 1fr\); \}/, 'stacked under 900 px');
});

test('P1 card: fact line of the real run, Check the proofs and Watch in 3D as card buttons', () => {
  const links = homeHeroLinks(CONFIG);
  assert.equal(t(links.proof.textKey), 'Tested for real on Ethereum Sepolia: 6 escrows, 5 steps paid by Reactive Network, 1 refund by the Reactive cron, re-assigned to a new trade.');
  assert.equal(t(links.proof.linkKey), 'Real run, with proofs');
  const p1 = heroCards(CONFIG)[0];
  assert.deepEqual([...p1.facts], [t(links.proof.textKey)]);
  assert.equal(p1.live, true);
  const byKey = Object.fromEntries(p1.links.map((l) => [l.key, l]));
  assert.equal(byKey.proofs.label, 'Check the proofs');
  assert.equal(byKey.proofs.href, links.proof.href);
  assert.equal(byKey.see3d.label, 'Watch in 3D');
  assert.equal(byKey.see3d.href, './pool-3d.html?scenario=P1&view=3d');
  assert.match(CODE, /className=\{`\$\{HERO_CARD_LINK_CLASS\}\$\{l\.primary \? ' is-primary' : ''\}`\} href=\{l\.href\}>\{l\.label\}<\/a>/);
});

test('P4 card: 8 steps, 7 trades, 2 paid by the day, materials bought directly, no badge once run, proof line first, See the plan, Watch in 3D and Check the proofs', () => {
  const p4 = heroCards(CONFIG)[1];
  assert.deepEqual({ ...heroCardCounts() }, { steps: 8, trades: 7, byDay: 2 });
  assert.equal(t('home.hero.p4.facts', heroCardCounts()), '8 steps, 7 trades, 2 paid continuously (money flows every second), materials bought directly.');
  assert.deepEqual([...p4.facts], [
    'Tested for real on Ethereum Sepolia: 6 escrows paid by Reactive Network, 3 streams paid by the second, 8 purchases; Reactive paused a landscaper who stopped checking in, a second one finished the job.',
    '8 steps, 7 trades, 2 paid continuously (money flows every second), materials bought directly.',
  ]);
  assert.equal(p4.live, true, 'the live dot on the proof line');
  // Recorded run P4R (run 9 on Sepolia, 17/11): the 'Simulated' badge is gone; it comes back only without P4R.
  assert.equal(p4.simulated, false);
  assert.equal(t('home.hero.p4.badge'), 'Simulated');
  assert.equal('badge' in p4, false);
  assert.deepEqual(p4.links.map((l) => [t(l.labelKey), l.href]), [
    ['See the plan', './pool-3d.html?scenario=P4'],
    ['Watch in 3D', './pool-3d.html?scenario=P4&view=3d'],
    ['Check the proofs', '#/scenario/P4/real-run?audit=1'],
  ]);
  assert.equal(P4_PLAN_HREF, './pool-3d.html?scenario=P4');
  assert.equal(P4_3D_HREF, './pool-3d.html?scenario=P4&view=3d');
  assert.match(CODE, /\{card\.badge && <span className="home-hero-card-badge">\{card\.badge\}<\/span>\}/);
  assert.match(CODE, /card\.facts\.map\(/);
  assert.match(CODE, /href=\{l\.href\}/);
});

test('pool-3d.html?scenario=P4 opens scenario 2 directly, on its plan view; &view=3d goes to the scene with WebGL', () => {
  assert.deepEqual({ ...initialRoute('?scenario=P4') }, { screen: 'plan', scenarioId: 'P4' });
  assert.deepEqual({ ...initialRoute('?scenario=P4&view=3d') }, { screen: 'scene', scenarioId: 'P4' });
  assert.deepEqual({ ...initialRoute('?scenario=P4&view=3d', { webgl: false }) }, { screen: 'plan', scenarioId: 'P4' });
  assert.deepEqual({ ...initialRoute('?scenario=P1') }, { screen: 'plan', scenarioId: 'P1' });
  assert.deepEqual({ ...initialRoute('') }, { screen: 'entry', scenarioId: null });
  assert.deepEqual({ ...initialRoute('?scenario=X9') }, { screen: 'entry', scenarioId: null });
  assert.match(MAIN, /const route = initialRoute\(location\.search, \{ webgl \}\);/);
  assert.match(MAIN, /if \(route\.scenarioId\) choose\(route\.scenarioId\);/);
  assert.doesNotMatch(MAIN, /route\.screen === 'scene'\) go\('start'\)/, '20/11: no animation without Play');
});

test('no 0x value, English text only in the hero', () => {
  const copy = Object.entries(COPY).filter(([k]) => k.startsWith('home.hero.')).map(([, v]) => v).join('\n');
  for (const text of [HERO, copy, read('apps', 'web', 'src', 'logic', 'hero-routes.js')]) assert.doesNotMatch(text, /0x[0-9a-fA-F]{6,}/);
  assert.doesNotMatch(copy, /[À-ÿœ]/, 'no accented letter');
  assert.doesNotMatch(copy, /%/);
});

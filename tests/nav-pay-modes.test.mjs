// Lot 3 (18/11): the two ways to pay, named the same everywhere. 'Per task' (one escrow per step, paid on approval)
// and 'Continuous' (a stream paid by the second, paused by Reactive without a check-in): the home title carries both,
// each home card and each 3D entry choice opens with its way to pay, and the old wording is gone. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';
import { heroCards, heroTitleParts } from '../apps/web/src/logic/hero-routes.js';
import { PAY_LABELS } from '../apps/web/src/pool3d/scenarios-3d.js';
import { MODE_LABELS } from '../apps/web/src/logic/stream-sim.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));

test('the home title names the three ways to pay and says Reactive pays', () => {
  const title = t('home.hero.title');
  assert.match(title, /Reactive pays/);
  const accents = heroTitleParts(title).filter((p) => p.accent);
  assert.deepEqual(accents.map((p) => [p.accent, p.text]), [['step', 'per task'], ['second', 'continuously'], ['signed', 'on a signed plan']]);
});

test('each home card opens with its way to pay, from the copy', () => {
  const [p1, p4] = heroCards(CONFIG);
  assert.deepEqual([p1.payKey, p4.payKey], ['pay.perTask', 'pay.continuous']);
  assert.deepEqual([p1.pay, p4.pay], [t('pay.perTask'), t('pay.continuous')]);
  const hero = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
  assert.match(hero, /home-hero-card-pay is-\$\{card\.id === 'P1' \? 'task' : 'stream'\}/);
  assert.ok(hero.indexOf('home-hero-card-pay') < hero.indexOf('<h2 className="home-hero-card-title"'), 'the way to pay comes before the card title');
});

test('the 3D entry choices carry the same labels as the cockpit', () => {
  assert.deepEqual({ ...PAY_LABELS }, { perTask: t('pay.perTask'), continuous: t('pay.continuous') });
  const opening = read('apps', 'web', 'src', 'pool3d', 'opening.js');
  assert.match(opening, /<span class="choice-pay">\$\{escapeHtml\(c\.payLabel\)\}<\/span>/);
  assert.match(opening, /<span class="choice-line">\$\{escapeHtml\(c\.payLine\)\}<\/span>/);
  assert.deepEqual(Object.values(MODE_LABELS).sort(), ['Continuous', 'Per task']);
});

test('the old wording (by the day / by the task) is gone from the web app', () => {
  const files = [
    ['copy', 'en.js'], ['logic', 'stream-sim.js'], ['logic', 'hero-routes.js'], ['pool3d', 'plan-panel.js'], ['pool3d', 'plan-view.js'],
    ['pool3d', 'streams-3d.js'], ['pool3d', 'main.js'], ['pool3d', 'scenarios-3d.js'], ['pool3d', 'opening.js'], ['pool3d', 'run-data.js'],
  ];
  for (const f of files) assert.doesNotMatch(read('apps', 'web', 'src', ...f), /by the (day|task)/i, f.join('/'));
  assert.doesNotMatch(read('apps', 'web', 'pool-3d.html'), /by the (day|task)/i);
});

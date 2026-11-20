// B11 (18/11) — journey of the 3D page: choice → 3D planning (right panel open) → animation ⇄ pause → planning; the
// flat SVG view is only the fallback without WebGL or under reduced motion; the hero links open planning / animation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { bodyScreen, initialJourney, step } from '../apps/web/src/pool3d/journey.js';
import { resolveEntry } from '../apps/web/src/pool3d/entry-route.js';
import { panelMode } from '../apps/web/src/pool3d/plan-panel.js';
import { renderPlanView } from '../apps/web/src/pool3d/plan-view.js';
import { heroCards, heroLinkScreen, P1_3D_HREF, P1_PLAN_HREF, P4_3D_HREF, P4_PLAN_HREF } from '../apps/web/src/logic/hero-routes.js';

const MAIN = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8');
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'config', 'live-scenarios.json'), 'utf8'));

test('journey:with WebGL, choose → planning → start → animation → pause → resume → backToPlanning, never a flat screen', () => {
  let s = initialJourney({ webgl: true, reducedMotion: false });
  assert.equal(s.screen, 'choice');
  const seen = [s.screen];
  for (const [action, want, paused] of [
    [{ type: 'choose', scenario: 'P1' }, 'planning', false],
    [{ type: 'start' }, 'animation', false],
    [{ type: 'pause' }, 'animation', true],
    [{ type: 'resume' }, 'animation', false],
    [{ type: 'backToPlanning' }, 'planning', false],
  ]) {
    s = step(s, action);
    seen.push(s.screen);
    assert.equal(s.screen, want, action.type);
    assert.equal(s.paused, paused, action.type);
    assert.equal(s.scenario, 'P1');
    if (s.screen === 'planning') assert.equal(panelMode(s).open, true, 'the Plan panel is open in planning');
  }
  assert.ok(!seen.includes('flat-fallback'));
  assert.equal(step(s, { type: 'changeScenario' }).screen, 'choice');
  assert.equal(step(s, { type: 'changeScenario' }).scenario, null);
  // Every entry of the URL with WebGL avoids the flat screen too.
  for (const q of ['', '?scenario=P1', '?scenario=P4', '?scenario=P1&view=3d', '?scenario=P4&view=3d', '?auto']) {
    const j = initialJourney({ webgl: true, reducedMotion: false, entry: resolveEntry(q) });
    assert.notEqual(j.screen, 'flat-fallback', q);
  }
  // In the page, the 3D planning and the animation both show the scene.
  assert.equal(bodyScreen('planning'), 'scene');
  assert.equal(bodyScreen('animation'), 'scene');
});

test('journey:without WebGL or under reduced motion the flat fallback, which keeps 6 rows and 17 proof links for P1', () => {
  for (const env of [{ webgl: false, reducedMotion: false }, { webgl: true, reducedMotion: true }]) {
    let s = initialJourney(env);
    s = step(s, { type: 'choose', scenario: 'P1' });
    assert.equal(s.screen, 'flat-fallback');
    assert.equal(step(s, { type: 'start' }).screen, 'flat-fallback', 'no animation in the fallback');
    assert.equal(initialJourney({ ...env, entry: resolveEntry('?scenario=P4&view=3d', env) }).screen, 'flat-fallback');
  }
  const flat = renderPlanView('P1', { webgl: false });
  assert.equal([...flat.matchAll(/<tr class="step-row"/g)].length, 6);
  assert.equal([...flat.matchAll(/data-proof-link=/g)].length, 17);
});

test('entry:The plan → planning, Replay in 3D → animation, for P1 and P4; the hero links are unchanged', () => {
  assert.deepEqual({ ...heroLinkScreen(P1_PLAN_HREF) }, { scenario: 'P1', screen: 'planning', auto: false });
  assert.deepEqual({ ...heroLinkScreen(P4_PLAN_HREF) }, { scenario: 'P4', screen: 'planning', auto: false });
  // 20/11: 'Replay in 3D' opens the plan too; Play starts the animation (it opened the animation at once).
  assert.deepEqual({ ...heroLinkScreen(P1_3D_HREF) }, { scenario: 'P1', screen: 'planning', auto: false });
  assert.deepEqual({ ...heroLinkScreen(P4_3D_HREF) }, { scenario: 'P4', screen: 'planning', auto: false });
  const [p1, p4] = heroCards(CONFIG);
  const hrefs = (c) => Object.fromEntries(c.links.map((l) => [l.label, l.href]));
  assert.deepEqual(hrefs(p1), {
    'The plan': './pool-3d.html?scenario=P1', 'Replay in 3D': './pool-3d.html?scenario=P1&view=3d',
    'Real run': '#/scenario/P1/real-run?audit=1', 'Try with your wallet': hrefs(p1)['Try with your wallet'],
  });
  assert.match(hrefs(p1)['Try with your wallet'], /^#\//);
  assert.deepEqual(hrefs(p4), {
    'The plan': './pool-3d.html?scenario=P4', 'Replay in 3D': './pool-3d.html?scenario=P4&view=3d', 'Real run': '#/scenario/P4/real-run?audit=1',
  });
});

test('main.js drives the journey: planning in 3D, flat fallback only without WebGL or under reduced motion', () => {
  assert.match(MAIN, /from '\.\/journey\.js'/);
  assert.match(MAIN, /initialJourney\(/);
  assert.match(MAIN, /prefers-reduced-motion: reduce/);
  assert.match(MAIN, /scene3d\.plan\(scenarioId/);
});

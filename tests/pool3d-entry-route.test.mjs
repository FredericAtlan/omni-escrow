// Entry routing of the 3D page (pool3d/entry-route.js, re-exported by opening.js): ?scenario=P1&view=3d opens the replay
// of P1 without the choice card nor an intermediate plan view; the other entries keep their behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { initialRoute, nextScreen, resolveEntry } from '../apps/web/src/pool3d/opening.js';
import * as direct from '../apps/web/src/pool3d/entry-route.js';

const MAIN = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8');
const ROUTE_SRC = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'entry-route.js'), 'utf8');

test('direct 3D: ?scenario=P1&view=3d gives the 3D replay of P1, no choice screen', () => {
  // 20/11: the 3D always opens on the plan, Play starts the animation (it opened the animation at once).
  assert.deepEqual({ ...resolveEntry('?scenario=P1&view=3d') }, { scenario: 'P1', screen: 'planning', auto: false });
  assert.deepEqual({ ...initialRoute('?scenario=P1&view=3d') }, { screen: 'scene', scenarioId: 'P1' });
  // main.js: a scenario in the URL skips the entry card (choose); since 20/11 it opens on the plan and Play starts the replay.
  assert.match(MAIN, /const route = initialRoute\(location\.search, \{ webgl \}\);/);
  assert.match(MAIN, /if \(route\.scenarioId\) choose\(route\.scenarioId\);/);
  assert.doesNotMatch(MAIN, /route\.screen === 'scene'\) go\('start'\)/, '20/11: no animation without Play');
  // Without WebGL the 3D cannot start: it opens the flat fallback of P1, never the choice card.
  assert.deepEqual({ ...resolveEntry('?scenario=P1&view=3d', { webgl: false }) }, { scenario: 'P1', screen: 'flat-fallback', auto: false });
  assert.deepEqual({ ...resolveEntry('?scenario=P1', { reducedMotion: true }) }, { scenario: 'P1', screen: 'flat-fallback', auto: false });
});

test('existing entries keep their behaviour (journey vocabulary: The plan → planning, Replay in 3D → animation)', () => {
  assert.deepEqual({ ...resolveEntry('') }, { scenario: null, screen: 'choice', auto: false });
  assert.deepEqual({ ...resolveEntry() }, { scenario: null, screen: 'choice', auto: false });
  assert.deepEqual({ ...resolveEntry('?scenario=X9') }, { scenario: null, screen: 'choice', auto: false });
  assert.deepEqual({ ...resolveEntry('?view=3d') }, { scenario: null, screen: 'choice', auto: false });
  assert.deepEqual({ ...resolveEntry('?scenario=P1') }, { scenario: 'P1', screen: 'planning', auto: false });
  assert.deepEqual({ ...resolveEntry('?scenario=P4') }, { scenario: 'P4', screen: 'planning', auto: false });
  assert.deepEqual({ ...resolveEntry('?scenario=P4&view=3d') }, { scenario: 'P4', screen: 'planning', auto: false });
  assert.deepEqual({ ...resolveEntry('?scenario=p4&view=3D') }, { scenario: 'P4', screen: 'planning', auto: false });
  assert.deepEqual({ ...resolveEntry('?auto') }, { scenario: 'P1', screen: 'animation', auto: true });
  assert.deepEqual({ ...initialRoute('?scenario=P4') }, { screen: 'plan', scenarioId: 'P4' });
  assert.equal(nextScreen('entry', 'choose'), 'plan');
  assert.equal(nextScreen('scene', 'planView'), 'plan', 'Plan view kept');
});

test('opening.js re-exports the pure routing; the routing module has no DOM nor three', () => {
  assert.equal(resolveEntry, direct.resolveEntry);
  assert.equal(initialRoute, direct.initialRoute);
  assert.doesNotMatch(ROUTE_SRC, /\bimport\b/);
  assert.doesNotMatch(ROUTE_SRC, /\bdocument\.|\bwindow\.|from ['"][^'"]*three/);
});

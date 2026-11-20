// Top bar of the 3D (decisions of 20/11): play, pause, best view, plan view and sound as icons (their words stay the
// accessible name), 'Audit this run in the cockpit' in the bar (the words of the end card) for both scenarios, the Plan panel folded while the
// 3D plays, the left list folded by default, and the 3D always opening on the plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { hudIcon, hudName } from '../apps/web/src/pool3d/hud-icons.js';
import { resolveEntry } from '../apps/web/src/pool3d/entry-route.js';

const web = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');

test('icons: from the current label of each button', () => {
  assert.equal(hudIcon('play', 'Replay the real run'), '▶');
  assert.equal(hudIcon('play', 'Play the replay'), '▶');
  assert.equal(hudIcon('play', 'Pause the replay'), '❚❚');
  assert.equal(hudIcon('pause', '❚❚ Pause'), '❚❚');
  assert.equal(hudIcon('pause', '▶ Resume'), '▶');
  assert.equal(hudIcon('best', '⌖ Best view'), '⌖');
  assert.equal(hudIcon('sound', '🔇 Sound off'), '🔇');
  assert.equal(hudIcon('sound', '🔊 Sound on'), '🔊');
  assert.equal(hudName('❚❚ Pause'), 'Pause');
  assert.equal(hudName('🔇 Sound off'), 'Sound off');
});

test('bar: icon buttons keep their words, the audit link is in the bar, Play hides while the 3D plays', () => {
  const html = web('pool-3d.html');
  for (const id of ['play', 'pause', 'best', 'plan-view']) assert.match(html, new RegExp(`class="[^"]*icon-btn[^"]*" id="${id}"`), id);
  assert.match(html, /id="sound" hidden class="icon-btn"/);
  assert.match(html, /\.hud \.icon-btn \{ font-size:0 !important;/);
  assert.match(html, /\.hud \.icon-btn::before \{ content:attr\(data-icon\);/);
  assert.match(html, /<a class="audit-open hud-audit" id="hud-audit" href="\.\/index\.html#\/scenario\/P1\/real-run\?audit=1" hidden>🔍 Audit this run in the cockpit →<\/a>/);
  assert.match(html, /body\[data-journey="animation"\] #play \{ display:none; \}/);
  const main = web('src', 'pool3d', 'main.js');
  assert.match(main, /hudAudit\.href = auditHref\(scenarioId, activeIndex\)/);
  assert.match(main, /new MutationObserver\(paintHud\)/);
  assert.match(main, /if \(journey\.screen !== 'planning' \|\| !e\.target\.closest\?\.\('#play'\)\) return;/);
  assert.doesNotMatch(html, /body\[data-journey="planning"\] #play/);
  assert.match(main, /if \(next === 'scene'\) \{ setPanelOpen\(false\); renderPanel\(\); \}/);
});

test('entry: the plan first, even from a Replay in 3D link; ?auto still plays at once', () => {
  assert.equal(resolveEntry('?scenario=P1&view=3d').screen, 'planning');
  assert.equal(resolveEntry('?scenario=P4&view=3d').screen, 'planning');
  assert.equal(resolveEntry('?auto').screen, 'animation');
  assert.match(readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8'), /\nif \(route\.scenarioId\) choose\(route\.scenarioId\);\n/);
});

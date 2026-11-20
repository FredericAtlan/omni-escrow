// 3D page, three state fixes (20/11): the Pause button follows the scene (one setter), a hover previews a row without
// replacing the selection, and a 3D that did not load is not presented as a browser without WebGL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderPlanView, LOAD_FAILED_NOTE, RETRY_3D } from '../apps/web/src/pool3d/plan-view.js';

const main = readFileSync(new URL('../apps/web/src/pool3d/main.js', import.meta.url), 'utf8');

test('Pause: one setter reads the scene, called after Pause, the P4 Play button, a screen change and the scene entry', () => {
  assert.match(main, /function syncPause\(\) \{[\s\S]*?Boolean\(scene3d\?\.isHeld\(\)\)[\s\S]*?setAttribute\('aria-pressed', String\(paused\)\)/);
  assert.equal(main.match(/'❚❚ Pause'/g).length, 1, 'the label is written in one place');
  assert.match(main, /pauseBtn\.onclick = \(\) => \{[\s\S]*?scene3d\.togglePause\(\);\s*syncPause\(\);/);
  assert.match(main, /getElementById\('play'\)\?\.addEventListener\('click', \(\) => queueMicrotask\(syncPause\)\)/);
  assert.match(main, /resumeId = null;\s*syncPause\(\);/);
  assert.match(main, /syncAddress\(\);\s*syncPause\(\);/);
});

test('right panel: a hover lights the row without becoming the selection; leaving it lights the selection again', () => {
  assert.match(main, /li\.addEventListener\('mouseenter', \(\) => light\(selectRow\(panelMode\(journey, activeIndex\), null, row\)\)\);/);
  assert.match(main, /li\.addEventListener\('mouseleave', \(\) => light\(selection\)\);/);
  assert.doesNotMatch(main, /mouseenter', \(\) => pick\(/);
});

test('3D load failure: its own note and a retry button, never the no-WebGL sentence', () => {
  const html = renderPlanView('P1', { webgl: false, loadFailed: true });
  assert.ok(html.includes(LOAD_FAILED_NOTE));
  assert.ok(html.includes(`<button type="button" data-retry-3d>${RETRY_3D}</button>`));
  assert.match(html, /id="plan-start" disabled aria-describedby="load-failed"/);
  assert.doesNotMatch(html, /which this browser does not offer/);
  assert.match(renderPlanView('P1', { webgl: false }), /which this browser does not offer/);
  assert.match(main, /if \(retry\) retry\.onclick = \(\) => location\.reload\(\);/);
});

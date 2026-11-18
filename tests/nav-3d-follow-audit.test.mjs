// 18/11 (3D navigation): during the replay the Plan panel names the step in progress on a sticky line and folds
// the plan on small screens; the audit opened from the 3D starts at the top, offers a jump to the step seen in 3D
// and a way back to the 3D (its own tab, the 3D paused and left where it was).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { renderPlanPanel } from '../apps/web/src/pool3d/plan-panel.js';
import { FROM_3D_TAB } from '../apps/web/src/pool3d/cockpit-links.js';
import { t } from '../apps/web/src/copy/en.js';

const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');

test('read-only panel: a sticky Now line for the step in progress and a foldable plan', () => {
  const html = renderPlanPanel('P1', { mode: { open: true, readOnly: true, activeIndex: 3 } });
  assert.match(html, /<p class="pp-now" role="status" data-pp-now><b>Now · Step 3<\/b>/);
  assert.match(html, /<details class="pp-plan-fold" data-plan-fold><summary>Plan of the garden/);
  assert.equal((html.match(/role="status"/g) || []).length, 1, 'one live region only');
  const edit = renderPlanPanel('P1', { mode: { open: true, readOnly: false } });
  assert.ok(!edit.includes('data-pp-now') && !edit.includes('pp-plan-fold'), 'planning keeps the plain plan');
  assert.match(src('pool-3d.html'), /#planpanel \.pp-now \{ position:sticky;/);
});

test('the 3D panel follows the step and opens the audit in its own tab, paused', () => {
  const main = src('src', 'pool3d', 'main.js');
  assert.match(main, /function followStep\(\)/);
  assert.match(main, /if \(mode\.readOnly\) \{ followStep\(\); return; \}/);
  assert.match(main, /window\.open\(a\.href, FROM_3D_TAB\)/);
  assert.match(main, /pauseBtn\.click\(\)/);
  assert.equal(FROM_3D_TAB, 'omni-audit-from-3d');
});

test('the audit opened from the 3D starts at the top, jumps to the step and goes back to the 3D', () => {
  const audit = src('src', 'components', 'RunAudit.jsx');
  assert.match(audit, /el\.scrollTop = 0;/);
  assert.match(audit, /window\.name === FROM_3D_TAB/);
  assert.match(audit, /window\.close\(\)/);
  assert.match(audit, /pool-3d\.html\?scenario=\$\{scenarioId\}&view=3d/);
  assert.equal(t('audit.back3d'), '← Back to the 3D');
  assert.equal(t('audit.jump3d', { n: 4 }), '↓ Step 4, seen in 3D');
});

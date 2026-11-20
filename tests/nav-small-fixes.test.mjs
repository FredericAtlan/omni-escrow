// Small leftovers after lots 4a and 4b (18/11): the P1 cockpit intro names Who approves, the 3D narration before Play
// belongs to the chosen project, each step of the cockpit opens the audit on that step ('proof ↗'), and the audit's
// jump button only says 'seen in 3D' when it was opened from the 3D.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';
import { SCENARIOS_3D } from '../apps/web/src/pool3d/scenarios-3d.js';
import { cockpitRunHash } from '../apps/web/src/pool3d/cockpit-links.js';
import { parseRoute } from '../apps/web/src/logic/routes.js';

const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');

test('P1 cockpit intro: the trades are paid by Reactive once Who approves, not when the homeowner approves', () => {
  assert.match(t('plan.P1.story'), /paid by Reactive once Who approves their step \(the site inspector\)/);
  assert.doesNotMatch(t('plan.P1.story'), /when you approve/);
});

test('3D: the narration before Play is the chosen project’s (P4 no longer shows the pool’s text)', () => {
  const html = src('pool-3d.html');
  assert.ok(html.includes(SCENARIOS_3D.P1.idleText), 'P1: the text the page starts with');
  assert.match(SCENARIOS_3D.P4.idleText, /seven trades: five paid per task, two paid continuously/);
  assert.doesNotMatch(SCENARIOS_3D.P4.idleText, /escrows: five locked at once/);
  assert.match(src('src', 'pool3d', 'main.js'), /if \(SCENARIOS_3D\[id\]\?\.idleText\) narr\.textContent = SCENARIOS_3D\[id\]\.idleText;/);
});

// 20/11: 'proof ↗' renamed 'Full audit ↗' (the transactions of the step are now pills of the card, decision of 20/11).
test("cockpit: 'Full audit ↗' on each step of a real run opens the audit of the same run on that step", () => {
  assert.equal(t('plan.card.audit'), 'Full audit ↗');
  for (const [id, n] of [['P1', 2], ['P4', 8]]) {
    const route = parseRoute(cockpitRunHash(id, { step: n, audit: true }));
    assert.equal(route.id, id);
    assert.equal(route.mode, 'live');
    assert.equal(route.audit, true);
    assert.equal(route.step, n);
  }
  assert.match(src('src', 'components', 'PlanScreen.jsx'), /auditHref=\{live && plan\.id === 'P1' \? cockpitRunHash\('P1', \{ step: i \+ 1, audit: true \}\) : null\}/);
  assert.match(src('src', 'components', 'StreamPlanScreen.jsx'), /auditHref=\{cockpitRunHash\('P4', \{ step: r\.step, audit: true \}\)\}/);
  const card = src('src', 'components', 'PlanStepCard.jsx');
  assert.match(card, /\{auditHref && <AuditLink href=\{auditHref\} n=\{index \+ 1\} \/>\}/);
  assert.match(card, /<a className="plan-card-audit" href=\{href\} aria-label=\{t\('plan\.card\.audit\.aria', \{ n \}\)\}>/);
});

test("audit: the jump button says 'seen in 3D' only when the audit was opened from the 3D", () => {
  assert.equal(t('audit.jumpStep', { n: 2 }), '↓ Step 2');
  assert.match(src('src', 'components', 'RunAudit.jsx'), /\{fromThreeD \? t\('audit\.jump3d', \{ n: focusStep \}\) : t\('audit\.jumpStep', \{ n: focusStep \}\)\}/);
});

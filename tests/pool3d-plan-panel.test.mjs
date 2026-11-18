// B11 (18/11) — right "Plan" panel: the complete list, the highlight shared by the 3D and the panel's plan, the
// description of a selection, the three calls to action, read-only during the animation.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import { COCKPIT_HASH, ctaButtons, describeSelection, panelMode, planRows, renderPlanPanel, selectRow, WALLET_HASH } from '../apps/web/src/pool3d/plan-panel.js';
import { planNewRoute, planRoute, routeHash, streamPlanRoute } from '../apps/web/src/logic/routes.js';
import { highlight, PLAN_GROUPS } from '../apps/web/src/pool3d/plan-groups.js';
import { initialJourney, step } from '../apps/web/src/pool3d/journey.js';
import { LIT_CLASS } from '../apps/web/src/pool3d/blueprint.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';

const P1_TITLES = ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover'];
const litIn = (svg) => new Set([...svg.matchAll(new RegExp(`data-group="([^"]+)"[^>]*class="${LIT_CLASS}"`, 'g'))].map((m) => m[1]));

test('rows:planRows(P1) lists the 5 steps (number, imposed title, trade, pay, amount, state), the vault and the proofs', () => {
  const rows = planRows('P1');
  const steps = rows.filter((r) => r.kind === 'step');
  assert.deepEqual(steps.map((r) => r.index), [1, 2, 3, 4, 5]);
  assert.deepEqual(steps.map((r) => r.title), P1_TITLES);
  for (const r of steps) {
    assert.ok(r.artisan, r.title);
    assert.ok(['By the day', 'By the task'].includes(r.pay));
    assert.ok(r.amount || r.cap);
    assert.ok(r.state);
    assert.ok(r.groups.length > 0);
  }
  assert.match(steps[1].artisan, /Excavation crew/);
  assert.equal(rows.filter((r) => r.kind === 'vault').length, 1);
  const proofs = rows.filter((r) => r.kind === 'proof');
  assert.equal(proofs.length, 5, 'the proofs of each step');
  assert.equal(proofs.reduce((a, r) => a + r.links.length, 0), 17, 'the 17 links of the real run');
});

test('rows:planRows(P4) starts with 0 Deposit (Homeowner → vault, 1.00 test USDC), then the steps and the materials', () => {
  const rows = planRows('P4');
  assert.deepEqual({ kind: rows[0].kind, index: rows[0].index, title: rows[0].title, artisan: rows[0].artisan, amount: rows[0].amount },
    { kind: 'deposit', index: 0, title: 'Deposit', artisan: 'Homeowner → vault', amount: '1.00 test USDC' });
  const steps = rows.filter((r) => r.kind === 'step');
  assert.deepEqual(steps.map((r) => r.index), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(steps.map((r) => r.title), P4.steps.map((s) => s.title));
  for (const r of steps) assert.ok(r.pay === 'By the day' ? r.cap : r.amount, r.title);
  const mats = rows.filter((r) => r.kind === 'material');
  assert.equal(mats.length, 8);
  for (const m of mats) {
    assert.ok(['delivered', 'to order'].includes(m.state));
    assert.ok(Number.isInteger(m.step));
    assert.match(m.amount, /^\d+\.\d+/);
  }
  assert.ok(rows.findIndex((r) => r.kind === 'material') > rows.findIndex((r) => r.kind === 'step'));
  assert.equal(rows.filter((r) => r.kind === 'vault').length, 1);
  assert.equal(rows.filter((r) => r.kind === 'proof').length, 8);
});

test('highlight:a step, a trade or a material lights exactly its groups, the others grey; the same set on the 3D and the panel', () => {
  const all = [...PLAN_GROUPS];
  assert.deepEqual({ ...highlight(null, all) }, { lit: [], gray: all });
  const cases = [
    [{ kind: 'step', index: 2, scenario: 'P1' }, ['excavation']],
    [{ kind: 'step', index: 4, scenario: 'P1' }, ['plumbing', 'electrical', 'plant-room', 'heating']],
    [{ kind: 'trade', name: 'Excavation crew', scenario: 'P1' }, ['excavation']],
    [{ kind: 'material', index: 5, scenario: 'P4' }, ['liner']],
    [{ kind: 'trade', name: 'Mason', scenario: 'P4' }, ['excavation', 'shell']],
  ];
  for (const [sel, want] of cases) {
    const h = highlight(sel, all);
    assert.deepEqual([...h.lit].sort(), [...want].sort(), JSON.stringify(sel));
    assert.deepEqual([...h.lit, ...h.gray].sort(), [...all].sort(), 'partition');
    assert.equal(h.lit.filter((g) => h.gray.includes(g)).length, 0);
  }
  // The panel's plan lights the same set as the 3D (blueprint.setLit receives h.lit).
  for (const sc of ['P1', 'P4']) {
    for (const r of planRows(sc).filter((x) => x.kind === 'step' || x.kind === 'material')) {
      const sel = { kind: r.kind, index: r.index, groups: r.groups };
      const html = renderPlanPanel(sc, { selection: sel });
      assert.deepEqual([...litIn(html)].sort(), [...highlight(sel, all).lit].sort(), `${sc} ${r.title}`);
    }
  }
});

test('highlight:describeSelection says what, who and how it is paid, in English; the three calls to action', () => {
  for (const sc of ['P1', 'P4']) {
    for (const r of planRows(sc)) {
      const d = describeSelection(r);
      for (const k of ['what', 'who', 'howPaid']) {
        assert.ok(d[k].length > 0, `${sc} ${r.title} ${k}`);
        assert.doesNotMatch(d[k], /[àâçéèêëîïôûùüœ]/i, 'English only');
      }
    }
  }
  assert.match(describeSelection(planRows('P4')[0]).howPaid, /Nobody is paid/);
  for (const real of [true, false]) {
    const b = ctaButtons('P4', real);
    assert.deepEqual(b.map((x) => x.id), ['replay', 'cockpit', 'wallet']);
    assert.equal(b[0].label, real ? 'Replay the real run in 3D' : 'Start the 3D simulation');
    assert.equal(b[1].label, 'Open in the cockpit');
    assert.equal(b[2].label, 'Try it with your wallet');
    assert.match(b[1].href, /index\.html#\/scenario\/P4/);
    assert.match(b[2].href, /index\.html#\//);
  }
  assert.match(ctaButtons('P1', true)[1].href, /#\/scenario\/P1\/simulate/);
  // The addresses are the cockpit's own (logic/routes.js), not imported to keep the cockpit copy out of the 3D bundle.
  assert.equal(COCKPIT_HASH.P1, routeHash(planRoute('P1', 'simulate')));
  assert.equal(COCKPIT_HASH.P4, routeHash(streamPlanRoute('P4')));
  assert.equal(WALLET_HASH, routeHash(planNewRoute('P1')));
  assert.equal(ctaButtons('P1', true)[1].href, `./index.html${COCKPIT_HASH.P1}`);
  const html = renderPlanPanel('P1');
  for (const l of ['Replay the real run in 3D', 'Open in the cockpit', 'Try it with your wallet']) assert.ok(html.includes(l), l);
});

test('read-only:during the animation the list is read-only and follows the step; a selection changes nothing', () => {
  let s = step(initialJourney({ webgl: true }), { type: 'choose', scenario: 'P4' });
  assert.deepEqual({ ...panelMode(s, 3) }, { open: true, readOnly: false, activeIndex: null });
  s = step(s, { type: 'start' });
  for (const i of [0, 1, 4, 8]) assert.deepEqual({ ...panelMode(s, i) }, { open: true, readOnly: true, activeIndex: i });
  const mode = panelMode(s, 2);
  const current = null;
  const next = selectRow(mode, current, planRows('P4')[5]);
  assert.equal(next, current, 'selection refused while read-only');
  assert.deepEqual(highlight(next, [...PLAN_GROUPS]).lit, []);
  assert.deepEqual(step(s, { type: 'select', row: 5 }), s, 'the journey does not move');
  const html = renderPlanPanel('P4', { mode });
  assert.match(html, /aria-current="step"/);
  assert.doesNotMatch(html, /data-cta=/, 'no call to action while it plays');
  assert.match(html, /aria-disabled="true"/);
  const lit = litIn(html);
  assert.deepEqual([...lit].sort(), [...P4.steps[1].groups].sort(), 'the plan lights the step in progress');
});

test("right panel: 'Audit this run' for each recorded run, in planning and while the 3D plays, wired to the audit window", () => {
  for (const id of ['P1', 'P4']) {
    for (const mode of [{ open: true, readOnly: false, activeIndex: null }, { open: true, readOnly: true, activeIndex: 2 }]) {
      const html = renderPlanPanel(id, { mode });
      assert.match(html, new RegExp(`<button type="button" class="audit-open" data-audit="${id}">🔍 Audit this run</button>`), `${id} readOnly=${mode.readOnly}`);
    }
  }
  const main = readFileSync(new URL('../apps/web/src/pool3d/main.js', import.meta.url), 'utf8');
  assert.match(main, /planPanelBody\.querySelectorAll\('button\[data-audit\]'\)\) b\.onclick = \(\) => openAudit\(b\.dataset\.audit, b\);\n  if \(mode\.readOnly\) return;/);
});

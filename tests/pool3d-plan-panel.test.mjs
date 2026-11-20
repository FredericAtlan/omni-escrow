// B11 (18/11) — right "Plan" panel: the complete list, the highlight shared by the 3D and the panel's plan, the
// description of a selection, the three calls to action, read-only during the animation.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import { COCKPIT_HASH, COCKPIT_SIMULATE_HASH, cockpitHash, ctaButtons, describeSelection, panelMode, planRows, renderPlanPanel, selectRow, WALLET_HASH } from '../apps/web/src/pool3d/plan-panel.js';
import { parseRoute, planNewRoute, planRoute, routeHash, streamPlanRoute } from '../apps/web/src/logic/routes.js';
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
    assert.ok(['Continuous', 'Per task'].includes(r.pay));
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
  for (const r of steps) assert.ok(r.pay === 'Continuous' ? r.cap : r.amount, r.title);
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

test('highlight:describeSelection says what, who and how it is paid, in English; the calls to action (wallet on P1 only)', () => {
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
  // Lot 1 (18/11): the cockpit button opens the Real run of a recorded scenario (never a simulation), its Simulate
  // only without a recorded run; 'Try it with your wallet' is offered for the pool project (P1) only.
  for (const real of [true, false]) {
    const b = ctaButtons('P4', real);
    assert.deepEqual(b.map((x) => x.id), ['replay', 'cockpit']);
    assert.equal(b[0].label, real ? 'Replay the real run in 3D' : 'Start the 3D simulation');
    // Lot 2 (18/11): the trio Story · Proof · Try, as on the cockpit's project screens.
    assert.equal(b[1].label, real ? '🔍 Open the real run in the cockpit' : 'Open in the cockpit');
    assert.match(b[1].href, real ? /index\.html#\/scenario\/P4\/real-run$/ : /index\.html#\/scenario\/P4\/simulate$/);
    const p1 = ctaButtons('P1', real);
    assert.deepEqual(p1.map((x) => x.id), ['replay', 'cockpit', 'wallet']);
    assert.equal(p1[2].label, '👛 Try it yourself');
    assert.match(p1[2].href, /index\.html#\//);
  }
  assert.match(ctaButtons('P1', true)[1].href, /#\/scenario\/P1\/real-run$/);
  // The addresses are the cockpit's own (logic/routes.js), not imported to keep the cockpit copy out of the 3D bundle.
  assert.equal(COCKPIT_HASH.P1, routeHash(planRoute('P1', 'live')));
  assert.equal(COCKPIT_HASH.P4, routeHash(streamPlanRoute('P4', 'live')));
  assert.equal(COCKPIT_SIMULATE_HASH.P1, routeHash(planRoute('P1', 'simulate')));
  assert.equal(COCKPIT_SIMULATE_HASH.P4, routeHash(streamPlanRoute('P4')));
  for (const [id, step] of [['P1', 3], ['P4', 0], ['P4', 8]]) {
    const route = id === 'P1' ? planRoute(id, 'live', step) : streamPlanRoute(id, 'live', step);
    assert.equal(cockpitHash(id, { real: true, step }), routeHash(route), `${id} step ${step}`);
  }
  assert.equal(cockpitHash('P1', { real: false, step: 3 }), COCKPIT_SIMULATE_HASH.P1, 'no step on a simulation');
  assert.equal(WALLET_HASH, routeHash(planNewRoute('P1')));
  assert.equal(ctaButtons('P1', true)[1].href, `./index.html${COCKPIT_HASH.P1}`);
  const html = renderPlanPanel('P1');
  for (const l of ['Replay the real run in 3D', '🔍 Open the real run in the cockpit', '👛 Try it yourself']) assert.ok(html.includes(l), l);
  assert.ok(!renderPlanPanel('P4').includes('Try it yourself'), 'no wallet button in the 3D of P4');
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
  // Accessibility pass (20/11): read-only rows carry no button at all (they were list items marked aria-disabled).
  assert.doesNotMatch(html, /<button[^>]*class="pp-pick"/, 'nothing to press while it plays');
  assert.match(html, /<span class="pp-pick">/);
  const lit = litIn(html);
  assert.deepEqual([...lit].sort(), [...P4.steps[1].groups].sort(), 'the plan lights the step in progress');
});

// Lot 2 (18/11, decision 11): the 3D audit button opens the cockpit's audit window of the same run, on the step in
// progress while the 3D plays (the cockpit's window shows the same model, logic/run-audit.js).
// 20/11: label renamed (decision of 20/11): 'Check this step in the cockpit →' on the step in progress, 'Check the real
// run in the cockpit →' in planning, where no step is in progress; same destination as before.
test("right panel: 'Check … in the cockpit →' for each recorded run, in planning and while the 3D plays, opens the cockpit's audit", () => {
  for (const id of ['P1', 'P4']) {
    for (const mode of [{ open: true, readOnly: false, activeIndex: null }, { open: true, readOnly: true, activeIndex: 2 }]) {
      const html = renderPlanPanel(id, { mode });
      const label = mode.activeIndex === null ? 'Check the real run in the cockpit →' : 'Check this step in the cockpit →';
      const m = new RegExp(`<a class="audit-open pp-cta-link" href="\\./index\\.html(#[^"]+)">${label}</a>`).exec(html);
      assert.ok(m, `${id} readOnly=${mode.readOnly}`);
      const route = parseRoute(m[1].replace(/&amp;/g, '&'));
      assert.equal(route.id, id);
      assert.equal(route.mode, 'live');
      assert.equal(route.audit, true);
      assert.equal(route.step, mode.activeIndex ?? undefined, 'the step in progress');
    }
  }
});

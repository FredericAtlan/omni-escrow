// The three screens of the 3D page: entry -> plan -> scene -> plan, Change scenario back to the entry, the plan view
// shown right after the choice (SVG plan with its labels and the complete list), the medallion declaring every group,
// one step lighting only its groups, and the trickle of gold coins active only while a stream flows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { medallionTitle, nextScreen, planViewReachable, startEnabled } from '../apps/web/src/pool3d/opening.js';
import { declaredGroups, litGroups, PLAN_LABELS, renderPlanSvg } from '../apps/web/src/pool3d/blueprint.js';
import { groupsForStep, P1_STEPS, PLAN_GROUPS } from '../apps/web/src/pool3d/plan-groups.js';
import { materialRows, NO_PROOF, planRows, primaryLabel, renderPlanView, runDate } from '../apps/web/src/pool3d/plan-view.js';
import { artisanCounter, trickleActive } from '../apps/web/src/pool3d/streams-3d.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';
import { runP4 } from '../apps/web/src/logic/stream-sim.js';

const GROUPS = ['excavation', 'shell', 'plumbing', 'electrical', 'liner', 'plant-room', 'heating', 'garden'];
const LABELS = ['HOUSE', 'terrace', 'excavation', 'POOL 8 × 4 m', 'plant room', 'heat pump', 'power line', 'beach', 'planting beds'];
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

test('screens: entry --choose--> plan --start--> scene --planView--> plan; changeScenario back to entry', () => {
  let s = 'entry';
  s = nextScreen(s, 'choose'); assert.equal(s, 'plan');
  s = nextScreen(s, 'start'); assert.equal(s, 'scene');
  s = nextScreen(s, 'planView'); assert.equal(s, 'plan');
  s = nextScreen(s, 'start'); assert.equal(s, 'scene');
  assert.equal(nextScreen('plan', 'changeScenario'), 'entry');
  assert.equal(nextScreen('scene', 'changeScenario'), 'entry');
  assert.equal(nextScreen('entry', 'start'), 'entry', 'no 3D before a choice');
  assert.equal(nextScreen('entry', 'planView'), 'entry');
  assert.throws(() => nextScreen('flat', 'choose'));
});

test('without WebGL the start is refused and the plan view stays reachable; reduced motion keeps it too', () => {
  assert.equal(startEnabled({ webgl: false }), false);
  assert.equal(startEnabled({ webgl: true }), true);
  assert.equal(nextScreen('plan', 'start', { webgl: false }), 'plan');
  assert.equal(planViewReachable({ webgl: false }), true);
  assert.equal(planViewReachable({ webgl: true, reduced: true }), true);
  assert.match(renderPlanView('P4', { webgl: false }), /id="plan-start" disabled/);
  assert.doesNotMatch(renderPlanView('P4', { webgl: true }), /id="plan-start" disabled/);
});

test('the plan view after the choice: SVG plan with its labels and the complete list, for P1 and P4', () => {
  for (const [id, steps] of [['P1', 5], ['P4', 8]]) {
    const html = renderPlanView(id);
    assert.match(html, /<svg [^>]*class="plan-svg plan-full"/, `${id}: SVG plan`);
    for (const l of LABELS) assert.ok(html.includes(`>${l.replace('&', '&amp;')}</text>`), `${id}: label ${l}`);
    const rows = planRows(id);
    assert.equal(new Set(rows.map((r) => r.n)).size, steps, `${id}: ${steps} steps`);
    for (const r of rows) {
      assert.ok(['Continuous', 'Per task'].includes(r.badge), `${id} ${r.title}: badge`);
      assert.match(r.amountLabel, /\d\.\d{2}.* test USDC$/, `${id} ${r.title}: amount or cap`);
      assert.ok(html.includes(r.title.replace(/&/g, '&amp;')), `${id}: row ${r.title}`);
    }
    assert.match(html, /data-action="changeScenario">Change scenario</);
    assert.ok(html.includes(`data-action="start" id="plan-start">${primaryLabel(id)}<`));
  }
  assert.equal(primaryLabel('P4'), 'Replay the real run in 3D', 'liveScenarios.P4R recorded (run 9, 17/11)');
  assert.equal(primaryLabel('P1'), 'Replay the real run in 3D');
  assert.deepEqual([...PLAN_LABELS], LABELS);
});

test('P4 plan view: 8 materials to order at the opening, delivered later, the vault, the proofs of the recorded run', () => {
  const open = materialRows('P4', 0);
  assert.equal(open.length, 8);
  assert.ok(open.every((m) => m.status === 'to order'));
  assert.ok(materialRows('P4', 1e6).every((m) => m.status === 'delivered'));
  const html = renderPlanView('P4');
  assert.equal([...html.matchAll(/<tr class="material-row"/g)].length, 8);
  assert.match(html, /Vault 1\.00 of 1\.00 left/);
  // Each step of the recorded run: lock, approval and Reactive release (by the task) or the stream transactions (by the
  // day), each a link to a distinct transaction on the explorer; each material its purchase.
  const hrefs = [];
  for (const r of planRows('P4')) {
    assert.ok(Array.isArray(r.proofs) && r.proofs.length >= 2, `${r.title}: proofs`);
    for (const p of r.proofs) {
      assert.match(p.href, /^https:\/\/sepolia\.etherscan\.io\/tx\/0x[0-9a-f]{64}$/i, `${r.title}: ${p.label}`);
      assert.match(p.label, / 0x[0-9a-fA-F]{8}…$/);
      hrefs.push(p.href);
    }
  }
  assert.ok(planRows('P4').filter((r) => r.badge === 'Per task').every((r) => r.proofs.some((p) => p.kind === 'release')));
  assert.ok(planRows('P4').find((r) => r.n === 8).proofs.some((p) => p.kind === 'pauseForAbsence'), 'the Reactive pause');
  assert.ok(open.every((m) => m.proof && /etherscan/.test(m.proof.href)), 'every material: its purchase');
  assert.equal(new Set(open.map((m) => m.proof.href)).size, 8, 'eight distinct purchases');
  assert.match(html, /Our real testnet run of 20 Nov 2026/);
  assert.doesNotMatch(html, /Simulated/);
  assert.equal(runDate('2026-11-17'), '17 Nov 2026');
  assert.equal(runDate('2026-13-01'), null);
  assert.equal(NO_PROOF, 'Simulated · no proof yet', 'kept for a deployment without P4R');
  const mid = renderPlanView('P4', { t: 30 });
  assert.match(mid, /delivered/);
  assert.match(mid, /Vault 0\.\d{2} of 1\.00 left/);
});

test('every plan declares the eight groups, full and medallion', () => {
  assert.deepEqual([...PLAN_GROUPS], GROUPS);
  for (const variant of ['full', 'medallion']) {
    const svg = renderPlanSvg({ variant });
    assert.deepEqual(declaredGroups(svg), GROUPS, variant);
    assert.deepEqual(litGroups(svg), [], `${variant}: all grey at rest`);
  }
});

test('each step of P1 and P4 lights at least one group, and only its groups', () => {
  const cases = [...P1_STEPS.map((_, i) => ['P1', i]), ...P4.steps.map((_, i) => ['P4', i])];
  assert.equal(cases.length, 13);
  for (const [id, i] of cases) {
    const groups = groupsForStep(id, i);
    assert.ok(groups.length > 0, `${id} step ${i + 1}`);
    for (const variant of ['full', 'medallion']) {
      const svg = renderPlanSvg({ variant, lit: groups });
      assert.deepEqual(litGroups(svg), GROUPS.filter((g) => groups.includes(g)), `${id} step ${i + 1} ${variant}`);
      for (const g of GROUPS.filter((x) => !groups.includes(x))) assert.doesNotMatch(svg, new RegExp(`data-group="${g}"[^>]*data-lit="true"`));
    }
  }
});

test('the medallion: title Plan · <step>, same plan, folded on phones, in the scene only', () => {
  assert.equal(medallionTitle('Floor slab & walls'), 'Plan · Floor slab & walls');
  const html = read('apps', 'web', 'pool-3d.html');
  assert.match(html, /<div id="medallion" data-plan-medallion hidden>[\s\S]*class="medal-title"[\s\S]*id="medal-toggle"[\s\S]*class="medal-view"/);
  assert.match(html, /body:not\(\[data-screen="scene"\]\)[^{]*#medallion/);
  const opening = read('apps', 'web', 'src', 'pool3d', 'opening.js');
  assert.match(opening, /setMedal\(!phone\)/);
  assert.match(opening, /renderPlanSvg\(\{ variant: 'medallion'/);
});

test('trickle of gold: active only while a stream by the day flows; stops at the pause and the stop; never for a task', () => {
  const inc = P4.incident;
  const at = (t, n) => runP4(P4, t).steps.find((s) => s.n === n);
  assert.equal(trickleActive(at(4, 1)), true, 'excavation stream flowing');
  assert.equal(trickleActive(at(0, 1)), false, 'not started');
  assert.equal(trickleActive(at(inc.pausedAt - 0.1, 8)), true);
  assert.equal(trickleActive(at(inc.pausedAt, 8)), false, 'stops dead at the pause');
  assert.equal(trickleActive(at(inc.stoppedAt, 8)), false, 'and at the stop');
  for (const t of [0, 15, 20, 45]) for (const n of [2, 3, 4, 5, 6, 7]) assert.equal(trickleActive(at(t, n)), false, `task ${n} at ${t}`);
  assert.equal(trickleActive(null), false);
  assert.match(artisanCounter(at(4, 1)), /^0\.\d{4} \/ 0\.10 test USDC$/);
  assert.equal(artisanCounter(at(4, 1)), '0.0250 / 0.10 test USDC');
});

test('splitter between the plan and the table: bounded share, pointer, keys, columns, rendered as a separator', async () => {
  const { clampSplit, PLAN_SPLIT, renderPlanView, SPLIT_LABEL, splitColumns, splitForKey, splitFromPointer } = await import('../apps/web/src/pool3d/plan-view.js');
  assert.deepEqual({ ...PLAN_SPLIT }, { initial: 53, min: 25, max: 75, step: 5, storageKey: 'oe.pool3d.planSplit' });
  assert.equal(clampSplit(10), 25);
  assert.equal(clampSplit(90), 75);
  assert.equal(clampSplit('40'), 40);
  assert.equal(clampSplit(null), 25, 'null is 0, kept at the lower bound');
  assert.equal(clampSplit('nope'), 53);
  assert.equal(splitFromPointer(600, 100, 1000), 50);
  assert.equal(splitFromPointer(0, 100, 1000), 25);
  assert.equal(splitFromPointer(500, 0, 0), 53);
  assert.equal(splitForKey(50, 'ArrowLeft'), 45);
  assert.equal(splitForKey(50, 'ArrowRight'), 55);
  assert.equal(splitForKey(74, 'ArrowRight'), 75);
  assert.equal(splitForKey(50, 'Home'), 25);
  assert.equal(splitForKey(50, 'End'), 75);
  assert.equal(splitForKey(30, 'Enter'), 53);
  assert.equal(splitForKey(50, 'a'), null);
  assert.equal(splitColumns(40), 'minmax(0, 40fr) 12px minmax(0, 60fr)');
  for (const id of ['P1', 'P4']) {
    const html = renderPlanView(id, { webgl: true });
    const a = html.indexOf('class="plan-left"');
    const b = html.indexOf('data-plan-split');
    const c = html.indexOf('class="plan-right"');
    assert.ok(a >= 0 && a < b && b < c, `${id}: plan, splitter, table`);
    assert.match(html, new RegExp(`role="separator" tabindex="0" aria-orientation="vertical" aria-label="${SPLIT_LABEL}"`));
  }
  const page = readFileSync(join(ROOT, 'apps', 'web', 'pool-3d.html'), 'utf8');
  assert.match(page, /#planview \.plan-split \{[^}]*cursor:col-resize/);
  assert.match(page, /@media \(max-width:760px\) \{ #planview \{[^}]*\} #planview \.plan-split \{ display:none; \}/, 'stacked on phones: no splitter');
  const main = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8');
  assert.match(main, /try \{ localStorage\.setItem/, 'storage wrapped in try/catch');
  assert.match(main, /wireSplit\(\);\n\}/, 'wired on every render of the plan view');
});

test('reduced motion (audit v3, M21): the 3D button is disabled and the reason is shown, never an active button that does nothing', async () => {
  const { REDUCED_MOTION_NOTE } = await import('../apps/web/src/pool3d/plan-view.js');
  for (const id of ['P1', 'P4']) {
    const html = renderPlanView(id, { webgl: true, reducedMotion: true });
    assert.match(html, /id="plan-start" disabled aria-describedby="reduced-motion"/, id);
    assert.ok(html.includes(`<p class="note" id="reduced-motion">${REDUCED_MOTION_NOTE}</p>`), id);
    assert.doesNotMatch(renderPlanView(id, { webgl: true }), /id="reduced-motion"/, id);
    // Without WebGL, the WebGL reason wins (one reason at a time).
    assert.match(renderPlanView(id, { webgl: false, reducedMotion: true }), /id="plan-start" disabled aria-describedby="no-webgl"/, id);
  }
  const main = readFileSync(new URL('../apps/web/src/pool3d/main.js', import.meta.url), 'utf8');
  // 20/11: main.js also passes loadFailed (the 3D did not load although WebGL is there).
  assert.ok(main.includes("resume: Boolean(resume), reducedMotion, loadFailed });"), 'main.js passes reduced motion to the plan view');
});

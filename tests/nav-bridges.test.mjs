// Lot 1 (18/11): the bridges between the 3D page and the cockpit. The 3D page opens the cockpit on the Real run of the
// same scenario and on the step it was showing; the P4 address says what its screen shows; the cockpit's 3D links open
// the same scenario; the 3D page keeps its scenario in its own address. No secret, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { HOME, parseRoute, planRoute, routeHash, streamPlanRoute, truthfulStreamRoute } from '../apps/web/src/logic/routes.js';
import { p4CursorForStep, planCursorForStep } from '../apps/web/src/logic/step-cursor.js';
import { planById } from '../apps/web/src/logic/scenarios.js';
import { p4Mode } from '../apps/web/src/logic/p4-real-run.js';
import { p4ReplayEvents } from '../apps/web/src/logic/p4-replay.js';
import { initialRoute } from '../apps/web/src/pool3d/entry-route.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const DEPLOYMENT = JSON.parse(read('deployments', 'testnet.json'));
const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));

test('routes: a step is read on the Real run of P1 and P4 only, and written back the same way', () => {
  for (const hash of ['#/scenario/P1/real-run?step=1', '#/scenario/P1/real-run?step=5', '#/scenario/P4/real-run?step=0', '#/scenario/P4/real-run?step=8']) {
    assert.equal(routeHash(parseRoute(hash)), hash, hash);
  }
  for (const hash of ['#/scenario/P1?step=3', '#/scenario/P1/simulate?step=3', '#/scenario/P4/simulate?step=3', '#/scenario/S1/real-run?step=1',
    '#/scenario/P1/real-run?step=x', '#/scenario/P1/real-run?step=123']) {
    assert.equal(parseRoute(hash), HOME, hash);
  }
  assert.equal(planRoute('P1', 'simulate', 3).step, undefined, 'no step on a simulation');
  assert.equal(streamPlanRoute('P4', 'live', 21).step, undefined, 'step out of range');
});

test('routes: the P4 address says what its screen shows (Real run once P4R is recorded, Simulate otherwise)', () => {
  const sim = parseRoute('#/scenario/P4/simulate');
  const real = parseRoute('#/scenario/P4/real-run?step=2');
  assert.equal(routeHash(truthfulStreamRoute(sim, 'real')), '#/scenario/P4/real-run');
  assert.equal(truthfulStreamRoute(real, 'real'), real, 'already true: the same object');
  assert.equal(routeHash(truthfulStreamRoute(real, 'simulate')), '#/scenario/P4/simulate', 'no recorded run: Simulate, no step');
  assert.equal(truthfulStreamRoute(HOME, 'real'), HOME);
  // The recorded run of this repository: P4R is declared and recorded, so the P4 screen shows the real run.
  assert.equal(p4Mode(DEPLOYMENT, CONFIG), 'real');
  const app = read('apps', 'web', 'src', 'App.jsx');
  assert.match(app, /truthfulStreamRoute\(parsed, P4_SHOWN\)/);
  assert.match(app, /replaceState\(null, '', routeHash\(route\)\)/);
  assert.match(app, /initialStep=\{route\.step \?\? null\}/);
});

test('step cursor: P1 opens on the last recorded event of the step, P4 after the last event of the step', () => {
  const plan = planById('P1');
  const events = [
    { stepKey: 'deposit' }, { stepKey: 'excavation' }, { stepKey: 'deposit' }, { stepKey: 'shell-liner' }, { stepKey: 'excavation' },
  ];
  assert.equal(planCursorForStep(plan, events, 1), 2);
  assert.equal(planCursorForStep(plan, events, 2), 4);
  assert.equal(planCursorForStep(plan, events, 3), 3);
  assert.equal(planCursorForStep(plan, events, 5), null, 'no event yet: the caller keeps the end');
  for (const bad of [0, -1, 9, null, undefined, 'x', 1.5]) assert.equal(planCursorForStep(plan, events, bad), null, String(bad));

  const p4 = p4ReplayEvents(DEPLOYMENT.liveScenarios.P4R);
  assert.ok(p4.length > 8);
  assert.equal(p4CursorForStep(p4, 0), 0, 'step 0: the deposit, before any transaction');
  for (let n = 1; n <= 8; n += 1) {
    const i = p4CursorForStep(p4, n);
    assert.ok(Number.isInteger(i) && i >= 1 && i <= p4.length, `step ${n}`);
    assert.equal(p4[i - 1].step, n, `step ${n}: the cursor sits right after its last transaction`);
    assert.ok(p4.slice(i).every((e) => e.step !== n), `step ${n}: no later transaction of that step`);
  }
  assert.equal(p4CursorForStep(p4, 9), null);
  assert.equal(p4CursorForStep(p4, -1), null);
});

test('cockpit → 3D: the 3D links of both plan screens open the same scenario in 3D', () => {
  assert.match(read('apps', 'web', 'src', 'components', 'PlanScreen.jsx'), /href="\.\/pool-3d\.html\?scenario=P1&amp;view=3d"/);
  const stream = read('apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx');
  const links = [...stream.matchAll(/href="(\.\/pool-3d\.html[^"]*)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 1, 'the simulation keeps its own 3D link');
  for (const l of links) assert.equal(l, './pool-3d.html?scenario=P4&amp;view=3d');
  // Lot 2: the recorded runs reach the 3D through the trio's 'Story · 3D' door, built from the scenario id.
  assert.match(read('apps', 'web', 'src', 'components', 'ProjectTrio.jsx'), /href=\{`\.\/pool-3d\.html\?scenario=\$\{scenarioId\}&view=3d`\}/);
  assert.match(stream, /<ProjectTrio scenarioId="P4"/);
  // The addresses the links open are the ones the 3D page reads.
  assert.deepEqual({ ...initialRoute('?scenario=P1&view=3d', { webgl: true }) }.scenarioId, 'P1');
  assert.deepEqual({ ...initialRoute('?scenario=P4&view=3d', { webgl: true }) }.scenarioId, 'P4');
});

test('3D → cockpit: the page keeps its scenario in its address and the back link follows the scenario and the step', () => {
  const main = read('apps', 'web', 'src', 'pool3d', 'main.js');
  assert.match(main, /backLink\.href = `\.\/index\.html\$\{scenarioId \? cockpitHash\(scenarioId, \{ step: activeIndex \}\) : '#\/'\}`/);
  assert.match(main, /q\.set\('scenario', scenarioId\)/);
  assert.match(main, /q\.set\('view', '3d'\)/);
  assert.match(main, /history\.replaceState\(null, '', next\)/);
  assert.match(main, /show\(to\);\n  syncAddress\(\);/, 'every screen change writes the address');
  assert.match(main, /renderPanel\(\);\n  syncBridge\(\);/, 'the step in progress updates the bridge');
  // The static link stays the cockpit home until a scenario is chosen (and without JavaScript).
  assert.match(read('apps', 'web', 'pool-3d.html'), /<a class="back" href="\.\/index\.html#\/">Back to the cockpit<\/a>/);
});

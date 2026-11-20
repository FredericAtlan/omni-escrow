// Plan P4 'I buy the kit and hire the trades' in the cockpit: Simulate only, 8 steps with their mode and the materials
// bought, a counter that moves to the second and stays under its cap, the landscaper pause, the 'Simulated' badge,
// and no real-run path. Plan P1 keeps its catalog, routes and screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { t } from '../apps/web/src/copy/en.js';
import { HOME, parseRoute, routeHash } from '../apps/web/src/logic/routes.js';
import { PLAN_IDS, PLANS, planById } from '../apps/web/src/logic/scenarios.js';
import {
  STREAM_PLAN_P4, STREAM_PLANS, streamPlanById, streamPlanDuration, streamPlanModes, streamPlanView,
} from '../apps/web/src/logic/stream-plan.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const PAUSE = 'Paused by Reactive · no check-in';

test('P4 is in the cockpit plans, its modes those of the screen (Real run once P4R is recorded)', () => {
  assert.ok(STREAM_PLANS.includes(STREAM_PLAN_P4));
  assert.equal(streamPlanById('P4'), STREAM_PLAN_P4);
  // Audit, M13: P4R is recorded, so the screen renders the real run and the modes say so.
  assert.deepEqual([...streamPlanModes('P4')], ['live']);
  assert.equal(t('plan.P4.name'), 'I buy the kit and hire the trades');
  assert.deepEqual({ ...parseRoute('#/scenario/P4') }, { screen: 'streamPlan', id: 'P4', mode: 'simulate' });
  assert.deepEqual({ ...parseRoute('#/scenario/P4/simulate') }, { screen: 'streamPlan', id: 'P4', mode: 'simulate' });
  assert.equal(routeHash(parseRoute('#/scenario/P4')), '#/scenario/P4/simulate');
});

// Lot 1 (18/11): once P4R is recorded the P4 screen shows the real run, so its address says Real run
// (#/scenario/P4/real-run, optionally ?step= from the 3D page); still no wallet path and no mode control in its screen.
test('P4 real-run address (recorded run), no wallet path, no mode control in its screen', () => {
  assert.deepEqual({ ...parseRoute('#/scenario/P4/real-run') }, { screen: 'streamPlan', id: 'P4', mode: 'live' });
  assert.deepEqual({ ...parseRoute('#/scenario/P4/real-run?step=3') }, { screen: 'streamPlan', id: 'P4', mode: 'live', step: 3 });
  assert.equal(parseRoute('#/scenario/P4/simulate?step=3'), HOME, 'a step only on Real run');
  assert.equal(parseRoute('#/scenario/P4/wallet'), HOME);
  assert.ok(!streamPlanModes('P4').includes('wallet'));
  assert.ok(!streamPlanModes('P4').includes('simulate'), 'recorded run: the simulation is not offered as a mode');
  const screen = read('apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx');
  assert.doesNotMatch(screen, /ModeSwitch|real-run|'live'|createLiveSource|useWalletRun|usePlanWallet/);
  assert.match(screen, /t\('plan\.P4\.mode\.simulate'\)/);
  assert.equal(t('plan.P4.mode.simulate'), 'Simulate');
});

// Since run 9 on Sepolia (17/11) liveScenarios.P4R is recorded: the simulation keeps its 'Simulated' badge, but its
// source no longer calls it simulated data (the screen shows the recorded run first, see p4-cockpit.test.mjs).
test('the badge Simulated is present on the simulation; its source says a recorded run exists', () => {
  const view = streamPlanView(STREAM_PLAN_P4, 0);
  assert.equal(view.badge, 'Simulated');
  // Audit, M13: the simulation view renders simulated data, so its flag says so, recorded run or not.
  assert.equal(view.simulated, true);
  assert.equal(view.source, 'Recorded run available');
  assert.match(read('apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx'), /\{view\.badge\}/);
});

test('8 steps with their mode label and the materials bought', () => {
  const view = streamPlanView(STREAM_PLAN_P4, 0);
  assert.equal(view.steps.length, 8);
  for (const [i, s] of view.steps.entries()) {
    assert.equal(s.label, P4.steps[i].title);
    assert.ok(['Continuous', 'Per task'].includes(s.modeLabel), s.id);
    assert.equal(s.modeLabel, P4.steps[i].mode === 'by-the-day' ? 'Continuous' : 'Per task');
    const bought = P4.materials.filter((m) => m.step === s.n).map((m) => m.label);
    assert.deepEqual([...s.materials], bought, `${s.id}: materials bought`);
    assert.equal(s.materialsText, bought.length ? `Materials bought: ${bought.join(' · ')}` : null);
  }
  assert.equal(view.steps.flatMap((s) => s.materials).length, 8, 'the eight materials, each under its step');
  assert.ok(view.steps.some((s) => s.modeLabel === 'Continuous'));
  assert.ok(view.steps.some((s) => s.modeLabel === 'Per task'));
});

test('the counter of an active stream moves to the second and stays under its cap', () => {
  const step = P4.steps.find((s) => s.mode === 'by-the-day');
  const { startAt } = step;
  const endAt = startAt + step.days * P4.dayLength;
  const cap = 100000;
  const at = (sec) => streamPlanView(STREAM_PLAN_P4, sec).steps.find((s) => s.id === step.id);
  const a = at(startAt + 2);
  assert.equal(a.state, 'flowing');
  assert.equal(a.stateText, 'Paid by the second');
  assert.equal(at(startAt + 2.9).paid, a.paid, 'same value within one second');
  assert.ok(at(startAt + 3).paid > a.paid, 'one more second, more paid');
  assert.match(a.counter, /^\d+\.\d{4} \/ \d+\.\d{2} test USDC$/);
  for (let sec = 0; sec <= streamPlanDuration() + 50; sec += 1) assert.ok(at(sec).paid <= cap, `bounded at ${sec}`);
  assert.equal(at(endAt + 100).paid, cap);
  assert.equal(streamPlanView(STREAM_PLAN_P4, 1e9).seconds, streamPlanDuration(), 'clock stops at the end');
});

test('the landscaper step shows Paused by Reactive · no check-in', () => {
  const inc = P4.incident;
  const view = streamPlanView(STREAM_PLAN_P4, inc.pausedAt + 1);
  const step = view.steps.find((s) => s.n === inc.step);
  assert.equal(step.trade, 'Landscaper');
  assert.equal(step.paused, true);
  assert.equal(step.stateText, PAUSE);
  assert.equal(t('plan.P4.state.paused'), PAUSE);
  const later = streamPlanView(STREAM_PLAN_P4, streamPlanDuration()).steps.find((s) => s.n === inc.step);
  assert.equal(later.trade, inc.replacementLabel);
  assert.equal(later.replacedText, 'Finished by the second landscaper');
  assert.equal(streamPlanView(STREAM_PLAN_P4, streamPlanDuration()).finished, true);
});

test('P1 is unchanged: same catalog, same routes', () => {
  assert.deepEqual([...PLAN_IDS], ['P1']);
  assert.equal(PLANS.length, 1);
  assert.equal(planById('P4'), null);
  assert.deepEqual({ ...parseRoute('#/scenario/P1') }, { screen: 'plan', id: 'P1' });
  assert.deepEqual({ ...parseRoute('#/scenario/P1/real-run') }, { screen: 'plan', id: 'P1', mode: 'live' });
});

test('the home page opens P4 (its card) and the app routes it to its screen', () => {
  const app = read('apps', 'web', 'src', 'App.jsx');
  assert.match(app, /<StreamPlanScreen /);
  // The P4 band under the hero was removed (17/11): the P4 card's 'On-chain proofs' opens the screen.
  assert.doesNotMatch(app, /home-stream|plan\.P4\.open/);
  assert.match(read('apps', 'web', 'src', 'logic', 'hero-routes.js'), /routeHash\(streamPlanRoute\('P4', 'live', null, true\)\)/);
});

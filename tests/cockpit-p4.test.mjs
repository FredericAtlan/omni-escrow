// Plan P4 in the cockpit, with the validated table: Simulate only (no Real run), 8 steps with 'Continuous' /
// 'Per task' and their amount or cap in test USDC, the materials bought (delivered / to order), a counter to the
// second bounded by its cap, the state 'Paused by Reactive · no check-in', the vault; plan P1 unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { PLAN_IDS, PLAN_P1, PLANS, planById } from '../apps/web/src/logic/scenarios.js';
import { STREAM_PLAN_P4, streamPlanDuration, streamPlanModes, streamPlanView } from '../apps/web/src/logic/stream-plan.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const PAUSE = 'Paused by Reactive · no check-in';
const BADGES = ['Continuous', 'Per task', 'Per task', 'Per task', 'Per task', 'Per task', 'Per task', 'Continuous'];
const AMOUNTS = [
  '2 days × 0.05 · cap 0.10 test USDC', '0.07 test USDC', '0.07 test USDC', '0.05 test USDC', '0.06 test USDC', '0.05 test USDC',
  '0.05 test USDC', '3 days × 0.033 · cap 0.10 test USDC',
];

test('P4 in the cockpit: the simulation reads the same table as config/stream-scenarios.json', () => {
  // Audit, M13: the modes follow what the screen renders; P4R is recorded since run 9 (17/11), so Real run.
  assert.deepEqual([...streamPlanModes('P4')], ['live']);
  assert.equal(STREAM_PLAN_P4.scenario, P4, 'the cockpit reads the table from logic/stream-scenarios.js');
  const view = streamPlanView(STREAM_PLAN_P4, 0);
  assert.equal(view.badge, 'Simulated');
  assert.equal(view.simulated, true, 'the simulation view is simulated data, recorded run or not');
  assert.deepEqual(view.steps.map((s) => s.label), P4.steps.map((s) => s.title));
  assert.deepEqual(view.steps.map((s) => s.trade), P4.steps.map((s) => s.artisan));
  assert.deepEqual(view.steps.map((s) => s.modeLabel), BADGES);
  assert.deepEqual(view.steps.map((s) => s.amountLabel), AMOUNTS);
  assert.equal(view.vaultText, 'Vault 1.00 of 1.00 left');
  const screen = read('apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx');
  assert.doesNotMatch(screen, /ModeSwitch|real-run|'live'|createLiveSource|useWalletRun|usePlanWallet/, 'no Real run');
  assert.match(screen, /\{s\.amountLabel\}/);
  assert.match(screen, /\{view\.vaultText\}/);
  assert.match(screen, /view\.materials\.map/);
});

test('the materials bought: eight, to order at the start, delivered once dropped, leaving the vault', () => {
  const start = streamPlanView(STREAM_PLAN_P4, 0);
  assert.equal(start.materials.length, 8);
  assert.deepEqual(start.materials.map((m) => m.label), P4.materials.map((m) => m.label));
  assert.ok(start.materials.every((m) => m.status === 'to order'));
  const mid = streamPlanView(STREAM_PLAN_P4, 20);
  assert.deepEqual(mid.materials.map((m) => m.status), ['delivered', 'delivered', 'delivered', 'to order', 'to order', 'to order', 'to order', 'to order']);
  assert.equal(mid.vaultText, 'Vault 0.63 of 1.00 left', '0.20 of materials, 0.10 of excavation and 0.07 of slab spent');
  const end = streamPlanView(STREAM_PLAN_P4, streamPlanDuration());
  assert.ok(end.materials.every((m) => m.status === 'delivered'));
  assert.equal(end.vaultText, 'Vault 0.00 of 1.00 left');
  assert.equal(end.finished, true);
});

test('counter to the second, bounded by the cap, in test USDC', () => {
  for (const n of [1, 8]) {
    let prev = -1;
    for (let sec = 0; sec <= streamPlanDuration() + 20; sec += 1) {
      const s = streamPlanView(STREAM_PLAN_P4, sec).steps[n - 1];
      assert.ok(s.paid <= s.cap && s.cap === 100000, `step ${n} bounded at ${sec}`);
      assert.ok(s.paid >= prev, `step ${n} monotone at ${sec}`);
      prev = s.paid;
      assert.match(s.counter, /^\d\.\d{4} \/ 0\.10 test USDC$/);
      assert.equal(streamPlanView(STREAM_PLAN_P4, sec + 0.9).steps[n - 1].paid, s.paid, 'moves only to the second');
    }
  }
  for (const s of streamPlanView(STREAM_PLAN_P4, 30).steps.filter((x) => x.mode === 'by-the-task')) assert.equal(s.counter, null);
});

test('the landscaper: Paused by Reactive · no check-in, stopped, then the second landscaper finishes', () => {
  const inc = P4.incident;
  const paused = streamPlanView(STREAM_PLAN_P4, inc.pausedAt + 1).steps[7];
  assert.equal(paused.stateText, PAUSE);
  assert.equal(paused.paused, true);
  const stopped = streamPlanView(STREAM_PLAN_P4, inc.stoppedAt).steps[7];
  assert.equal(stopped.stateText, 'Stopped');
  const end = streamPlanView(STREAM_PLAN_P4, streamPlanDuration()).steps[7];
  assert.equal(end.trade, 'Second landscaper');
  assert.equal(end.paid, 100000);
});

test('plan P1 is unchanged: same catalog and the same plan', () => {
  assert.deepEqual([...PLAN_IDS], ['P1']);
  assert.equal(PLANS.length, 1);
  assert.equal(planById('P4'), null);
  assert.equal(planById('P1'), PLAN_P1);
  assert.deepEqual(
    { id: PLAN_P1.id, kind: PLAN_P1.kind, titleKey: PLAN_P1.titleKey, summaryKey: PLAN_P1.summaryKey, fixture: PLAN_P1.fixture, ids: [...PLAN_P1.fixtureEscrowIds], steps: PLAN_P1.steps.length },
    { id: 'P1', kind: 'plan', titleKey: 'plan.P1.name', summaryKey: 'plan.P1.story', fixture: 'p1.json', ids: ['1', '2', '3', '4', '6', '5'], steps: 5 },
  );
  assert.doesNotMatch(read('apps', 'web', 'src', 'logic', 'stream-plan.js'), /from '\.\/scenarios\.js'/, 'P4 does not touch the P1 catalog');
});

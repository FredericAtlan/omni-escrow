// Cockpit P4: the cockpit plays P4 in Simulate on the validated table: 8 steps with 'By the day' / 'By the task', materials
// 'delivered' / 'to order', the line 'Vault x of 1.00 left', a stream counter never above its cap whatever t, the
// pause 'Paused by Reactive · no check-in' with a frozen counter, the second Landscaper finishing within 0.10, the run
// going to its end and marked 'Simulated', no '%'. The P1 tests of the cockpit stay as they are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { P4 } from '../apps/web/src/logic/stream-scenarios.js';
import { simulateStream, scenarioEnd } from '../apps/web/src/logic/stream-sim.js';
import { STREAM_PLAN_P4, streamPlanDuration, streamPlanView } from '../apps/web/src/logic/stream-plan.js';

const PAUSE = 'Paused by Reactive · no check-in';
const SCREEN = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx'), 'utf8');
const END = streamPlanDuration();

test('8 steps with their mode badge, materials delivered / to order, the vault line', () => {
  const start = streamPlanView(STREAM_PLAN_P4, 0);
  assert.equal(start.steps.length, 8);
  assert.deepEqual(start.steps.map((s) => s.modeLabel),
    ['By the day', 'By the task', 'By the task', 'By the task', 'By the task', 'By the task', 'By the task', 'By the day']);
  assert.equal(start.materials.length, 8);
  assert.ok(start.materials.every((m) => m.status === 'to order'));
  assert.equal(start.vaultText, 'Vault 1.00 of 1.00 left');
  const mid = streamPlanView(STREAM_PLAN_P4, 30);
  assert.ok(mid.materials.some((m) => m.status === 'delivered') && mid.materials.some((m) => m.status === 'to order'));
  assert.match(mid.vaultText, /^Vault 0\.\d{2} of 1\.00 left$/);
  assert.match(SCREEN, /\{s\.modeLabel\}/);
  assert.match(SCREEN, /\{m\.status\}/);
  assert.match(SCREEN, /\{view\.vaultText\}/);
});

test('a stream by the day never goes above its cap, whatever t', () => {
  for (let t = -5; t <= END + 100; t += 0.5) {
    const sim = simulateStream(P4, t);
    for (const s of sim.steps) assert.ok(s.flowedUnits <= s.capUnits, `t=${t} step ${s.n}`);
    assert.ok(sim.vaultLeftUnits >= 0);
  }
  assert.equal(simulateStream(P4, 1e9).steps[0].flowedUnits, 100000, 'step 1 reaches its cap 0.10');
});

test('the incident: Paused by Reactive · no check-in, the counter stays frozen during the pause', () => {
  const inc = P4.incident;
  const at = (t) => streamPlanView(STREAM_PLAN_P4, t).steps.find((s) => s.n === 8);
  const before = at(inc.pausedAt - 1);
  assert.equal(before.flowing, true);
  const paused = at(inc.pausedAt);
  assert.equal(paused.paused, true);
  assert.equal(paused.stateText, PAUSE);
  for (let t = inc.pausedAt; t < inc.replacementStartAt; t += 0.25) {
    const s = simulateStream(P4, t).steps[7];
    assert.equal(s.flowedUnits, paused.paid, `frozen at ${t}`);
  }
  assert.ok(paused.paid > 0, 'the first Landscaper keeps what flowed');
});

test('the second Landscaper finishes and step 8 stays within 0.10; the run ends, Simulated, no %', () => {
  for (let t = 0; t <= END + 10; t += 0.25) assert.ok(simulateStream(P4, t).steps[7].flowedUnits <= 100000, `t=${t}`);
  const end = streamPlanView(STREAM_PLAN_P4, END);
  const s8 = end.steps[7];
  assert.equal(s8.state, 'done');
  assert.equal(s8.trade, P4.incident.replacementLabel);
  assert.equal(s8.firstTrade, 'Landscaper');
  assert.equal(end.finished, true);
  assert.equal(end.badge, 'Simulated');
  assert.equal(END, scenarioEnd(P4));
  assert.ok(simulateStream(P4, END).materials.every((m) => m.status === 'delivered'));
  const texts = [];
  for (let t = 0; t <= END; t += 1) texts.push(JSON.stringify(streamPlanView(STREAM_PLAN_P4, t)));
  assert.ok(!texts.join('\n').includes('%'));
  assert.match(SCREEN, /\{view\.badge\}/);
});

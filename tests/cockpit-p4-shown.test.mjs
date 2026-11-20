// P4 in the cockpit (audit, M13): one decision for what the screen renders. Recorded run → mode 'live', badge
// 'Real run', simulated false and the view of the record; no record → mode 'simulate', badge 'Simulated', simulated
// true. The simulation view itself is always flagged simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { STREAM_PLAN_P4, streamPlanModes, streamPlanShown, streamPlanView } from '../apps/web/src/logic/stream-plan.js';
import { p4RealRunView, p4RecordOf } from '../apps/web/src/logic/p4-real-run.js';

const TESTNET = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'config', 'live-scenarios.json'), 'utf8'));

test('recorded run: Real run, not simulated, the view of the record', () => {
  const shown = streamPlanShown({ deployment: TESTNET, config: CONFIG });
  assert.ok(p4RecordOf(TESTNET, CONFIG), 'P4R is recorded');
  assert.equal(shown.mode, 'live');
  assert.deepEqual([...shown.modes], ['live']);
  assert.equal(shown.simulated, false);
  assert.equal(shown.badge, 'Real run');
  assert.deepEqual(shown.view, p4RealRunView(p4RecordOf(TESTNET, CONFIG)));
  assert.deepEqual([...streamPlanModes('P4', { deployment: TESTNET, config: CONFIG })], ['live']);
});

test('no record: Simulate, simulated, badge Simulated', () => {
  const shown = streamPlanShown({ deployment: { liveScenarios: {} }, config: CONFIG });
  assert.equal(shown.mode, 'simulate');
  assert.deepEqual([...shown.modes], ['simulate']);
  assert.equal(shown.simulated, true);
  assert.equal(shown.badge, 'Simulated');
  assert.equal(shown.view, null);
  assert.deepEqual([...streamPlanModes('P4', { deployment: { liveScenarios: {} }, config: CONFIG })], ['simulate']);
  assert.deepEqual([...streamPlanModes('P9')], []);
});

test('the simulation view is always flagged simulated, and the screen decides through streamPlanShown', () => {
  const view = streamPlanView(STREAM_PLAN_P4, 0);
  assert.equal(view.simulated, true);
  assert.deepEqual([...view.modes], ['simulate']);
  assert.equal(view.badge, 'Simulated');
  const screen = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx'), 'utf8');
  assert.match(screen, /streamPlanShown\(\{ deployment, config \}\)/);
  assert.match(screen, /if \(!shown\.simulated\) return <StreamPlanRecorded record=\{shown\.record\} view=\{shown\.view\}/);
});

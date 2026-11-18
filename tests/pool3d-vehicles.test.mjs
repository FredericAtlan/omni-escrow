// B11 (18/11) — every trade arrives by the road in its own vehicle (P1 and P4), parks, gets out, walks to its post
// and drives away; nobody queues on foot at the entrance; the delivery truck of the materials stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { arrivalPath, PHASES, resetVehicle, ROAD, VEHICLES, vehicleOnSite } from '../apps/web/src/pool3d/vehicles.js';
import { poolRun } from '../apps/web/src/pool3d/run-data.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';
import { runP4, scenarioEnd } from '../apps/web/src/logic/stream-sim.js';

const SRC = (...p) => readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', ...p), 'utf8');
const P1_TRADES = [...new Set(poolRun.map((s) => s.trade).filter(Boolean))];
const P4_TRADES = [...new Set([...P4.steps.map((s) => s.artisan), P4.incident.replacementLabel])];

test('vehicles:one vehicle per trade of P1 and P4, kind and shape distinct two by two', () => {
  for (const name of [...P1_TRADES, ...P4_TRADES]) assert.ok(VEHICLES[name], `${name}: no vehicle`);
  const entries = Object.values(VEHICLES);
  assert.equal(new Set(entries.map((v) => v.kind)).size, entries.length, 'kinds distinct');
  assert.equal(new Set(entries.map((v) => v.shape)).size, entries.length, 'shapes distinct');
  for (const v of entries) {
    assert.equal(v.size.length, 3);
    assert.ok(v.size.every((x) => x > 0));
  }
  assert.equal(new Set(entries.map((v) => v.size.join('x'))).size, entries.length, 'sizes distinct');
});

test('vehicles:each way goes road → park → alight → walkToPost → work → leave, never a queue', () => {
  assert.deepEqual([...PHASES], ['road', 'park', 'alight', 'walkToPost', 'work', 'leave']);
  for (const name of Object.keys(VEHICLES)) {
    for (const i of [1, 2, 5, 8]) {
      const path = arrivalPath(name, i);
      assert.deepEqual(path.map((w) => w.phase), [...PHASES], name);
      assert.ok(!path.some((w) => w.phase === 'queue'));
      assert.equal(path[0].by, 'vehicle');
      assert.equal(path.at(-1).by, 'vehicle');
    }
  }
  const bays = Object.keys(VEHICLES).map((n) => arrivalPath(n, 1)[1].x);
  assert.equal(new Set(bays.map((x) => x.toFixed(2))).size >= 6, true, 'bays along the road');
  assert.throws(() => arrivalPath('Nobody', 1));
});

test('vehicles:people.js and streams-3d.js no longer line the trades up on foot; the delivery truck stays', () => {
  assert.doesNotMatch(SRC('people.js'), /queue|WAIT_SPOT|by the gate/i);
  const streams = SRC('streams-3d.js');
  assert.doesNotMatch(streams, /WAIT_SPOT/);
  assert.match(streams, /buildVehicle\(world, name\)/);
  assert.match(streams, /const onSite = vehicleOnSite\(name, state\);/, 'presence from the state of the steps');
  assert.match(streams, /placeVehicle\(name, onSite \|\| boarding, dt\)/, 'the vehicle waits for its trade to board, then leaves');
  assert.doesNotMatch(streams, /Boolean\(s\) \|\| p\.g\.visible/, 'visibility is not used as presence');
  assert.match(streams, /for \(const v of Object\.values\(vehicles\)\) resetVehicle\(v\);/, 'show() puts the vehicles back on the road');
  assert.match(streams, /const truck = buildTruck\(root\);/, 'the delivery truck of the materials');
});

// R3.1 / R3.2: the vehicle of a trade arrives when its first step starts and leaves once its last step is over.
const over = (name, state) => state.steps
  .filter((s) => s.firstArtisan === name || s.replacedBy === name)
  .every((s) => (s.replacedBy === name ? s.state === 'done' : s.state === 'done' || s.state === 'stopped' || Boolean(s.replacedBy)));
const firstStart = (name) => Math.min(...P4.steps.filter((s) => s.artisan === name).map((s) => Number(s.startAt)));

test('vehicles:vehicleOnSite — arrives at the start of the first step of its trade, leaves at the end of the last one', () => {
  const end = scenarioEnd(P4);
  const dt = 0.05;
  const times = [];
  for (let t = 0; t <= end + 1; t += dt) times.push(Math.round(t * 1000) / 1000);
  for (const name of P4_TRADES) {
    const on = times.map((t) => vehicleOnSite(name, runP4(P4, t)));
    const first = on.indexOf(true);
    const last = on.lastIndexOf(true);
    assert.ok(first >= 0, `${name} never on site`);
    // One stay: arrives once, leaves once (parked between two of its own steps).
    assert.ok(on.slice(first, last + 1).every(Boolean), `${name}: comes and goes more than once`);
    assert.equal(on.at(-1), false, `${name} still on site at the end`);
    assert.equal(vehicleOnSite(name, runP4(P4, end)), false, `${name} still on site once the job is done`);
    // Leaves exactly when all of its steps are over, not before.
    assert.equal(over(name, runP4(P4, times[last])), false, `${name} left before its last step was over`);
    assert.equal(over(name, runP4(P4, times[last + 1])), true, `${name} stayed after its last step`);
    if (name !== P4.incident.replacementLabel) {
      const start = firstStart(name);
      assert.ok(times[first] >= start && times[first] < start + dt + 1e-9, `${name} arrives at ${times[first]}, first step starts at ${start}`);
      if (start > 0) assert.equal(vehicleOnSite(name, runP4(P4, start - dt)), false, `${name} came before its first step`);
    }
  }
  // Before any step and at the very end, nobody is on site.
  for (const name of P4_TRADES) assert.equal(vehicleOnSite(name, { steps: [] }), false);
});

test('vehicles:vehicleOnSite — the stopped landscaper leaves, the second landscaper comes for the rest of the garden', () => {
  const inc = P4.incident;
  const tStopped = Number(inc.stoppedAt) + 0.01;
  const tSecond = Number(inc.replacementStartAt) + 0.01;
  assert.equal(vehicleOnSite(inc.artisan, runP4(P4, tStopped)), false, 'the stopped landscaper drives away');
  assert.equal(vehicleOnSite(inc.replacementLabel, runP4(P4, tStopped - 0.02)), false, 'the second one is not there yet');
  assert.equal(vehicleOnSite(inc.replacementLabel, runP4(P4, tSecond)), true, 'the second landscaper arrives');
  if (Number(inc.pausedAt) < Number(inc.stoppedAt)) {
    assert.equal(vehicleOnSite(inc.artisan, runP4(P4, Number(inc.pausedAt) + 0.01)), true, 'paused: the landscaper still waits on site');
  }
});

test('vehicles:resetVehicle — show(true) puts a vehicle back at the start of the road, hidden', () => {
  const v = { visible: true, leaving: true, position: { x: 3, y: 0, z: 9.9, set(x, y, z) { Object.assign(this, { x, y, z }); } } };
  resetVehicle(v);
  assert.equal(v.visible, false);
  assert.equal(v.leaving, false);
  assert.deepEqual([v.position.x, v.position.y, v.position.z], [ROAD.from, 0, ROAD.z]);
  // On the next frame on site it drives in from there, never from its bay.
  assert.ok(ROAD.from < Math.min(...Object.keys(VEHICLES).map((n) => arrivalPath(n, 1)[1].x)));
});

// Edge cases of the Real run window (logic/plan.js realRunWindow): the end is never
// before the start, an event dated before the first lock (inconsistent data) is left out, a lock alone gives a
// one-second window announced as 1 min.
import test from 'node:test';
import assert from 'node:assert/strict';
import { realRunWindow, timelinePosition } from '../apps/web/src/logic/plan.js';

const T0 = 1_794_770_000;
const rec = (lockedAt, events, deadline = null) => ({ lockedAt, deadline, events: events.map(([name, timestamp]) => ({ name, timestamp })) });

test('a closing event dated before the first lock never moves the end before the start', () => {
  const w = realRunWindow([
    rec(T0, [['FundsLocked', T0], ['FundsReleased', T0 + 300]]),
    rec(T0 + 10, [['FundsLocked', T0 + 10], ['FundsRefunded', T0 - 500]]),
  ]);
  assert.equal(w.startTs, T0);
  assert.equal(w.endTs, T0 + 300, 'the inconsistent refund is ignored');
  assert.ok(w.endTs >= w.startTs);
  assert.equal(w.minutes, 5);
});

test('only inconsistent closing events → the end is the last known event after the lock', () => {
  const w = realRunWindow([rec(T0, [['FundsLocked', T0], ['MilestoneVerified', T0 + 120], ['FundsReleased', T0 - 60]])]);
  assert.equal(w.endTs, T0 + 120);
  assert.equal(w.minutes, 2);
});

test('a lock alone gives a one-second window (announced 1 min), and a later deadline stays off scale', () => {
  const w = realRunWindow([rec(T0, [['FundsLocked', T0]], T0 + 3600)]);
  assert.deepEqual({ ...w }, { startTs: T0, endTs: T0 + 1, minutes: 1 });
  const pos = timelinePosition(T0 + 3600, w);
  assert.deepEqual({ ...pos }, { x: 1, offScale: true });
  assert.equal(w.endTs, T0 + 1, 'the window is not changed');
  assert.equal(realRunWindow([]), null);
  assert.equal(realRunWindow([rec(null, [])]), null);
});

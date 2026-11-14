// Animations: progress over time is bounded, and finished animations are purged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { progress, prune, runningEdgeIds } from '../apps/web/src/logic/animation.js';

test('progress() is 0 at the start, 1 at the end, bounded to [0,1] and monotonic', () => {
  assert.equal(progress(1000, 1000, 500), 0);
  assert.equal(progress(1500, 1000, 500), 1);
  assert.equal(progress(1250, 1000, 500), 0.5);
  assert.equal(progress(0, 1000, 500), 0);
  assert.equal(progress(10_000, 1000, 500), 1);
  let prev = -Infinity;
  for (let now = 500; now <= 2000; now += 7) {
    const p = progress(now, 1000, 500);
    assert.ok(p >= 0 && p <= 1, `out of bounds at ${now}`);
    assert.ok(p >= prev, `not monotonic at ${now}`);
    prev = p;
  }
  assert.equal(progress(999, 1000, 0), 0);
  assert.equal(progress(1000, 1000, 0), 1);
  assert.equal(progress(NaN, 1000, 500), 0);
});

test('prune() removes finished animations and otherwise keeps the same reference', () => {
  const anims = [
    { edgeId: 'a', startedAt: 0, duration: 100 },
    { edgeId: 'b', startedAt: 50, duration: 100 },
    { edgeId: 'c', startedAt: 300, duration: 100 },
  ];
  assert.equal(prune(anims, 10), anims);
  assert.deepEqual(prune(anims, 120).map((a) => a.edgeId), ['b', 'c']);
  assert.deepEqual(prune(anims, 160).map((a) => a.edgeId), ['c']);
  assert.deepEqual(prune(anims, 400), []);
  const empty = [];
  assert.equal(prune(empty, 1e9), empty);
  assert.deepEqual(runningEdgeIds(anims, 60), ['a', 'b']);
  assert.deepEqual(runningEdgeIds(anims, 200), []);
});

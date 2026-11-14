// "You are here" glow: the node reached by the last step keeps a spinning glow until the next step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hereOf, initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';

const EDGES = [
  { id: 'dao-verifier', target: 'verifier' },
  { id: 'verifier-reactive', target: 'reactive' },
];

test('hereOf: target of the last started animation; a pending animation does not count yet', () => {
  const anims = [
    { edgeId: 'dao-verifier', startedAt: 0, duration: 1000 },
    { edgeId: 'verifier-reactive', startedAt: 1000, duration: 1000 },
  ];
  assert.equal(hereOf(EDGES, anims, 500, null), 'verifier');
  assert.equal(hereOf(EDGES, anims, 1500, null), 'reactive');
  assert.equal(hereOf(EDGES, [], 5000, 'reactive'), 'reactive', 'stays after the animations end');
  assert.equal(hereOf(EDGES, [], 0, null), null, 'no glow before the first step');
});

test('reducer: a single node carries the glow, and it stays after the animation ends', () => {
  let s = initialState('sim');
  assert.equal(s.nodes.filter((n) => n.data.here).length, 0);
  s = reducer(s, { type: 'attempt', now: 0 });
  const here = s.nodes.filter((n) => n.data.here).map((n) => n.id);
  assert.equal(here.length, 1);
  s = reducer(s, { type: 'tick', now: 60_000 });
  assert.deepEqual(s.nodes.filter((n) => n.data.here).map((n) => n.id), here);
  assert.equal(reducer(s, { type: 'reset' }).nodes.filter((n) => n.data.here).length, 0);
});

// Steps panel in sync with the graph: in Real run and Your wallet the current row is the step whose event the graph is
// playing (the subgraph returns the whole history at once); the rows after it wait until the graph reaches them. The
// halo lands where the actor is: the DAO for the deadline extension and the deadline alert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hereOf, initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';
import { EVENT_HERE, STEP_HERE } from '../apps/web/src/logic/graph-model.js';
import { playingRow, stepAnimation, withPlaying } from '../apps/web/src/logic/scenario-run.js';
import { SCENARIOS } from '../apps/web/src/logic/scenarios.js';

const row = (event, txHash) => ({ actualObs: event ? { event, txHash } : null });
const rows = [row('FundsLocked', '0xaa'), row('MilestoneVerified', '0xbb'), row('FundsReleased', '0xcc')];
const log = [
  { id: 'e1', name: 'FundsLocked', txHash: '0xAA' },
  { id: 'e2', name: 'MilestoneVerified', txHash: '0xbb' },
  { id: 'e3', name: 'FundsReleased', txHash: '0xcc' },
];
const anim = (eventId, startedAt) => ({ edgeId: 'x', eventId, startedAt, duration: 900 });

test('playingRow: the row of the latest animation already started, matched by event and transaction', () => {
  const activeAnimations = [anim('e1', 0), anim('e2', 900), anim('e3', 1800)];
  assert.equal(playingRow(rows, { activeAnimations, now: 100, log }), 0);
  assert.equal(playingRow(rows, { activeAnimations, now: 1000, log }), 1, 'queued animations do not count yet');
  assert.equal(playingRow(rows, { activeAnimations, now: 2000, log }), 2);
  assert.equal(playingRow(rows, { activeAnimations: [], now: 5000, log }), -1, 'nothing plays');
  assert.equal(playingRow(rows, { activeAnimations: [{ ...anim(null, 0), rejected: true }], now: 10, log }), -1, 'rejected attempt: no event');
  assert.equal(playingRow(rows, { activeAnimations: [anim('zz', 0)], now: 10, log }), -1, 'unknown event');
});

test('playingRow: two escrows with the same events (E2) are told apart by transaction', () => {
  const twice = [row('FundsLocked', '0x01'), row('FundsLocked', '0x02')];
  const l = [{ id: 'a', name: 'FundsLocked', txHash: '0x02' }];
  assert.equal(playingRow(twice, { activeAnimations: [anim('a', 0)], now: 1, log: l }), 1);
});

test('withPlaying: played row current, rows after it wait, rows before it done', () => {
  assert.deepEqual(withPlaying(['done', 'done', 'done'], 1), ['done', 'current', 'next']);
  assert.deepEqual(withPlaying(['done', 'current', 'next'], 0), ['current', 'next', 'next']);
  const marks = ['done', 'next'];
  assert.equal(withPlaying(marks, -1), marks, 'nothing plays: marks unchanged');
});

const hereNode = (state) => state.nodes.filter((n) => n.data.here).map((n) => n.id);
const lock = { id: 'l', name: 'FundsLocked', escrowId: '1', txHash: '0x1' };

test('halo: the deadline extension lands on the DAO, not on the target of its edge', () => {
  assert.equal(EVENT_HERE.DeadlineExtended, 'dao');
  let s = reducer(initialState('sim'), { type: 'event', event: lock, now: 0 });
  assert.deepEqual(hereNode(s), ['verifier'], 'lock: end of the DAO → ProofVerifier edge');
  s = reducer(s, { type: 'tick', now: 10_000 });
  s = reducer(s, { type: 'event', event: { id: 'x', name: 'DeadlineExtended', escrowId: '1', txHash: '0x2' }, now: 10_000 });
  assert.deepEqual(hereNode(s), ['dao']);
  s = reducer(s, { type: 'tick', now: 20_000 });
  assert.deepEqual(hereNode(s), ['dao'], 'stays once the animation is over');
});

test('halo: a step with no event listed in STEP_HERE (deadline alert) moves the halo after the queued animations', () => {
  for (const id of Object.keys(STEP_HERE)) {
    const step = SCENARIOS.flatMap((sc) => sc.steps).find((st) => st.id === id);
    assert.ok(step, `${id} is a catalog step`);
    assert.deepEqual(stepAnimation(step, null), { type: 'here', node: STEP_HERE[id] });
  }
  let s = reducer(initialState('sim'), { type: 'event', event: lock, now: 0 });
  s = reducer(s, { type: 'here', node: 'dao', now: 10 });
  assert.deepEqual(hereNode(s), ['verifier'], 'waits for the lock animation');
  const end = Math.max(...s.activeAnimations.map((a) => a.startedAt + a.duration));
  s = reducer(s, { type: 'tick', now: end });
  assert.deepEqual(hereNode(s), ['dao']);
  s = reducer(s, { type: 'tick', now: end + 5_000 });
  assert.deepEqual(hereNode(s), ['dao'], 'stays until the next step');
  assert.equal(s.edges.some((e) => e.data.active), false, 'no edge animated by the alert');
  assert.equal(reducer(s, { type: 'here', node: 'nowhere', now: end + 6_000 }), s, 'unknown node: no change');
  assert.equal(hereOf(s.edges, [{ edgeId: null, startedAt: 0, duration: 1, here: 'escrow' }], 0), 'escrow');
});

test('halo targets: alerts on the DAO, the gas story of E4 on the Reactive contract', () => {
  assert.equal(STEP_HERE['E3.alert'], 'dao');
  assert.equal(STEP_HERE['E4.alert'], 'dao');
  for (const id of ['E4.debt', 'E4.stalled', 'E4.topup']) assert.equal(STEP_HERE[id], 'reactive', id);
});

// Steps panel in sync with the graph: in Real run and Your wallet the current row is the step whose event the graph is
// playing (the subgraph returns the whole history at once); the rows after it wait until the graph reaches them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playingRow, withPlaying } from '../apps/web/src/logic/scenario-run.js';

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

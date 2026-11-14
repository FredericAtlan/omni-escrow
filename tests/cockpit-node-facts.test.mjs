// Cockpit graph — facts of the nodes and values of the edges (logic/node-facts.js, cockpit-reducer.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';
import { DEFAULT_DURATION } from '../apps/web/src/logic/animation.js';
import { edgeValue, mergeFacts, nodeRows } from '../apps/web/src/logic/node-facts.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';

const hash = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const DAO = `0x${'da0a'.padStart(40, '0')}`;
const BEN = `0x${'be01'.padStart(40, '0')}`;
const PROOF = `0x${'c0ffee01'.padStart(64, '0')}`;
const lock = makeEvent({ name: 'FundsLocked', escrowId: '1', txHash: hash(1), blockTimestamp: 10, args: { dao: DAO, beneficiary: BEN, amount: '50000000000' } });
const proof = makeEvent({ name: 'MilestoneVerified', escrowId: '1', txHash: hash(2), blockTimestamp: 20, args: { proofHash: PROOF } });
const release = makeEvent({ name: 'FundsReleased', escrowId: '1', txHash: hash(3), blockTimestamp: 30, args: { beneficiary: BEN, amount: '50000000000', proofHash: PROOF } });
const rowOf = (rows, key) => rows.find((r) => r.key === key);

test('idle nodes are never empty: each one says what it does', () => {
  for (const kind of ['dao', 'verifier', 'reactive', 'escrow', 'beneficiary']) {
    assert.ok(nodeRows(kind, null).length >= 2, kind);
  }
  assert.equal(rowOf(nodeRows('reactive', null), 'sub').value, 'MilestoneVerified');
});

test('facts: amount, addresses and proof are shown; a real hash links to its explorer', () => {
  const facts = [lock, proof, release].reduce((f, e) => mergeFacts(f, e), null);
  assert.equal(rowOf(nodeRows('escrow', facts), 'holds').value, '50,000 USDC');
  assert.equal(rowOf(nodeRows('beneficiary', facts), 'got').value, '+50,000 USDC');
  assert.equal(rowOf(nodeRows('dao', facts), 'addr').value, '0x0000…da0a');
  assert.equal(rowOf(nodeRows('verifier', facts), 'proof').value, '0x0000…ee01');
  const tx = rowOf(nodeRows('beneficiary', facts), 'tx');
  assert.equal(tx.href, `https://sepolia.etherscan.io/tx/${hash(3)}`);
  assert.equal(edgeValue('escrow-beneficiary', facts), 'release\n50,000 USDC');
  assert.equal(edgeValue('escrow-dao', facts), null, 'no refund received');
});

test('no hash (Simulate): the transaction row says simulated, without any link', () => {
  const facts = mergeFacts(null, { ...lock, txHash: null });
  const tx = rowOf(nodeRows('dao', facts), 'tx');
  assert.equal(tx.value, 'simulated');
  assert.equal(tx.href, null);
});

test('reducer: a travelled edge stays done with its value after the pulse', () => {
  let s = reducer(initialState('sim'), { type: 'event', event: lock, now: 0 });
  s = reducer(s, { type: 'tick', now: DEFAULT_DURATION + 1 });
  const edge = s.edges.find((e) => e.id === 'dao-verifier');
  assert.equal(edge.data.active, false);
  assert.equal(edge.data.done, true);
  assert.equal(edge.data.value, 'lock\n50,000 USDC');
  assert.equal(s.edges.find((e) => e.id === 'escrow-beneficiary').data.done, false);
  assert.equal(rowOf(s.nodes.find((n) => n.id === 'escrow').data.rows, 'holds').value, '50,000 USDC');
  assert.equal(reducer(s, { type: 'reset' }).edges.some((e) => e.data.done), false, 'reset clears the travelled edges');
});

test('reducer: events received together (one Live poll) animate one after another', () => {
  let s = initialState('live');
  for (const e of [lock, proof, release]) s = reducer(s, { type: 'event', event: e, now: 1000 });
  const starts = s.activeAnimations.map((a) => a.startedAt);
  assert.deepEqual(starts, [1000, 1000 + DEFAULT_DURATION, 1000 + 2 * DEFAULT_DURATION, 1000 + 3 * DEFAULT_DURATION]);
  assert.deepEqual(s.edges.filter((e) => e.data.active).map((e) => e.id), ['dao-verifier']);
});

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
  assert.equal(rowOf(nodeRows('escrow', mergeFacts(null, lock)), 'holds').value, '50,000 USDC', 'locked: the escrow holds the amount');
  assert.equal(rowOf(nodeRows('escrow', facts), 'holds').value, 'nothing', 'released: the escrow holds nothing');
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

test('simulated run (no real transaction): the graph shows the token, never a figure; a real run keeps the amount', async () => {
  const { isSimulatedFacts } = await import('../apps/web/src/logic/node-facts.js');
  const sim = mergeFacts(mergeFacts(null, { ...lock, txHash: null }), { ...release, txHash: null });
  assert.equal(isSimulatedFacts(sim), true);
  assert.equal(rowOf(nodeRows('escrow', mergeFacts(null, { ...lock, txHash: null })), 'holds').value, 'USDC');
  assert.equal(rowOf(nodeRows('escrow', sim), 'holds').value, 'nothing');
  assert.equal(rowOf(nodeRows('beneficiary', sim), 'got').value, '+USDC');
  assert.equal(edgeValue('dao-verifier', sim), 'lock\nUSDC');
  assert.equal(edgeValue('escrow-beneficiary', sim), 'release\nUSDC');
  for (const kind of ['dao', 'escrow', 'beneficiary']) for (const r of nodeRows(kind, sim)) assert.doesNotMatch(r.value, /\d,\d{3}/);
  const real = mergeFacts(null, lock);
  assert.equal(isSimulatedFacts(real), false);
  assert.equal(rowOf(nodeRows('escrow', real), 'holds').value, '50,000 USDC');
});

test('graph coherent with each What-if: refused proof on ProofVerifier, extended deadline, E1 callback never used', () => {
  const locked = mergeFacts(null, { ...lock, txHash: null });
  assert.equal(rowOf(nodeRows('verifier', locked), 'proof').value, 'awaiting');
  assert.equal(rowOf(nodeRows('verifier', { ...locked, rejected: 'InvalidSignature' }), 'proof').value, 'forged ✕');
  assert.equal(rowOf(nodeRows('verifier', { ...locked, rejected: 'ProofAfterDeadline' }), 'proof').value, 'late ✕');
  const withProof = mergeFacts({ ...locked, rejected: 'InvalidSignature' }, { ...proof, txHash: null });
  assert.equal(rowOf(nodeRows('verifier', withProof), 'proof').value, '0x0000…ee01', 'E6: the valid proof replaces the refusal');
  const extended = mergeFacts(locked, makeEvent({ name: 'DeadlineExtended', escrowId: '1', txHash: null, blockTimestamp: 15, args: { newDeadline: '99' } }));
  assert.equal(rowOf(nodeRows('escrow', extended), 'deadline').value, 'extended');
  assert.equal(rowOf(nodeRows('escrow', locked), 'deadline'), undefined);
  const fallback = mergeFacts(locked, makeEvent({ name: 'FallbackClaimed', escrowId: '1', txHash: null, blockTimestamp: 40, args: { beneficiary: BEN, amount: '50000000000' } }));
  assert.equal(rowOf(nodeRows('reactive', fallback), 'call').value, 'no callback');
  assert.notEqual(rowOf(nodeRows('reactive', fallback), 'call').value, 'releaseFunds()');
});

test('S5: a refund called by the homeowner leaves Reactive out; S2: the cron refund names refundExpired()', async () => {
  const { stepAnimation, MANUAL_REFUND_STEPS } = await import('../apps/web/src/logic/scenario-run.js');
  assert.ok(MANUAL_REFUND_STEPS.has('S5.refund'));
  const refundEvent = makeEvent({ name: 'FundsRefunded', escrowId: '1', txHash: null, blockTimestamp: 50, args: { dao: DAO, amount: '50000000000' } });
  const locked = mergeFacts(null, { ...lock, txHash: null });
  const manual = { ...refundEvent, args: { ...refundEvent.args, refundBy: 'homeowner' } };
  assert.equal(rowOf(nodeRows('reactive', mergeFacts(locked, manual)), 'call').value, 'not needed');
  assert.equal(rowOf(nodeRows('reactive', mergeFacts(locked, refundEvent)), 'call').value, 'refundExpired()');
  assert.equal(stepAnimation({ id: 'S2.refund', type: 'transition' }, null), null);
});

test('DAOEscrow names the escrow it follows (E2 ends on escrow #2 of variant E2b)', () => {
  assert.equal(rowOf(nodeRows('escrow', mergeFacts(null, lock)), 'escrow').value, '#1');
  assert.equal(rowOf(nodeRows('escrow', null), 'escrow'), undefined);
});

test('Real run: the escrow number is the one of its contract (E1 1000004 → #4, E4 2000009 → #9); S5 refund and refused attempts reach the graph', async () => {
  assert.equal(rowOf(nodeRows('escrow', mergeFacts(null, { ...lock, escrowId: '1000004' })), 'escrow').value, '#4');
  assert.equal(rowOf(nodeRows('escrow', mergeFacts(null, { ...lock, escrowId: '2000009' })), 'escrow').value, '#9');
  const { annotateLiveEvent, liveStepAnimation } = await import('../apps/web/src/logic/scenario-run.js');
  const { scenarioById, STEP_TYPES } = await import('../apps/web/src/logic/scenarios.js');
  const refund = makeEvent({ name: 'FundsRefunded', escrowId: '163', txHash: hash(9), blockTimestamp: 60, args: { dao: DAO, amount: '500000' } });
  assert.equal(annotateLiveEvent(scenarioById('S5'), refund).args.refundBy, 'homeowner');
  assert.equal(annotateLiveEvent(scenarioById('S2'), refund).args.refundBy, undefined, 'S2: the cron refunds');
  const forged = scenarioById('S3').steps.find((s) => s.type === STEP_TYPES.REJECTED);
  assert.deepEqual(liveStepAnimation(forged, null, 'not_indexed'), { type: 'attempt', reason: 'InvalidSignature' });
  assert.equal(liveStepAnimation(forged, null, 'pending'), null, 'not shown before the row is settled');
});

test('E1 in Real run: claimFallback emits FundsReleased then FallbackClaimed; Reactive still shows no callback', () => {
  const released = makeEvent({ name: 'FundsReleased', escrowId: '1000004', txHash: hash(7), blockTimestamp: 70, args: { beneficiary: BEN, amount: '500000' } });
  const claimed = makeEvent({ name: 'FallbackClaimed', escrowId: '1000004', txHash: hash(7), blockTimestamp: 70, args: { beneficiary: BEN, amount: '500000' } });
  const facts = [lock, released, claimed].reduce((f, e) => mergeFacts(f, e), null);
  assert.equal(rowOf(nodeRows('reactive', facts), 'call').value, 'no callback');
  assert.equal(rowOf(nodeRows('reactive', [lock, proof, release].reduce((f, e) => mergeFacts(f, e), null)), 'call').value, 'releaseFunds()');
});

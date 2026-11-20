// E1 (audit, M14): the verification the visitor records (DAOEscrow.recordVerification → EscrowVerified) is not drawn as
// a Reactive callback: no reactive → escrow edge, no hash on the Reactive node, and the halo of the compact view and
// of the graph points to DAOEscrow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';
import { toState } from '../apps/web/src/logic/escrow-states.js';
import { edgeValue, mergeFacts, nodeRows } from '../apps/web/src/logic/node-facts.js';
import { walletHereNode } from '../apps/web/src/logic/compact-pane.js';
import { WALLET_ACTIONS as A } from '../apps/web/src/logic/wallet-scripts.js';

const H = (c) => `0x${c.repeat(64)}`;
const ev = (name, txHash, extra = {}) => ({ name, escrowId: '9', txHash, chain: 'sepolia', blockTimestamp: 1, args: {}, ...extra });

test('EscrowVerified moves the halo to DAOEscrow and lights no edge', () => {
  let s = initialState('live');
  s = reducer(s, { type: 'event', event: ev('FundsLocked', H('1'), { args: { amount: '1000000' } }), now: 0 });
  s = reducer(s, { type: 'tick', now: 10_000 });
  s = reducer(s, { type: 'event', event: ev('MilestoneVerified', H('2')), now: 10_000 });
  s = reducer(s, { type: 'tick', now: 20_000 });
  s = reducer(s, { type: 'event', event: ev('EscrowVerified', H('3')), now: 20_000 });
  assert.equal(s.here, 'escrow');
  assert.equal(s.edges.find((e) => e.id === 'reactive-escrow').data.active, false);
  assert.equal(s.escrows['9'].state, toState('VERIFIED'));
});

test('node facts: the recorded verification is DAOEscrow\'s, never the Reactive contract\'s', () => {
  let facts = null;
  for (const e of [ev('FundsLocked', H('1')), ev('MilestoneVerified', H('2')), ev('EscrowVerified', H('3'))]) facts = mergeFacts(facts, e);
  const flat = (rows) => JSON.stringify(rows);
  assert.doesNotMatch(flat(nodeRows('reactive', facts)), new RegExp(H('3').slice(2, 10)));
  assert.equal(edgeValue('reactive-escrow', facts), null, 'no callback label before a release');
  assert.equal(edgeValue('reactive-escrow', mergeFacts(facts, ev('FundsReleased', H('4')))), 'callback\nreleaseFunds()');
});

test('compact view: the RECORD action points to DAOEscrow', () => {
  assert.ok(A.RECORD, 'RECORD action exists');
  assert.equal(walletHereNode({ step: A.RECORD, closed: false, busy: null }), 'escrow');
  assert.equal(walletHereNode({ step: A.CLAIM, closed: false, busy: null }), 'escrow');
  assert.equal(walletHereNode({ step: A.SUBMIT, closed: false, busy: null }), 'verifier');
});

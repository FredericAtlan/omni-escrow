// Cockpit reducer: state transitions, animation queue, referential stability.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';
import { DEFAULT_DURATION } from '../apps/web/src/logic/animation.js';
import { STATE, stateLabel, toState } from '../apps/web/src/logic/escrow-states.js';
import { EVENT_HERE, EVENT_TO_EDGES } from '../apps/web/src/logic/graph-model.js';
import { fixtureToEvents } from '../apps/web/src/logic/sources/sim-source.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';

const fixture = JSON.parse(readFileSync(join(ROOT, 'packages', 'subgraph', 'mock', 'fixtures', 'local-sim.json'), 'utf8'));
const hash = (n) => `0x${n.toString(16).padStart(64, '0')}`;

function feed(events, state = initialState('sim'), start = 0, step = 10_000) {
  return events.reduce((s, event, i) => reducer(s, { type: 'event', event, now: start + i * step }), state);
}

test('escrow-states: ABI codes 1 LOCKED, 4 VERIFIED, 2 RELEASED, 3 REFUNDED and normalisation', () => {
  assert.deepEqual({ ...STATE }, { LOCKED: 1, RELEASED: 2, REFUNDED: 3, VERIFIED: 4 });
  assert.equal(toState('LOCKED'), 1);
  assert.equal(toState('verified'), 4);
  assert.equal(toState('2'), 2);
  assert.equal(toState(3), 3);
  assert.equal(toState(0), null);
  assert.equal(toState('NONE'), null);
  assert.equal(toState('PAID'), null);
  assert.equal(toState(undefined), null);
  assert.equal(stateLabel(STATE.RELEASED), 'Released (RELEASED)');
  assert.equal(stateLabel(99), '—');
});

test('local-sim.json fixture sequence: escrow 1 LOCKED (1) → VERIFIED (4) → RELEASED (2)', () => {
  const events = fixtureToEvents(fixture, { escrowIds: ['1'] });
  assert.deepEqual(events.map((e) => e.name), ['FundsLocked', 'MilestoneVerified', 'FundsReleased']);
  const seen = [];
  let s = initialState('sim');
  for (const [i, event] of events.entries()) {
    s = reducer(s, { type: 'event', event, now: i * 10_000 });
    seen.push(s.escrows['1'].state);
  }
  assert.deepEqual(seen, [1, 4, 2]);
  assert.equal(s.nodes.find((n) => n.id === 'escrow').data.state, 2);
});

test('full fixture: final states of each escrow (refunds, fallback claim, extensions)', () => {
  const s = feed(fixtureToEvents(fixture));
  const finals = Object.fromEntries(Object.entries(s.escrows).map(([id, e]) => [id, e.state]));
  assert.deepEqual(finals, { 1: 2, 2: 3, 3: 4, 4: 1, 5: 2, 6: 2, 7: 1, 8: 3 });
  assert.equal(s.log.length, fixtureToEvents(fixture).length);
  assert.ok(s.log.every((entry) => entry.outcome !== 'rejected'));
});

test('refund sequence: LOCKED → REFUNDED (3)', () => {
  const s = feed(fixtureToEvents(fixture, { escrowIds: ['2'] }));
  assert.equal(s.escrows['2'].state, STATE.REFUNDED);
});

test('release after REFUNDED: logged, state unchanged, no animation', () => {
  let s = feed(fixtureToEvents(fixture, { escrowIds: ['2'] }));
  const late = makeEvent({ name: 'FundsReleased', escrowId: '2', txHash: hash(0xdead02), blockTimestamp: 1700009999, args: {} });
  const before = s;
  s = reducer(s, { type: 'event', event: late, now: 1_000_000 });
  assert.equal(s.escrows['2'].state, STATE.REFUNDED);
  assert.equal(s.escrows, before.escrows);
  assert.equal(s.log.length, before.log.length + 1);
  assert.equal(s.log.at(-1).id, late.id);
  assert.equal(s.log.at(-1).outcome, 'rejected');
  assert.equal(s.activeAnimations, before.activeAnimations);
  assert.equal(s.edges, before.edges);
});

test('refund after RELEASED: logged, state unchanged', () => {
  let s = feed(fixtureToEvents(fixture, { escrowIds: ['1'] }));
  const late = makeEvent({ name: 'FundsRefunded', escrowId: '1', txHash: hash(0xdead01), blockTimestamp: 1700009999, args: {} });
  const logLength = s.log.length;
  s = reducer(s, { type: 'event', event: late, now: 1_000_000 });
  assert.equal(s.escrows['1'].state, STATE.RELEASED);
  assert.equal(s.log.length, logLength + 1);
  assert.equal(s.log.at(-1).outcome, 'rejected');
});

test('the same event (same id) is applied only once; a non-animated event is ignored', () => {
  const [lock] = fixtureToEvents(fixture, { escrowIds: ['1'] });
  const s1 = reducer(initialState('sim'), { type: 'event', event: lock, now: 0 });
  assert.equal(reducer(s1, { type: 'event', event: lock, now: 5 }), s1);
  const other = { ...lock, id: 'x', name: 'MilestoneRegistered' };
  assert.equal(reducer(s1, { type: 'event', event: other, now: 5 }), s1);
  // CallbackSkipped (read, never animated): only a followed escrow remembers it; no state change, no animation.
  const skipped = { ...lock, id: 'y', name: 'CallbackSkipped' };
  const s2 = reducer(s1, { type: 'event', event: skipped, now: 5 });
  assert.equal(s2.escrows['1'].state, s1.escrows['1'].state);
  assert.equal(s2.escrows['1'].lastEvent, s1.escrows['1'].lastEvent);
  assert.ok(s2.escrows['1'].facts.events.includes('CallbackSkipped'));
  assert.deepEqual(s2.activeAnimations, s1.activeAnimations.filter((a) => a.startedAt + a.duration > 5));
  assert.equal(reducer(s2, { type: 'event', event: skipped, now: 6 }), s2, 'same id: once');
  assert.equal(reducer(s1, { type: 'event', event: { ...skipped, escrowId: '99' }, now: 5 }), s1, 'unfollowed escrow: ignored');
});

test('each applied event animates the planned edges; a tick past the duration removes them', () => {
  for (const event of fixtureToEvents(fixture, { escrowIds: ['5', '6', '7', '8'] })) {
    const base = feed(fixtureToEvents(fixture).filter((e) => e.escrowId === event.escrowId && e !== event && e.blockTimestamp < event.blockTimestamp), initialState('sim'), -1e9, 1);
    const t0 = 50_000;
    const s = reducer(reducer(base, { type: 'tick', now: t0 }), { type: 'event', event, now: t0 });
    const expected = EVENT_TO_EDGES[event.name];
    const added = s.activeAnimations.filter((a) => a.startedAt >= t0);
    if (expected.length === 0) {
      // No edge (EscrowVerified, a call to DAOEscrow): only the halo moves, to DAOEscrow; nothing lit.
      assert.deepEqual(added.map((a) => a.here), [EVENT_HERE[event.name]], event.name);
      assert.equal(s.here, EVENT_HERE[event.name], event.name);
      assert.ok(s.edges.every((e) => !e.data.active), `${event.name}: no edge active`);
      continue;
    }
    assert.deepEqual(added.map((a) => a.edgeId), [...expected], `${event.name}`);
    assert.ok(s.edges.find((e) => e.id === expected[0]).data.active, `${event.name}: edge ${expected[0]} inactive`);
    const end = t0 + expected.length * DEFAULT_DURATION + 1;
    const after = reducer(s, { type: 'tick', now: end });
    assert.equal(after.activeAnimations.length, 0);
    assert.ok(after.edges.every((e) => !e.data.active && !e.animated));
  }
});

test('FundsReleased animates reactive→escrow then escrow→beneficiary (chained)', () => {
  const [lock, proof, release] = fixtureToEvents(fixture, { escrowIds: ['1'] });
  let s = feed([lock, proof], initialState('sim'), -100_000, 10_000);
  s = reducer(s, { type: 'tick', now: 0 });
  s = reducer(s, { type: 'event', event: release, now: 1000 });
  const active = (st) => st.edges.filter((e) => e.data.active).map((e) => e.id);
  assert.deepEqual(active(s), ['reactive-escrow']);
  s = reducer(s, { type: 'tick', now: 1000 + DEFAULT_DURATION + 10 });
  assert.deepEqual(active(s), ['escrow-beneficiary']);
  assert.ok(s.nodes.find((n) => n.id === 'beneficiary').data.active);
  s = reducer(s, { type: 'tick', now: 1000 + 2 * DEFAULT_DURATION + 10 });
  assert.deepEqual(active(s), []);
});

test('a tick with no change returns the same references (state, nodes, edges)', () => {
  const [lock] = fixtureToEvents(fixture, { escrowIds: ['1'] });
  const idle = initialState('sim');
  assert.equal(reducer(idle, { type: 'tick', now: 123 }), idle);

  const s = reducer(idle, { type: 'event', event: lock, now: 1000 });
  const mid1 = reducer(s, { type: 'tick', now: 1100 });
  const mid2 = reducer(mid1, { type: 'tick', now: 1116 });
  assert.equal(mid1, s, 'animation running, no edge changes');
  assert.equal(mid2.nodes, s.nodes);
  assert.equal(mid2.edges, s.edges);

  const done = reducer(mid2, { type: 'tick', now: 1000 + DEFAULT_DURATION });
  assert.notEqual(done.edges, s.edges);
  const again = reducer(done, { type: 'tick', now: 99_999 });
  assert.equal(again, done);
  assert.equal(again.nodes, done.nodes);
  assert.equal(again.edges, done.edges);
  // Edges not involved keep their reference from one state to the next.
  const untouched = s.edges.find((e) => e.id === 'escrow-dao');
  assert.equal(done.edges.find((e) => e.id === 'escrow-dao'), untouched);
});

test('mode and reset: back to the initial state; unchanged or invalid mode has no effect', () => {
  const s = feed(fixtureToEvents(fixture, { escrowIds: ['1'] }));
  assert.equal(reducer(s, { type: 'mode', mode: 'sim' }), s);
  assert.equal(reducer(s, { type: 'mode', mode: 'mainnet' }), s);
  assert.deepEqual(reducer(s, { type: 'mode', mode: 'live' }), initialState('live'));
  assert.deepEqual(reducer(s, { type: 'reset' }), initialState('sim'));
  assert.equal(reducer(s, { type: 'unknown' }), s);
  assert.equal(reducer(s, null), s);
});

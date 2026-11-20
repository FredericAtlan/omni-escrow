// Subgraph lag (logic/subgraph-lag.js): steps ticked from the direct chain read, faster reads only during an active
// wait of one run, reads stopped once the run is settled, and the Studio quota arithmetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chainOnlyEvents, escrowsSettled, FAST_REREAD_MS, hasChainOnly, isActiveWait, queriesFor, rereadIntervalMs,
  STEADY_REREAD_MS, STUDIO_DAILY_QUOTA,
} from '../apps/web/src/logic/subgraph-lag.js';
import { createLiveSource, DEFAULT_INTERVAL_MS, liveObservations } from '../apps/web/src/logic/sources/live-source.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { scenarioById } from '../apps/web/src/logic/scenarios.js';
import { t } from '../apps/web/src/copy/en.js';

const TX = (n) => `0x${String(n).padStart(64, '0')}`;
const lock = (id, ts = 100) => makeEvent({ name: 'FundsLocked', escrowId: id, txHash: TX(1), blockTimestamp: ts });

test('pace: steady pace equals the live source default; faster pace only during an active wait', () => {
  assert.equal(STEADY_REREAD_MS, DEFAULT_INTERVAL_MS);
  assert.equal(rereadIntervalMs(), STEADY_REREAD_MS);
  assert.equal(rereadIntervalMs({ activeWait: false }), STEADY_REREAD_MS);
  assert.equal(rereadIntervalMs({ activeWait: true }), FAST_REREAD_MS);
  assert.ok(FAST_REREAD_MS < STEADY_REREAD_MS);
});

test('active wait: one run in play, locked, nothing to click, chain or index still to come', () => {
  const base = { inWallet: true, reviewing: false, locked: true, needsYou: false, closed: false, indexing: false };
  assert.equal(isActiveWait(base), true);
  assert.equal(isActiveWait({ ...base, inWallet: false }), false, 'Real run never reads faster');
  assert.equal(isActiveWait({ ...base, reviewing: true }), false, 'a run read again from the list never reads faster');
  assert.equal(isActiveWait({ ...base, locked: false }), false);
  assert.equal(isActiveWait({ ...base, needsYou: true }), false, 'the visitor has a click to do: no wait');
  assert.equal(isActiveWait({ ...base, closed: true }), false, 'closed and indexed: settled');
  assert.equal(isActiveWait({ ...base, closed: true, indexing: true }), true, 'closed on chain, index still to come');
});

test('quota: a typical wallet run fits the Studio quota many times over', () => {
  assert.equal(STUDIO_DAILY_QUOTA, 3000);
  // Active wait of 2 min at 3 s, plus 5 min of steady reads at 10 s: 40 + 30 = 70 queries.
  const run = queriesFor(FAST_REREAD_MS, 2) + queriesFor(STEADY_REREAD_MS, 5);
  assert.equal(run, 70);
  assert.ok(Math.floor(STUDIO_DAILY_QUOTA / run) >= 40, 'at least 40 wallet runs a day');
  assert.equal(queriesFor(0, 5), 0);
});

test('chain read: the close the chain shows is synthesised without hash until the subgraph has it', () => {
  const events = [lock('11')];
  const out = chainOnlyEvents(events, { escrowId: '11', onchain: STATE.RELEASED, verified: true, nowS: 50 });
  assert.deepEqual(out.map((e) => e.name), ['MilestoneVerified', 'FundsReleased']);
  for (const e of out) {
    assert.equal(e.chainOnly, true);
    assert.equal(e.txHash, null);
    assert.equal(e.escrowId, '11');
    assert.ok(e.blockTimestamp > 100, 'after every indexed event, whatever the clock');
  }
  const indexed = [...events, makeEvent({ name: 'MilestoneVerified', escrowId: '11', txHash: TX(2), blockTimestamp: 110 }),
    makeEvent({ name: 'FundsReleased', escrowId: '11', txHash: TX(3), blockTimestamp: 120 })];
  assert.deepEqual(chainOnlyEvents(indexed, { escrowId: '11', onchain: STATE.RELEASED, verified: true, nowS: 200 }), []);
});

test('chain read: refund, lock not indexed yet, skipped names and unknown state', () => {
  assert.deepEqual(chainOnlyEvents([], { escrowId: '4', onchain: STATE.REFUNDED, nowS: 10 }).map((e) => e.name), ['FundsLocked', 'FundsRefunded']);
  assert.deepEqual(chainOnlyEvents([lock('4')], { escrowId: '4', onchain: STATE.REFUNDED, nowS: 10, skip: ['FundsRefunded'] }), []);
  assert.deepEqual(chainOnlyEvents([lock('4')], { escrowId: '4', onchain: null, nowS: 10 }), []);
  assert.deepEqual(chainOnlyEvents([lock('4')], { escrowId: null, onchain: STATE.RELEASED, nowS: 10 }), []);
  // Another escrow's indexed close does not hide this one's.
  const other = makeEvent({ name: 'FundsRefunded', escrowId: '5', txHash: TX(9), blockTimestamp: 120 });
  assert.deepEqual(chainOnlyEvents([lock('4'), other], { escrowId: '4', onchain: STATE.REFUNDED, nowS: 10 }).map((e) => e.name), ['FundsRefunded']);
});

test('steps: S1 is ticked from the chain read, flagged chain-only, with no proof link', () => {
  const s1 = scenarioById('S1');
  const events = [lock('11')];
  const all = [...events, ...chainOnlyEvents(events, { escrowId: '11', onchain: STATE.RELEASED, verified: true, nowS: 500 })];
  const live = liveObservations(s1, all, { indexed: true });
  const [locked, verified, released] = s1.steps.map((s) => live.observations[s.id]);
  assert.equal(locked.chainOnly, undefined, 'the indexed lock keeps its hash');
  assert.equal(verified.chainOnly, true);
  assert.equal(released.event, 'FundsReleased');
  assert.equal(released.chainOnly, true);
  assert.equal(released.txHash, null);
  assert.equal(hasChainOnly(live.observations), true);
  assert.equal(hasChainOnly(liveObservations(s1, events, { indexed: true }).observations), false);
});

test('settled: reads stop once every escrow is closed in the index (never on a chain-only close)', () => {
  const r7 = makeEvent({ name: 'FundsReleased', escrowId: '7', txHash: TX(3), blockTimestamp: 120 });
  const f8 = makeEvent({ name: 'FundsRefunded', escrowId: '8', txHash: TX(4), blockTimestamp: 130 });
  assert.equal(escrowsSettled([lock('7'), r7], ['7']), true);
  assert.equal(escrowsSettled([lock('7'), r7], ['7', '8']), false);
  assert.equal(escrowsSettled([lock('7'), r7, f8], ['7', '8']), true);
  assert.equal(escrowsSettled([], []), false);
  const chainOnly = chainOnlyEvents([lock('9')], { escrowId: '9', onchain: STATE.RELEASED, nowS: 1 });
  assert.equal(escrowsSettled([lock('9'), ...chainOnly], ['9']), false);
});

test('copy: the message of a step confirmed on-chain and still indexing', () => {
  assert.equal(t('live.chainAhead'), 'Confirmed on-chain, details still indexing');
  assert.match(t('step.chainOnly'), /still indexing/);
});

/** Fake scheduler: keeps the requested delays and the pending jobs. */
function fakeScheduler() {
  const jobs = [];
  const schedule = (fn, ms) => {
    const job = { fn, ms, cancelled: false };
    jobs.push(job);
    return () => { job.cancelled = true; };
  };
  return { schedule, jobs, pending: () => jobs.filter((j) => !j.cancelled) };
}

test('live source: the pace is read before each read, and reschedule() applies a new one at once', async () => {
  const sched = fakeScheduler();
  let wait = false;
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: { escrows: [] } }) });
  const source = createLiveSource({
    url: 'http://subgraph.invalid/graphql', fetch, schedule: sched.schedule, visibility: null, escrowId: '1',
    intervalMs: () => rereadIntervalMs({ activeWait: wait }),
  });
  await source.start(() => {});
  assert.deepEqual(sched.pending().map((j) => j.ms), [STEADY_REREAD_MS]);
  wait = true;
  source.reschedule();
  assert.deepEqual(sched.pending().map((j) => j.ms), [FAST_REREAD_MS], 'the steady timer is replaced');
  wait = false;
  source.reschedule();
  assert.deepEqual(sched.pending().map((j) => j.ms), [STEADY_REREAD_MS]);
  source.stop();
  assert.deepEqual(sched.pending(), []);
  source.reschedule();
  assert.deepEqual(sched.pending(), [], 'a stopped source never schedules again');
});

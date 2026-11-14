// Subgraph Studio quota (3,000 requests/day): 10 s interval, pause while the page is hidden, 429 message.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLiveSource, DEFAULT_INTERVAL_MS, HTTP_TOO_MANY_REQUESTS, LiveSourceError,
} from '../apps/web/src/logic/sources/live-source.js';
import { unavailableCopy } from '../apps/web/src/logic/live-availability.js';
import { t } from '../apps/web/src/copy/en.js';

const TEST_URL = 'http://subgraph.invalid/graphql';
const EMPTY = { data: { escrows: [] } };

/** Fake scheduler: keeps the requested delays and the pending jobs. */
function fakeScheduler() {
  const jobs = [];
  const schedule = (fn, ms) => {
    const job = { fn, ms, cancelled: false };
    jobs.push(job);
    return () => { job.cancelled = true; };
  };
  const pending = () => jobs.filter((j) => !j.cancelled && !j.done);
  async function runNext() {
    const job = pending()[0];
    assert.ok(job, 'a scheduled job expected');
    job.done = true;
    await job.fn();
  }
  return { schedule, jobs, pending, runNext };
}

/** Fake document: hidden + visibilitychange listeners. */
function fakeDocument(hidden = false) {
  const listeners = new Set();
  return {
    hidden,
    addEventListener(type, fn) { if (type === 'visibilitychange') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'visibilitychange') listeners.delete(fn); },
    listeners,
    async set(value) {
      this.hidden = value;
      for (const fn of [...listeners]) fn();
      await new Promise((r) => setImmediate(r));
    },
  };
}

function countingFetch() {
  const f = async () => { f.calls += 1; return { ok: true, status: 200, json: async () => EMPTY }; };
  f.calls = 0;
  return f;
}

test('quota: default interval of 10 s (at most 360 requests per hour and per visible tab)', async () => {
  assert.equal(DEFAULT_INTERVAL_MS, 10_000);
  assert.ok((3600_000 / DEFAULT_INTERVAL_MS) * 8 <= 3000, '8 h of visible tab fit in the daily quota');
  const sched = fakeScheduler();
  const source = createLiveSource({ url: TEST_URL, fetch: countingFetch(), schedule: sched.schedule, visibility: null });
  await source.start(() => {});
  assert.deepEqual(sched.jobs.map((j) => j.ms), [10_000]);
  source.stop();
});

test('quota: hidden page: no read, no timer; resumes on visibility; listener removed on stop', async () => {
  const doc = fakeDocument(false);
  const sched = fakeScheduler();
  const fetchFn = countingFetch();
  const source = createLiveSource({ url: TEST_URL, fetch: fetchFn, schedule: sched.schedule, visibility: doc });
  assert.equal(doc.listeners.size, 0, 'no listener before start');
  await source.start(() => {});
  assert.equal(doc.listeners.size, 1);
  assert.equal(fetchFn.calls, 1);
  assert.equal(sched.pending().length, 1);

  await doc.set(true);
  assert.equal(sched.pending().length, 0, 'timer cancelled when the page is hidden');
  assert.equal(source.isPaused(), true);
  assert.equal(fetchFn.calls, 1);

  await doc.set(false);
  assert.equal(source.isPaused(), false);
  assert.equal(fetchFn.calls, 2, 'one immediate read on resume');
  assert.equal(sched.pending().length, 1, 'polling resumes its pace');

  await sched.runNext();
  assert.equal(fetchFn.calls, 3);

  source.stop();
  assert.equal(doc.listeners.size, 0, 'listener removed on stop');
  assert.equal(sched.pending().length, 0);
  await doc.set(true);
  await doc.set(false);
  assert.equal(fetchFn.calls, 3, 'no more reads after stop');
});

test('quota: start while the page is already hidden: no read before it becomes visible', async () => {
  const doc = fakeDocument(true);
  const sched = fakeScheduler();
  const fetchFn = countingFetch();
  const source = createLiveSource({ url: TEST_URL, fetch: fetchFn, schedule: sched.schedule, visibility: doc });
  await source.start(() => {});
  assert.equal(fetchFn.calls, 0);
  assert.equal(sched.pending().length, 0);
  await doc.set(false);
  assert.equal(fetchFn.calls, 1);
  source.stop();
});

test('quota: page hidden during a read in progress: no timer after the read, a single chain on resume', async () => {
  const doc = fakeDocument(false);
  const sched = fakeScheduler();
  let release;
  let calls = 0;
  const fetchFn = () => { calls += 1; return new Promise((r) => { release = () => r({ ok: true, status: 200, json: async () => EMPTY }); }); };
  const source = createLiveSource({ url: TEST_URL, fetch: fetchFn, schedule: sched.schedule, visibility: doc });
  const started = source.start(() => {});
  await doc.set(true);
  release();
  await started;
  assert.equal(sched.pending().length, 0, 'read finished while hidden: no timer');
  await doc.set(false);
  assert.equal(calls, 2);
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(sched.pending().length, 1, 'a single next read scheduled');
  source.stop();
});

test('quota: outside a browser (no document): polling never pauses', async () => {
  assert.equal(typeof document, 'undefined');
  const sched = fakeScheduler();
  const fetchFn = countingFetch();
  const source = createLiveSource({ url: TEST_URL, fetch: fetchFn, schedule: sched.schedule });
  await source.start(() => {});
  await sched.runNext();
  assert.equal(fetchFn.calls, 2);
  assert.equal(source.isPaused(), false);
  source.stop();
});

test('quota: HTTP 429: same HTTP_ERROR error, clear quota message, shown by the Live unavailable panel', async () => {
  const errors = [];
  const source = createLiveSource({
    url: TEST_URL, fetch: async () => ({ ok: false, status: 429, json: async () => ({}) }), schedule: () => () => {}, visibility: null,
  });
  await source.start(() => {}, (err) => errors.push(err));
  source.stop();
  assert.equal(HTTP_TOO_MANY_REQUESTS, 429);
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof LiveSourceError);
  assert.equal(errors[0].code, 'HTTP_ERROR');
  assert.equal(errors[0].status, 429);
  assert.equal(errors[0].message, 'Live data quota reached for today (subgraph), use Simulate');
  assert.equal(errors[0].message, t('live.error.quota'));
  assert.equal(unavailableCopy({ reason: 'network' }, errors[0]).detail, t('live.error.quota'));
  // Other statuses keep the generic message.
  assert.equal(unavailableCopy({ reason: 'network' }, { status: 502 }).detail, t('live.error.http', { status: 502 }));
});

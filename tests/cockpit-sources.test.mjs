// Simulate (no network) and Live (simulated fetch) sources emit the same event type.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { handleGraphQLRequest } from '../packages/subgraph/mock/server.mjs';
import { createSimSource, fixtureToEvents } from '../apps/web/src/logic/sources/sim-source.js';
import {
  createLiveSource, escrowToEvents, LiveSourceError, MISSING_SUBGRAPH_URL, normalizeResponse,
} from '../apps/web/src/logic/sources/live-source.js';
import { EVENT_KEYS } from '../apps/web/src/logic/sources/event.js';
import { COCKPIT_QUERY, DEADLINE_EXTENSION_FIELDS, ESCROW_FIELDS } from '../apps/web/src/logic/queries.js';

const fixture = JSON.parse(readFileSync(join(ROOT, 'packages', 'subgraph', 'mock', 'fixtures', 'local-sim.json'), 'utf8'));
const schemaText = readFileSync(join(ROOT, 'packages', 'subgraph', 'schema.graphql'), 'utf8');
// Test URL (never a real subgraph URL); the simulated fetch never leaves the process.
const TEST_URL = 'http://subgraph.invalid/graphql';

/** Fake scheduler: queue run on demand, virtual clock. */
function fakeScheduler() {
  let now = 0;
  let queue = [];
  let seq = 0;
  const schedule = (fn, ms) => {
    const job = { fn, at: now + ms, seq: seq++, cancelled: false };
    queue.push(job);
    return () => { job.cancelled = true; };
  };
  async function runAll(limit = 10_000) {
    for (let i = 0; i < limit; i += 1) {
      queue = queue.filter((j) => !j.cancelled).sort((a, b) => a.at - b.at || a.seq - b.seq);
      const job = queue.shift();
      if (!job) return;
      now = job.at;
      await job.fn();
    }
  }
  return { schedule, clock: () => now, runAll, pending: () => queue.filter((j) => !j.cancelled).length };
}

/** Simulated fetch: runs the query against the GraphQL mock typed by schema.graphql (no socket). */
function mockFetch(calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const payload = await handleGraphQLRequest(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => payload };
  };
}

function schemaFields(typeName) {
  const m = new RegExp(`type ${typeName} @entity[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(schemaText);
  assert.ok(m, `type ${typeName} missing from schema.graphql`);
  return new Set([...m[1].matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/gm)].map((x) => x[1]));
}

async function collectSim() {
  const sched = fakeScheduler();
  const got = [];
  const source = createSimSource({ fixture, clock: sched.clock, schedule: sched.schedule, stepMs: 500 });
  source.start((event, now) => got.push({ event, now }));
  await sched.runAll();
  return got;
}

async function collectLive() {
  const calls = [];
  const got = [];
  const errors = [];
  const sched = fakeScheduler();
  const source = createLiveSource({ url: TEST_URL, fetch: mockFetch(calls), intervalMs: 3000, schedule: sched.schedule, clock: sched.clock, follow: 'all' });
  await source.start((event) => got.push(event), (err) => errors.push(err));
  source.stop();
  return { calls, got, errors };
}

test('Simulate: no network call (spied fetch), every animated event of the fixture replayed', async () => {
  const original = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network forbidden in simulation'); };
  try {
    const got = await collectSim();
    assert.equal(fetchCalls, 0);
    assert.equal(got.length, fixtureToEvents(fixture).length);
    assert.ok(got.length >= 20);
    assert.deepEqual(got.map((g) => g.now), got.map((_, i) => i * 500), 'replay paced by the injected clock');
    const names = new Set(got.map((g) => g.event.name));
    for (const n of ['FundsLocked', 'MilestoneVerified', 'EscrowVerified', 'FundsReleased', 'FundsRefunded', 'FallbackClaimed', 'DeadlineExtended']) {
      assert.ok(names.has(n), `${n} missing from the replay`);
    }
    assert.ok(!names.has('MilestoneRegistered') && !names.has('CallbackSkipped'));
  } finally {
    globalThis.fetch = original;
  }
});

test('Simulate: stop() interrupts the replay; transitions filter', async () => {
  const sched = fakeScheduler();
  const got = [];
  const source = createSimSource({ fixture, clock: sched.clock, schedule: sched.schedule, transitions: ['FundsRefunded'] });
  source.start((event) => { got.push(event); source.stop(); });
  await sched.runAll();
  assert.equal(got.length, 1);
  assert.equal(got[0].name, 'FundsRefunded');
  assert.equal(source.isRunning(), false);
  assert.throws(() => createSimSource({ fixture, clock: sched.clock }), TypeError);
});

test('Simulate and Live emit the same event type (same keys, same types, same ids)', async () => {
  const sim = (await collectSim()).map((g) => g.event);
  const { got: live, errors } = await collectLive();
  assert.deepEqual(errors, []);
  assert.ok(live.length > 0);
  const shape = (e) => Object.keys(e).sort().map((k) => `${k}:${e[k] === null ? 'null' : typeof e[k]}`).join(',');
  for (const e of [...sim, ...live]) {
    assert.deepEqual(Object.keys(e).sort(), [...EVENT_KEYS].sort());
    assert.equal(typeof e.id, 'string');
    assert.equal(typeof e.escrowId, 'string');
    assert.equal(typeof e.blockTimestamp, 'number');
    assert.ok(['sepolia', 'lasna'].includes(e.chain));
    assert.ok(['DAOEscrow', 'ProofVerifier'].includes(e.contract));
    assert.match(e.txHash, /^0x[0-9a-f]{64}$/);
  }
  assert.equal(new Set(sim.map(shape)).size, 1);
  assert.deepEqual(new Set(live.map(shape)), new Set(sim.map(shape)));
  // Same local loop seen by both sources: same events (hash, name, escrow). Live also reads the callbacks the escrow
  // skipped (CallbackSkipped, never animated, so Simulate leaves them out): exactly those of the fixture, no other.
  const skipped = live.filter((e) => e.name === 'CallbackSkipped');
  assert.ok(skipped.length > 0);
  assert.deepEqual(skipped.map((e) => `${e.txHash}-${e.escrowId}`).sort(),
    fixture.events.filter((e) => e.event === 'CallbackSkipped').map((e) => `${e.txHash.toLowerCase()}-${e.args.escrowId}`).sort());
  assert.deepEqual(live.filter((e) => e.name !== 'CallbackSkipped').map((e) => e.id).sort(), sim.map((e) => e.id).sort());
});

test('Live without URL: MISSING_SUBGRAPH_URL error, no fetch call', async () => {
  for (const url of [undefined, null, '']) {
    let fetchCalls = 0;
    const errors = [];
    const source = createLiveSource({ url, fetch: async () => { fetchCalls += 1; }, schedule: () => () => {} });
    const returned = await source.start(() => assert.fail('no event expected'), (err) => errors.push(err));
    assert.equal(fetchCalls, 0);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof LiveSourceError);
    assert.equal(errors[0].code, MISSING_SUBGRAPH_URL);
    assert.equal(returned.code, 'MISSING_SUBGRAPH_URL');
    assert.equal(source.isRunning(), false);
  }
});

test('Live with a test URL: sends the queries.js query as POST and normalises the response', async () => {
  const { calls, got } = await collectLive();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, TEST_URL);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { query: COCKPIT_QUERY });
  const escrow6 = got.filter((e) => e.escrowId === '6').map((e) => e.name);
  assert.deepEqual(escrow6, ['FundsLocked', 'MilestoneVerified', 'EscrowVerified', 'FundsReleased', 'FallbackClaimed']);
  const escrow7 = got.filter((e) => e.escrowId === '7').map((e) => e.name);
  assert.deepEqual(escrow7, ['FundsLocked', 'DeadlineExtended', 'DeadlineExtended']);
});

test('entities and fields of the query present in packages/subgraph/schema.graphql; query accepted by the mock', async () => {
  const escrow = schemaFields('Escrow');
  for (const f of ESCROW_FIELDS) assert.ok(escrow.has(f), `Escrow.${f} missing from the schema`);
  assert.ok(escrow.has('deadlineExtensions'));
  const ext = schemaFields('DeadlineExtension');
  for (const f of DEADLINE_EXTENSION_FIELDS) assert.ok(ext.has(f), `DeadlineExtension.${f} missing from the schema`);
  assert.match(COCKPIT_QUERY, /^\{ escrows\(/);
  const res = await handleGraphQLRequest({ query: COCKPIT_QUERY });
  assert.equal(res.errors, undefined, JSON.stringify(res.errors));
  assert.ok(res.data.escrows.length >= 8);
});

test('Live: polling without duplicates, follows the latest escrow, stop() cancels the next call', async () => {
  const calls = [];
  const got = [];
  const sched = fakeScheduler();
  const source = createLiveSource({ url: TEST_URL, fetch: mockFetch(calls), intervalMs: 3000, schedule: sched.schedule, clock: sched.clock });
  await source.start((event) => got.push(event));
  const first = got.length;
  assert.ok(first > 0);
  assert.equal(new Set(got.map((e) => e.escrowId)).size, 1, 'follow latest: a single followed escrow');
  assert.equal(sched.pending(), 1);
  await sched.runAll(1);
  assert.equal(calls.length, 2);
  assert.equal(got.length, first, 'no event emitted again');
  source.stop();
  assert.equal(sched.pending(), 0);
});

test('Live: GraphQL, HTTP and network errors raised as LiveSourceError', async () => {
  const cases = [
    [async () => ({ ok: true, json: async () => ({ errors: [{ message: 'boom' }] }) }), 'GRAPHQL_ERROR'],
    [async () => ({ ok: false, status: 502, json: async () => ({}) }), 'HTTP_ERROR'],
    [async () => { throw new Error('offline'); }, 'NETWORK_ERROR'],
    [async () => ({ ok: true, json: async () => ({ data: {} }) }), 'BAD_RESPONSE'],
  ];
  for (const [fetchFn, code] of cases) {
    const errors = [];
    const source = createLiveSource({ url: TEST_URL, fetch: fetchFn, schedule: () => () => {} });
    await source.start(() => {}, (err) => errors.push(err));
    source.stop();
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, code);
  }
  assert.deepEqual(escrowToEvents(null), []);
  assert.throws(() => normalizeResponse(null), LiveSourceError);
});

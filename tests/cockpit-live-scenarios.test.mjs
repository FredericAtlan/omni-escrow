// Run live per scenario: each scenario reads ITS testnet escrow (config/live-scenarios.json);
// a scenario without a mapping shows "Not run on testnet yet", never another escrow.
// Mapping between the scenario definitions and the code ids (apps/web/src/logic/scenarios.js):
// S1 = 'S1' (reactive success, escrow 1), S2 = 'S2' (CRON refund, escrow 2), S3 = 'S3' (forged proof, no testnet
// escrow).
import test from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../apps/web/src/copy/en.js';
import { buildRows, LIVE_STATUS } from '../apps/web/src/logic/comparison.js';
import { getLiveAvailability, NOT_RUN_ON_TESTNET, scenarioLiveAvailability } from '../apps/web/src/logic/live-availability.js';
import { filterEventsByEscrow, normalizeEscrowId, resolveLiveEscrow } from '../apps/web/src/logic/live-scenarios.js';
import { cockpitQuery } from '../apps/web/src/logic/queries.js';
import { PLAN_IDS, SCENARIO_IDS, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { STREAM_PLAN_P4 as STREAM_PLAN } from '../apps/web/src/logic/stream-plan.js';
import { createLiveSource, normalizeResponse } from '../apps/web/src/logic/sources/live-source.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';
import { countingFetch, MAPPING, proofEntries, read, RESPONSE, runLive, S1_ID, S2_ID, TEST_URL } from './cockpit-live-helpers.mjs';

test('config/live-scenarios.json: S1 → 1 and S2 → 2 (proof run), the others in the { escrows, until } format of the live script', () => {
  assert.equal(String(MAPPING.S1), S1_ID);
  assert.equal(String(MAPPING.S2), S2_ID);
  for (const [id, v] of Object.entries(MAPPING)) {
    if (id === 'S1' || id === 'S2') continue;
    // The stream plan P4 points to its recorded run ({ title, run: 'P4R' }): tests/p4-cockpit.test.mjs.
    if (id === 'P4') {
      assert.deepEqual(v, { title: 'I buy the kit and hire the trades', run: 'P4R' });
      continue;
    }
    // Plans (kind 'plan', P1) use { escrowIds: [...] }: checked in tests/cockpit-live-plan.test.mjs.
    if (PLAN_IDS.includes(id)) {
      assert.deepEqual(Object.keys(v), ['escrowIds'], `${id}: plan entry { escrowIds }`);
      continue;
    }
    const keys = Object.keys(v).sort();
    // E1 and E4 are played on their dedicated stack (stack field, logic/stacks.js).
    if (id === 'E1' || id === 'E4') assert.deepEqual(keys, ['escrows', 'stack', 'until'], `${id}: fields escrows, stack and until`);
    else assert.deepEqual(keys, ['escrows', 'until'], `${id}: fields escrows and until`);
    assert.ok(v.escrows.length > 0 && v.escrows.every((e) => Number.isSafeInteger(e) && e > 0), `${id}: integer escrowIds`);
    assert.ok(Number.isSafeInteger(v.until) && v.until > 0, `${id}: until in seconds`);
    assert.equal(resolveLiveEscrow(id, MAPPING).status, 'mapped', `${id} resolved`);
  }
});

test('each declared escrow appears in deployments/testnet.json (proofs or liveScenarios, read-only)', () => {
  const declared = new Set(proofEntries().map(([, v]) => String(v.escrowId)));
  assert.ok(declared.size > 0, 'proofs section with escrowId');
  const main = JSON.parse(read('deployments', 'testnet.json'));
  for (const run of Object.values(main.liveScenarios ?? {})) {
    for (const e of run.escrowIds ?? [run.escrowId]) declared.add(String(e));
  }
  // Dedicated stacks (E1, E4): their runs live in their deployment file; the card points to the raw id of the
  // stack ("stack"), offset only on the subgraph side. A stack id is looked up in ITS stack, never in the main one.
  const byStack = {};
  for (const [name, { deployment }] of Object.entries(main.subgraph.stacks ?? {})) {
    // v3 (phase 2): an offset only, no deployment file of its own — the live registry above is that stack.
    if (!deployment) continue;
    const dep = JSON.parse(read(...deployment.split('/')));
    byStack[name] = new Set();
    for (const run of Object.values(dep.liveScenarios ?? {})) {
      for (const e of run.escrowIds ?? [run.escrowId]) byStack[name].add(String(e));
    }
  }
  for (const [id, v] of Object.entries(MAPPING)) {
    if (id === 'P4') continue; // stream plan: no escrow list, its run is liveScenarios.P4R
    const stack = typeof v === 'object' ? v.stack : undefined;
    if (stack) assert.ok(byStack[stack], `${id}: stack ${stack} missing from subgraph.stacks`);
    const pool = stack ? byStack[stack] : declared;
    // A plan entry lists its escrows in escrowIds (empty until the maintainer runs it on testnet).
    const list = typeof v !== 'object' ? [v] : PLAN_IDS.includes(id) ? v.escrowIds : v.escrows;
    for (const escrowId of list) {
      assert.ok(pool.has(String(escrowId)), `${id} → ${escrowId} missing from ${stack ? `stack ${stack}` : 'proofs and liveScenarios'}`);
    }
  }
});

test('each key is a scenario id or a plan id exported by scenarios.js', () => {
  for (const id of Object.keys(MAPPING)) assert.ok(SCENARIO_IDS.includes(id) || PLAN_IDS.includes(id) || id === STREAM_PLAN.id, `${id} is not a catalog scenario or plan`);
});

test('the configuration contains no URL, hash or key', () => {
  const text = read('config', 'live-scenarios.json');
  assert.doesNotMatch(text, /https?:\/\//i, 'no URL');
  assert.doesNotMatch(text, /0x[0-9a-f]{6,}/i, 'no hash or address');
  assert.doesNotMatch(text, /[0-9a-f]{32,}/i, 'no key-like string');
  assert.doesNotMatch(text, /key|secret|token|url/i, 'no key or URL field');
});

for (const [id, escrowId] of [['S1', S1_ID], ['S2', S2_ID]]) {
  test(`${id} in Run live: only the events of escrow ${escrowId} (response containing 1 and 2)`, async () => {
    const all = normalizeResponse(RESPONSE, { follow: 'all' });
    assert.deepEqual([...new Set(all.map((e) => e.escrowId))].sort(), [S1_ID, S2_ID].sort(), 'the simulated response does contain both escrows');
    const run = await runLive(id);
    assert.deepEqual({ ...run.plan, escrowIds: [...run.plan.escrowIds] }, { status: 'mapped', escrowId, escrowIds: [escrowId], until: null });
    assert.equal(run.errors.length, 0);
    assert.equal(run.calls.length, 1, 'one subgraph read');
    assert.match(run.calls[0].body.query, new RegExp(`where: \\{ id: "${escrowId}" \\}`), 'query restricted to the escrow');
    assert.ok(run.events.length > 0, 'at least one event');
    run.events.forEach((ev, i) => assert.equal(ev.escrowId, escrowId, `event ${i} (${ev.name}): escrow ${ev.escrowId}`));
    for (const row of run.rows) if (row.actualObs) assert.equal(row.actualObs.escrowId, escrowId, `${row.stepId}`);
  });
}

test('the client filter stays the guarantee: even if the subgraph ignores the where, S1 only sees escrow 1', async () => {
  const { fetch } = countingFetch(RESPONSE); // returns 1 and 2 whatever the query
  const got = [];
  const source = createLiveSource({ url: TEST_URL, fetch, schedule: () => () => {}, escrowId: S1_ID });
  await source.start((ev) => got.push(ev));
  assert.ok(got.length >= 3);
  assert.deepEqual([...new Set(got.map((e) => e.escrowId))], [S1_ID]);
  assert.deepEqual(got.map((e) => e.name), ['FundsLocked', 'MilestoneVerified', 'FundsReleased']);
});

// Frozen mapping table for the "not-run" tests: the real file grows as the scenarios are played.
const PROOF_RUN_ONLY = Object.freeze({ S1: 1, S2: 2 });

test('S3 without a mapping: not-run status, fetch never called, "Not run on testnet yet" label', async () => {
  assert.equal(t('live.notRunOnTestnet'), 'Not run on testnet yet');
  assert.deepEqual(resolveLiveEscrow('S3', PROOF_RUN_ONLY), { status: 'not-run' });
  const run = await runLive('S3', RESPONSE, PROOF_RUN_ONLY);
  assert.equal(run.plan.status, 'not-run');
  assert.equal(run.calls.length, 0, 'fetch counter at 0');
  assert.deepEqual(run.result, { status: 'not-run', events: [] });
  assert.equal(run.source.status, 'not-run');
  assert.equal(run.events.length, 0, 'no event of another escrow');
  for (const row of run.view) {
    assert.equal(row.notRun, true);
    assert.equal(row.notRunLabel, 'Not run on testnet yet');
    assert.equal(row.actual, null);
    assert.equal(row.proof, null);
  }
  for (const row of run.rows) assert.equal(row.actual.label, t('live.notRunOnTestnet'));
});

test('createLiveSource({ escrowId: null }): not-run without a call, even with a URL and a fetch', async () => {
  const { fetch, calls } = countingFetch(RESPONSE);
  const source = createLiveSource({ url: TEST_URL, fetch, schedule: () => () => {}, escrowId: null });
  const got = [];
  assert.deepEqual(await source.start((ev) => got.push(ev)), { status: 'not-run', events: [] });
  assert.equal(calls.length, 0);
  assert.equal(got.length, 0);
});

test('"not run on testnet" is distinct from "Live is unavailable"', () => {
  const ok = getLiveAvailability({ VITE_SUBGRAPH_URL: TEST_URL });
  const notRun = scenarioLiveAvailability(resolveLiveEscrow('S3', PROOF_RUN_ONLY), ok);
  assert.equal(notRun.reason, NOT_RUN_ON_TESTNET);
  assert.equal(notRun.label, 'Not run on testnet yet');
  assert.notEqual(notRun.label, t('live.unavailable.title'));
  const mapped = scenarioLiveAvailability(resolveLiveEscrow('S1', MAPPING), ok);
  assert.deepEqual({ ...mapped }, { available: true, reason: null, label: null });
  const noUrl = scenarioLiveAvailability(resolveLiveEscrow('S1', MAPPING), getLiveAvailability({}));
  assert.equal(noUrl.reason, 'no_url');
});

test('not-run row: the status never becomes Matched and the Actual takes no live observation', () => {
  const run = { ran: true, indexed: true, observations: { 'S3.lock': { event: 'FundsLocked', state: 1, escrowId: '1' } } };
  const rows = buildRows(scenarioById('S3'), { mode: 'live', live: run, liveStatus: LIVE_STATUS.DONE, notRunOnTestnet: true });
  for (const r of rows) {
    assert.equal(r.actualObs, null);
    assert.equal(r.status, 'not_run');
  }
});

test('normalizeEscrowId: same value for "1", 1, 1n and "0x1"', () => {
  for (const v of ['1', 1, 1n, '0x1', ' 1 ', '01']) assert.equal(normalizeEscrowId(v), '1', String(v));
  assert.equal(normalizeEscrowId('0xa'), '10');
  assert.equal(normalizeEscrowId(12n), '12');
  for (const bad of ['', 'x', '-1', 1.5, -1, null, undefined, {}]) assert.throws(() => normalizeEscrowId(bad), TypeError);
});

test('filterEventsByEscrow is not fooled by a prefix: escrow 1 catches neither 10 nor 12', () => {
  // Hashes built at run time (no 64-character value written in the source).
  const hash = (n) => `0x${n.toString(16).padStart(64, '0')}`;
  const events = [
    makeEvent({ name: 'FundsLocked', escrowId: '1', txHash: hash(1), blockTimestamp: 1 }),
    makeEvent({ name: 'FundsLocked', escrowId: '10', txHash: hash(2), blockTimestamp: 2 }),
    makeEvent({ name: 'FundsLocked', escrowId: '12', txHash: hash(3), blockTimestamp: 3 }),
    makeEvent({ name: 'FundsLocked', escrowId: '2', txHash: hash(4), blockTimestamp: 4 }),
    { ...makeEvent({ name: 'FundsReleased', escrowId: '1', txHash: hash(5), blockTimestamp: 5 }), escrowId: '0x1' },
    makeEvent({ name: 'FundsLocked', escrowId: '21', txHash: hash(6), blockTimestamp: 6 }),
  ];
  const one = filterEventsByEscrow(events, 1);
  assert.deepEqual(one.map((e) => e.txHash), [hash(1), hash(5)]);
  assert.deepEqual(filterEventsByEscrow(events, '10').map((e) => e.escrowId), ['10']);
  assert.deepEqual(filterEventsByEscrow(events, 2n).map((e) => e.escrowId), ['2']);
  assert.deepEqual(filterEventsByEscrow(events, 'nope'), []);
  assert.equal(events.length, 6, 'pure function: input intact');
});

test('the query only adds a where for a decimal id (deployed schema: Escrow.id = decimal escrowId)', () => {
  assert.match(cockpitQuery(20, { escrowId: '1' }), /where: \{ id: "1" \}/);
  assert.doesNotMatch(cockpitQuery(20), /where/);
  assert.doesNotMatch(cockpitQuery(20, { escrowId: '1" } evil' }), /evil/);
  assert.match(read('packages', 'subgraph', 'src', 'escrow-entity.ts'), /escrowId\.toString\(\)/);
});

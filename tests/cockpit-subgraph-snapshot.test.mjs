// Real run fallback: a recorded snapshot of the subgraph (config/subgraph-snapshot.json, written by
// scripts/subgraph-snapshot.mjs from SUBGRAPH_URL) is replayed when the subgraph does not answer, announced as
// 'Recorded from our testnet run'. Never fictitious data, hashes and explorer links unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { recordEscrowIds, takeSnapshot } from '../scripts/subgraph-snapshot.mjs';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { escrowIdsFor } from '../apps/web/src/logic/live-scenarios.js';
import { recordedIndexStack } from '../apps/web/src/data/recorded-registry.js';
import { proofLink, txUrl } from '../apps/web/src/logic/explorers.js';
import {
  deploymentBlock, isSnapshotAvailable, recordedDate, SNAPSHOT_DEPLOYMENT_FIELDS, snapshotResponse,
} from '../apps/web/src/logic/subgraph-snapshot.js';
import { createLiveSource, fetchWithSnapshot, LiveSourceError } from '../apps/web/src/logic/sources/live-source.js';
import { cockpitQuery } from '../apps/web/src/logic/queries.js';
import { P1_IDS, p1LiveResponse } from './cockpit-plan-live-p1.mjs';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const DEPLOYMENT = JSON.parse(read('deployments', 'testnet.json'));
// The recorded snapshot carries the deployment block of the registry it was taken with: retaken on the v2 + v3 subgraph
// (v0.5.0, runbook step O, 20/11), it is the live registry.
const SNAPSHOT_REGISTRY = DEPLOYMENT;
const LIVE = JSON.parse(read('config', 'live-scenarios.json'));
const TEST_URL = ['http', '://subgraph.test/query'].join('');

const okFetch = (payload) => async () => ({ ok: true, status: 200, json: async () => payload });

async function p1Snapshot() {
  return takeSnapshot({ url: TEST_URL, fetchImpl: okFetch(p1LiveResponse()), escrowIds: P1_IDS.map(Number), deployment: DEPLOYMENT, now: () => new Date('2026-11-16T12:00:00Z') });
}

test('takeSnapshot: one POST of the cockpit query to the given URL, snapshot in the expected format', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => p1LiveResponse() };
  };
  const snap = await takeSnapshot({ url: TEST_URL, fetchImpl, escrowIds: P1_IDS.map(Number), deployment: DEPLOYMENT, now: () => new Date('2026-11-16T12:00:00Z') });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, TEST_URL);
  assert.equal(JSON.parse(calls[0].init.body).query, cockpitQuery(P1_IDS.length, { escrowIds: P1_IDS }));
  assert.deepEqual(Object.keys(snap), ['recordedFrom', 'recordedAt', 'deployment', 'escrowIds', 'responses']);
  assert.equal(snap.recordedFrom, 'subgraph');
  assert.equal(snap.recordedAt, '2026-11-16T12:00:00.000Z');
  assert.deepEqual(snap.escrowIds, P1_IDS.map(Number));
  assert.deepEqual(snap.responses.escrows, p1LiveResponse().data);
  for (const k of SNAPSHOT_DEPLOYMENT_FIELDS) assert.equal(snap.deployment[k], DEPLOYMENT[k], k);
  assert.equal(isSnapshotAvailable(snap), true);
  assert.equal(recordedDate(snap), '2026-11-16');
});

test('takeSnapshot fails explicitly: no URL, HTTP error, GraphQL errors', async () => {
  await assert.rejects(takeSnapshot({ url: '', fetchImpl: okFetch({}), escrowIds: [1], deployment: DEPLOYMENT }), /SUBGRAPH_URL/);
  await assert.rejects(takeSnapshot({ url: TEST_URL, fetchImpl: async () => ({ ok: false, status: 429 }), escrowIds: [1], deployment: DEPLOYMENT }), /429/);
  await assert.rejects(takeSnapshot({ url: TEST_URL, fetchImpl: okFetch({ errors: [{ message: 'boom' }] }), escrowIds: [1], deployment: DEPLOYMENT }), /boom/);
});

test('the script stops with a message when SUBGRAPH_URL is absent, writes nothing, and holds no URL', () => {
  const env = { ...process.env };
  delete env.SUBGRAPH_URL;
  const run = spawnSync(process.execPath, [join(ROOT, 'scripts', 'subgraph-snapshot.mjs')], { env, encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /SUBGRAPH_URL/);
  const src = read('scripts', 'subgraph-snapshot.mjs');
  assert.doesNotMatch(src, /https?:\/\//, 'no URL in the script');
  assert.match(src, /process\.env\.SUBGRAPH_URL/);
  assert.match(src, /config\/subgraph-snapshot\.json/);
  // Every escrow of the record (scenarios and the pool plan) is asked, under its subgraph id: a dedicated stack's
  // escrows (E1, E4) carry its offset, never the bare id (the main stack's escrow with the same number).
  const ids = recordEscrowIds(LIVE);
  // A run replayed on the v3 main stack carries the v3 offset (v3 proof run, 20/11: S1 and S2).
  const offset = { e1: 1_000_000, e4: 2_000_000, v3: 3_000_000 };
  for (const key of Object.keys(LIVE)) for (const id of escrowIdsFor(key, LIVE) ?? []) assert.ok(ids.includes(Number(id) + (offset[recordedIndexStack(key)] ?? 0)), `${key}: ${id}`);
  for (const id of [1, 10, 11]) assert.ok(!ids.includes(id), `bare id ${id} of a dedicated stack not asked`);
});

test('fallback: a failed read (rejected fetch, HTTP error, GraphQL errors) serves the snapshot with origin "recorded"', async () => {
  const snap = await p1Snapshot();
  const query = cockpitQuery(20, { escrowIds: P1_IDS });
  const failures = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => ({ ok: false, status: 429 }),
    okFetch({ errors: [{ message: 'indexing error' }] }),
  ];
  for (const fetchImpl of failures) {
    const read1 = await fetchWithSnapshot({ url: TEST_URL, fetchImpl, query, snapshot: snap, escrowIds: P1_IDS });
    assert.equal(read1.origin, 'recorded');
    assert.deepEqual(read1.data, snapshotResponse(snap, 'escrows', { escrowIds: P1_IDS }));
  }
  const fine = await fetchWithSnapshot({ url: TEST_URL, fetchImpl: okFetch(p1LiveResponse()), query, snapshot: snap, escrowIds: P1_IDS });
  assert.equal(fine.origin, 'subgraph');
  // Without snapshot, the error is thrown as before.
  await assert.rejects(fetchWithSnapshot({ url: TEST_URL, fetchImpl: failures[1], query, snapshot: null, escrowIds: P1_IDS }), LiveSourceError);
  // Escrows outside the record get no recorded answer.
  assert.equal(snapshotResponse(snap, 'escrows', { escrowIds: ['999999'] }), null);
});

test('Live source on the snapshot: same hashes and explorer links as the recording; without snapshot "Live unavailable" is unchanged', async () => {
  const snap = await p1Snapshot();
  const events = [];
  const polls = [];
  const errors = [];
  const source = createLiveSource({
    url: TEST_URL, fetch: async () => { throw new TypeError('Failed to fetch'); }, schedule: null, escrowId: P1_IDS[0], escrowIds: P1_IDS, snapshot: snap, visibility: null,
  });
  await source.start((ev) => events.push(ev), (err) => errors.push(err), (info) => polls.push(info));
  source.stop();
  assert.deepEqual(errors, []);
  assert.equal(polls[0].origin, 'recorded');
  assert.equal(source.origin(), 'recorded');
  const recordedHashes = new Set(snap.responses.escrows.escrows.flatMap((e) => [e.lockTxHash, e.proofTxHash, e.releaseTxHash, e.refundTxHash]).filter(Boolean));
  assert.ok(events.length > 0);
  for (const ev of events) {
    assert.ok(recordedHashes.has(ev.txHash), 'hash of the recording');
    assert.match(ev.txHash, /^0x[0-9a-f]{64}$/);
    const link = proofLink({ txHash: ev.txHash, chain: ev.chain });
    assert.equal(link.url, `${link.explorer === 'lasna' ? 'https://lasna.reactscan.net' : 'https://sepolia.etherscan.io'}/tx/${ev.txHash}`);
  }
  assert.equal(txUrl('lasna', events[0].txHash), `https://lasna.reactscan.net/tx/${events[0].txHash}`);

  const errors2 = [];
  const bare = createLiveSource({ url: TEST_URL, fetch: async () => ({ ok: false, status: 503 }), schedule: null, escrowId: P1_IDS[0], escrowIds: P1_IDS, visibility: null });
  await bare.start(() => assert.fail('no event without snapshot'), (err) => errors2.push(err));
  bare.stop();
  assert.equal(errors2.length, 1);
  assert.equal(errors2[0].code, 'HTTP_ERROR');
  assert.equal(bare.origin(), null);
});

test('the mention "Recorded from our testnet run" comes from copy/en.js and is shown by both screens', () => {
  assert.equal(t('live.recorded'), 'Recorded from our testnet run');
  assert.ok(COPY['live.recorded.detail']);
  const note = read('apps', 'web', 'src', 'components', 'LiveUnavailable.jsx');
  assert.match(note, /export const RecordedNote/);
  assert.match(note, /t\('live\.recorded'\)/);
  for (const f of ['ScenarioScreen.jsx', 'PlanScreen.jsx']) {
    const src = read('apps', 'web', 'src', 'components', f);
    assert.match(src, /liveOrigin === 'recorded' && <RecordedNote/, f);
    assert.match(src, /RECORDED_SNAPSHOT/, f);
  }
  const loader = read('apps', 'web', 'src', 'data', 'recorded-snapshot.js');
  assert.match(loader, /import\.meta\.glob\('\.\.\/\.\.\/\.\.\/\.\.\/config\/subgraph-snapshot\.json', \{ eager: true, import: 'default' \}\)/);
  assert.match(loader, /\?\? null/, 'no snapshot when the file is absent');
});

const SNAPSHOT_FILE = join(ROOT, 'config', 'subgraph-snapshot.json');
test('recorded snapshot consistent with deployments/testnet.json and config/live-scenarios.json', { skip: !existsSync(SNAPSHOT_FILE) && 'config/subgraph-snapshot.json not recorded yet' }, () => {
  const snap = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));
  assert.equal(snap.recordedFrom, 'subgraph');
  assert.ok(!Number.isNaN(Date.parse(snap.recordedAt)), 'ISO-8601 date');
  assert.deepEqual(snap.deployment, deploymentBlock(SNAPSHOT_REGISTRY));
  for (const id of recordEscrowIds(LIVE)) assert.ok(snap.escrowIds.includes(id), `escrow ${id} asked`);
  const hashFields = ['lockTxHash', 'proofTxHash', 'verifyTxHash', 'releaseTxHash', 'refundTxHash', 'proofHash'];
  for (const e of snap.responses.escrows.escrows) {
    assert.ok(snap.escrowIds.includes(Number(e.escrowId ?? e.id)), `escrow ${e.id} belongs to the record`);
    for (const f of hashFields) if (e[f] !== null && e[f] !== undefined) assert.match(e[f], /^0x[0-9a-fA-F]{64}$/, `${e.id}.${f}`);
    for (const x of e.deadlineExtensions ?? []) assert.match(x.txHash, /^0x[0-9a-fA-F]{64}$/);
  }
});

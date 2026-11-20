// Real run of P1 without VITE_SUBGRAPH_URL (audit, M15): the recorded snapshot replays the run instead of an empty
// screen. Opt-in (snapshotWithoutUrl): without it, or without a snapshot holding the escrows, the former
// MISSING_SUBGRAPH_URL error stays and nothing is fetched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { createPlanLiveSource } from '../apps/web/src/logic/plan.js';
import { MISSING_SUBGRAPH_URL } from '../apps/web/src/logic/sources/live-source.js';

const SNAPSHOT = JSON.parse(readFileSync(join(ROOT, 'config', 'subgraph-snapshot.json'), 'utf8'));
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'config', 'live-scenarios.json'), 'utf8'));
const noFetch = () => { throw new Error('fetch must not be called'); };

async function run(options) {
  const events = [], errors = [], polls = [];
  const source = createPlanLiveSource('P1', CONFIG, { url: '', fetch: noFetch, schedule: null, visibility: null, ...options });
  await source.start((e) => events.push(e), (e) => errors.push(e), (p) => polls.push(p));
  source.stop();
  return { events, errors, polls };
}

test('no URL, snapshot holding the P1 escrows: the recorded events, origin recorded, no fetch', async () => {
  const { events, errors, polls } = await run({ snapshot: SNAPSHOT, snapshotWithoutUrl: true });
  assert.deepEqual(errors, []);
  assert.ok(events.length > 0, 'the recorded run replays');
  const ids = new Set(events.map((e) => String(e.escrowId)));
  assert.ok([...ids].every((id) => ['214', '215', '216', '217', '218', '219'].includes(id)), [...ids].join(','));
  assert.equal(polls.at(-1).origin, 'recorded');
});

test('no URL without the opt-in or without a snapshot: MISSING_SUBGRAPH_URL, as before', async () => {
  for (const options of [{ snapshot: SNAPSHOT }, { snapshot: null, snapshotWithoutUrl: true }]) {
    const { events, errors } = await run(options);
    assert.equal(events.length, 0);
    assert.equal(errors[0]?.code, MISSING_SUBGRAPH_URL);
  }
});

test('PlanScreen asks for the snapshot without URL and keeps Live unavailable only when it fails', () => {
  const screen = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'PlanScreen.jsx'), 'utf8');
  assert.match(screen, /if \(!live \|\| liveIds === null\) return undefined;/);
  assert.match(screen, /snapshotWithoutUrl: true/);
  assert.match(screen, /live && !liveUrl && liveError/);
});

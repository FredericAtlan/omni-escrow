// 'Plan your own' on the v3 main stack: the tracking page reads the subgraph under the v3 offset (3,000,000), never the
// plain contract id, which is the v2 escrow of the same number (another plan's lock and refund shown on this one).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWalletHistory, runRecord } from '../apps/web/src/logic/wallet-history.js';
import { indexedEscrowId, shownEscrowId } from '../apps/web/src/logic/stacks.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');

test('a v3 plan id maps to its subgraph id and back', () => {
  assert.equal(indexedEscrowId('88', 'v3'), '3000088');
  assert.equal(shownEscrowId('3000088'), '88');
  const rec = runRecord({ scenarioId: 'PLAN', escrowIds: [indexedEscrowId('88', 'v3')], track: '#/plan/yours?n=K&s=88%3AA', now: 1796239000 });
  assert.equal(rec.deployment, 'v3', 'the run is audited on the v3 contracts');
});

test('the tracking page and the form use subgraph ids; Approve keeps the contract id', () => {
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  assert.match(screen, /chainIds\.map\(\(id\) => indexedEscrowId\(id, indexStack\)\)/);
  assert.match(screen, /usePlanWallet\(\{ escrowIds: chainIds \}\)/);
  assert.match(screen, /escrowId: s\.escrowId == null \? s\.escrowId : shownEscrowId\(s\.escrowId\)/);
  const form = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(form, /indexedEscrowId\(s\.escrowId, indexStack\)/);
});

test('forget() drops a run kept under the plain ids, the others stay', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const h = createWalletHistory(storage, { now: () => 1796239000 });
  const old = runRecord({ scenarioId: 'PLAN', escrowIds: ['88'], track: '#/plan/yours?n=K&s=88%3AA', now: 1796239000 });
  const other = runRecord({ scenarioId: 'S1', escrowIds: ['12'], now: 1796239000 });
  h.save(old);
  h.save(other);
  h.forget(old.key);
  assert.deepEqual(h.getSnapshot().map((r) => r.key), [other.key]);
  assert.deepEqual(JSON.parse(mem.get([...mem.keys()][0])).map((r) => r.key), [other.key], 'written to storage');
});

test('the projects list shows one project when a copy under the plain ids is still kept', async () => {
  const { projectsOf } = await import('../apps/web/src/logic/wallet-history.js');
  const track = '#/plan/yours?n=Kitchen+test&s=86%3AA&s=87%3AB';
  const raw = runRecord({ scenarioId: 'PLAN', escrowIds: ['86', '87'], track, now: 1796232840 });
  const good = runRecord({ scenarioId: 'PLAN', escrowIds: ['3000086', '3000087'], track, now: 1796232840 });
  const other = runRecord({ scenarioId: 'PLAN', escrowIds: ['3000088'], track: '#/plan/yours?n=K2&s=88%3AC', now: 1796232900 });
  for (const order of [[raw, good, other], [good, raw, other]]) {
    assert.deepEqual(projectsOf(order).map((r) => r.key), [other.key, good.key]);
  }
});

test('a run saved before its events keeps the lock time once they are read; the list refreshes open projects', async () => {
  const { upsertRun } = await import('../apps/web/src/logic/wallet-history.js');
  const early = runRecord({ scenarioId: 'PLAN', escrowIds: ['3000086'], track: '#/plan/yours?n=K&s=86%3AA', now: 1796242080 });
  const read = runRecord({
    scenarioId: 'PLAN', escrowIds: ['3000086'], track: '#/plan/yours?n=K&s=86%3AA', now: 1796242080,
    events: [{ name: 'FundsLocked', escrowId: '3000086', blockTimestamp: 1796232840, txHash: `0x${'ab'.repeat(32)}`, args: {} }],
  });
  const [run] = upsertRun(upsertRun([], early), read);
  assert.equal(run.startedAt, 1796232840);
  const form = readFileSync(new URL('../apps/web/src/components/PlanBuilder.jsx', import.meta.url), 'utf8');
  assert.match(form, /useRefreshOpenRuns\(myRuns, liveUrl\)/);
  assert.match(readFileSync(new URL('../apps/web/src/App.jsx', import.meta.url), 'utf8'), /<PlanBuilder [^>]*liveUrl=\{LIVE_URL\}/);
});

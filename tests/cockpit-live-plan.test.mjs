// Real run of a plan: multi-escrow association { escrowIds } in config/live-scenarios.json, no
// association = 'Not run on testnet yet' and no request at all, single-escrow associations unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { escrowIdsFor, resolveLiveEscrow } from '../apps/web/src/logic/live-scenarios.js';
import { proofLink } from '../apps/web/src/logic/explorers.js';
import { createPlanLiveSource, heroStats, planEscrows, planView, stepProofLinks } from '../apps/web/src/logic/plan.js';
import { PLAN_P1, SCENARIO_IDS } from '../apps/web/src/logic/scenarios.js';
import { countingFetch, RESPONSE, TEST_URL } from './cockpit-live-helpers.mjs';

const CONFIG = JSON.parse(readFileSync(new URL('../config/live-scenarios.json', import.meta.url), 'utf8'));
/** A configuration where P1 was never run on testnet (empty list = no association). */
const NO_ASSOCIATION = Object.freeze({ P1: Object.freeze({ escrowIds: [] }) });
const noSchedule = () => () => {};

test('config/live-scenarios.json: P1 lists exactly the six escrows of its testnet run (deployments/testnet.json P1R), in step order', () => {
  const run = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8')).liveScenarios?.P1R;
  assert.ok(run, 'P1R recorded by scripts/live-scenarios.sh');
  assert.deepEqual(CONFIG.P1, { escrowIds: run.escrowIds });
  assert.deepEqual(CONFIG.P1, { escrowIds: [214, 215, 216, 217, 219, 218] });
  assert.deepEqual(Object.keys(CONFIG.P1), ['escrowIds'], 'same frozen format');
  assert.deepEqual(run.stages.map((s) => s.escrowId), run.escrowIds, 'one escrow per recorded stage, same order');
  assert.equal(run.escrowIds.length, 6);
  assert.deepEqual([...escrowIdsFor('P1', CONFIG)], run.escrowIds.map(String));
});

test('escrowIdsFor returns the configured list of a plan, normalised, in order', () => {
  assert.deepEqual([...escrowIdsFor('P1', { P1: { escrowIds: [12, '13', '0xe', 15n, '16'] } })], ['12', '13', '14', '15', '16']);
  assert.equal(escrowIdsFor('P1', { P1: { escrowIds: [] } }), null, 'empty list = no association');
  assert.equal(escrowIdsFor('P1', {}), null, 'absent = no association');
  assert.equal(escrowIdsFor('P1', { P1: { escrowIds: ['x'] } }), null, 'malformed id');
  assert.equal(escrowIdsFor('P1', { P1: { escrowIds: [3, 3] } }), null, 'duplicate id');
  assert.equal(escrowIdsFor('P1', null), null);
});

test('every existing single- or multi-escrow association gives the same escrows as before', () => {
  for (const id of SCENARIO_IDS) {
    const before = resolveLiveEscrow(id, CONFIG);
    const now = escrowIdsFor(id, CONFIG);
    if (before.status !== 'mapped') assert.equal(now, null, id);
    else {
      assert.deepEqual([...now], [...before.escrowIds], id);
      assert.equal(now[0], before.escrowId, id);
    }
  }
  assert.deepEqual([...escrowIdsFor('S1', CONFIG)], [String(CONFIG.S1)], 'bare number → list of one');
  assert.deepEqual([...escrowIdsFor('S1', { S1: 7 })], ['7']);
});

test('without association, the plan source is not-run and fetch is never called (spied source)', async () => {
  const { fetch, calls } = countingFetch(RESPONSE);
  const source = createPlanLiveSource('P1', NO_ASSOCIATION, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  const result = await source.start((ev) => got.push(ev));
  assert.equal(source.status, 'not-run');
  assert.equal(result.status, 'not-run');
  assert.equal(calls.length, 0, 'no request to the subgraph');
  assert.equal(got.length, 0);
});

test('with an association, one read restricted to the plan escrows, never another escrow', async () => {
  const all = RESPONSE.data.escrows.map((e) => String(e.escrowId ?? e.id));
  assert.ok(all.length >= 2, 'the simulated response holds several escrows');
  const mine = [all[0]];
  const { fetch, calls } = countingFetch(RESPONSE);
  const source = createPlanLiveSource('P1', { P1: { escrowIds: mine } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  assert.equal(calls.length, 1);
  assert.ok(got.length > 0);
  for (const ev of got) assert.equal(ev.escrowId, mine[0]);
  const records = planEscrows(got, mine);
  assert.equal(records.length, 1);
  assert.notEqual(records[0].state, null);
});

// Simulated subgraph response for a P1 run: the five plan escrows (four released, one refunded) plus two foreign
// escrows that must never be read. Hashes are built at run time (no 64-hex literal in the repository).
const PLAN_IDS = ['21', '22', '23', '24', '25'];
const FOREIGN_IDS = ['2', '210'];
const hashOf = (n) => `0x${n.toString(16).padStart(64, '0')}`;
function planEntity(id, i, { refunded = false } = {}) {
  const n = Number(id) * 10;
  const base = 1795000000 + i * 1000;
  return {
    id, escrowId: id, status: refunded ? 'REFUNDED' : 'RELEASED', dao: null, beneficiary: null, amount: String(100000 * (i + 1)),
    proofHash: refunded ? null : hashOf(n + 9), lockTxHash: hashOf(n + 1), proofTxHash: refunded ? null : hashOf(n + 2),
    verifyTxHash: null, releaseTxHash: refunded ? null : hashOf(n + 3), refundTxHash: refunded ? hashOf(n + 4) : null,
    releasePath: refunded ? null : 'REACTIVE', releasedAmount: null, lockedAt: base, verifiedAt: refunded ? null : base + 100,
    closedAt: base + 200, updatedAtBlock: 1000 + i, deadlineExtensions: [],
  };
}
const PLAN_RESPONSE = {
  data: {
    escrows: [
      ...PLAN_IDS.map((id, i) => planEntity(id, i, { refunded: id === '24' })),
      ...FOREIGN_IDS.map((id, i) => planEntity(id, 7 + i)),
    ],
  },
};

test('the request itself is restricted to exactly the plan escrowIds (where id_in), and foreign escrows are dropped', async () => {
  const { fetch, calls } = countingFetch(PLAN_RESPONSE);
  const source = createPlanLiveSource('P1', { P1: { escrowIds: PLAN_IDS } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  assert.equal(calls.length, 1);
  const query = calls[0].body.query;
  assert.equal(query, source.query, 'the query sent is the source query');
  const where = /where: \{ id_in: \[([^\]]*)\] \}/.exec(query);
  assert.ok(where, `no id_in filter in the request: ${query}`);
  const requested = where[1].split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
  assert.deepEqual(requested, PLAN_IDS, 'exactly the plan escrows, in order');
  for (const id of FOREIGN_IDS) assert.doesNotMatch(query, new RegExp(`"${id}"`), `escrow ${id} not requested`);
  assert.equal(Object.keys(calls[0].body).join(','), 'query', 'no other variable widens the read');
  assert.deepEqual([...new Set(got.map((ev) => ev.escrowId))].sort(), [...PLAN_IDS].sort(), 'only plan escrows delivered');

  // One-escrow association: where { id } on that escrow only.
  const one = countingFetch(PLAN_RESPONSE);
  const single = createPlanLiveSource('P1', { P1: { escrowIds: ['23'] } }, { url: TEST_URL, fetch: one.fetch, schedule: noSchedule });
  const gotOne = [];
  await single.start((ev) => gotOne.push(ev));
  single.stop();
  assert.match(one.calls[0].body.query, /where: \{ id: "23" \}/);
  assert.ok(gotOne.length > 0 && gotOne.every((ev) => ev.escrowId === '23'));
});

test('in Real run, the Proof links of each P1 step come from the live source events, built by logic/explorers.js', async () => {
  const { fetch } = countingFetch(PLAN_RESPONSE);
  const source = createPlanLiveSource('P1', { P1: { escrowIds: PLAN_IDS } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  const view = planView(PLAN_P1, planEscrows(got, PLAN_IDS), 1800000000);
  assert.deepEqual(view.steps.map((s) => s.status), ['PAID', 'PAID', 'PAID', 'REFUNDED', 'PAID']);
  view.steps.forEach((step, i) => {
    const entity = PLAN_RESPONSE.data.escrows[i];
    assert.equal(step.escrowId, PLAN_IDS[i]);
    const links = stepProofLinks(step, { live: true });
    const expectedHashes = [entity.lockTxHash, entity.proofTxHash, entity.releaseTxHash, entity.refundTxHash].filter(Boolean);
    assert.deepEqual(links.map((l) => l.txHash), expectedHashes, `step ${step.key}: hashes of its own escrow`);
    for (const l of links) {
      assert.equal(l.simulated, false);
      assert.equal(l.url, proofLink({ txHash: l.txHash, chain: 'sepolia' }).url, 'URL built by logic/explorers.js');
      assert.equal(l.url, `https://sepolia.etherscan.io/tx/${l.txHash}`);
    }
  });
  const allLinked = view.steps.flatMap((s) => stepProofLinks(s, { live: true }).map((l) => l.txHash));
  for (const e of PLAN_RESPONSE.data.escrows.filter((x) => FOREIGN_IDS.includes(x.id))) {
    assert.ok(!allLinked.includes(e.lockTxHash), `no link to foreign escrow ${e.id}`);
  }
});

test('heroStats is null without association (no figure invented on the home page)', () => {
  const ids = escrowIdsFor('P1', NO_ASSOCIATION);
  assert.equal(ids, null);
  const view = planView(PLAN_P1, planEscrows([], []), 0);
  assert.equal(heroStats(view, { live: ids !== null }), null);
  assert.equal(heroStats(null, { live: false }), null);
});

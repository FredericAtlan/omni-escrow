// Reactive decisions of P1 on Lasna (logic/reactive-decisions.js) and their rows in the Proof level in Real run
// (logic/plan-proof.js): hashes read from deployments/testnet.json, links built by logic/explorers.js only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { txUrl } from '../apps/web/src/logic/explorers.js';
import { createPlanLiveSource, planEscrows } from '../apps/web/src/logic/plan.js';
import { planProofRows } from '../apps/web/src/logic/plan-proof.js';
import { decisionOfEvent, REACTIVE_DECISIONS, reactiveDecisionsFor } from '../apps/web/src/logic/reactive-decisions.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { COPY } from '../apps/web/src/copy/en.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';
import { P1_IDS, P1_REACTIVE, p1LiveResponse } from './cockpit-plan-live-p1.mjs';
import { read } from './cockpit-scenario-helpers.mjs';

const DEPLOYMENT = JSON.parse(read('deployments', 'testnet.json'));
const STAGES = DEPLOYMENT.liveScenarios.P1.stages;
const NOT_INDEXED = /not indexed yet/i;

async function liveEscrows() {
  const { fetch } = countingFetch(p1LiveResponse());
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: () => () => {} });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return planEscrows(got, P1_IDS);
}

test('reactiveDecisionsFor(P1) reads the recorded run P1R, whose escrows are the ones the cockpit plays', () => {
  const run = DEPLOYMENT.liveScenarios.P1R;
  const played = JSON.parse(read('config', 'live-scenarios.json')).P1.escrowIds;
  const map = reactiveDecisionsFor('P1');
  assert.deepEqual([...map.keys()].sort(), [...played].sort(), 'one decision per escrow of config/live-scenarios.json P1');
  for (const stage of run.stages) {
    assert.equal(map.get(stage.escrowId).hash, stage.reactiveTx, `#${stage.escrowId}`);
    assert.equal(map.get(stage.escrowId).event, stage.outcome === 'REFUNDED' ? 'RefundRequested' : 'ReleaseRequested', `#${stage.escrowId}`);
  }
  assert.ok([...map.values()].some((d) => d.event === 'RefundRequested'), 'the refunded step of the run');
});

test('reactiveDecisionsFor(P1) without a P1R record reads the five Lasna transactions of liveScenarios.P1', () => {
  const map = reactiveDecisionsFor('P1', { liveScenarios: { P1: DEPLOYMENT.liveScenarios.P1 } });
  assert.deepEqual([...map.keys()].sort(), [165, 166, 167, 168, 169]);
  for (const stage of STAGES) {
    assert.equal(map.get(stage.escrowId).hash, stage.reactiveTx, `#${stage.escrowId}`);
  }
  assert.equal(map.get(168).event, 'RefundRequested');
  for (const id of [165, 166, 167, 169]) assert.equal(map.get(id).event, 'ReleaseRequested', `#${id}`);
  assert.deepEqual(P1_REACTIVE, map);
  // Injected record: missing scenario or stages → empty map; object form { hash, event } accepted.
  assert.equal(reactiveDecisionsFor('S1').size, 0);
  assert.equal(reactiveDecisionsFor('P1', {}).size, 0);
  assert.equal(reactiveDecisionsFor('P1', { liveScenarios: { P1: {} } }).size, 0);
  const h = `0x${'cd'.repeat(32)}`;
  const obj = reactiveDecisionsFor('P1', { liveScenarios: { P1: { stages: [{ escrowId: 7, reactiveTx: { hash: h, event: 'RefundRequested' } }] } } });
  assert.deepEqual(obj.get(7), { hash: h, event: 'RefundRequested' });
  assert.equal(reactiveDecisionsFor('P1', { liveScenarios: { P1: { stages: [{ escrowId: 7, reactiveTx: 'nope' }] } } }).size, 0);
});

test('Real run: five "Reactive decision on Lasna" rows with their lasna.reactscan.net link, never "not indexed yet"', async () => {
  const rows = planProofRows(PLAN_P1, await liveEscrows(), { reactive: P1_REACTIVE });
  const decisions = rows.filter((r) => r.kind === 'reactive');
  assert.equal(decisions.length, 5);
  assert.equal(COPY['plan.proof.kind.reactive'], 'Reactive decision on Lasna');
  for (const stage of STAGES) {
    const row = decisions.find((r) => r.escrowId === String(stage.escrowId));
    assert.ok(row, `#${stage.escrowId}`);
    assert.equal(row.label, 'Reactive decision on Lasna');
    assert.equal(row.chain, 'lasna');
    assert.equal(row.hash, stage.reactiveTx);
    assert.ok(row.url.startsWith('https://lasna.reactscan.net/'), row.url);
    assert.equal(row.url, txUrl('lasna', stage.reactiveTx), 'built by logic/explorers.js');
    assert.ok(row.url.includes(stage.reactiveTx));
    assert.equal(row.note, null);
  }
  assert.equal(decisions.find((r) => r.escrowId === '168').event, 'RefundRequested');
  assert.equal(decisions.find((r) => r.escrowId === '168').decision, 'refund');
  for (const r of decisions.filter((d) => d.escrowId !== '168')) assert.equal(r.decision, 'pay', `#${r.escrowId}`);
  for (const r of rows.filter((x) => x.kind !== 'reactive')) assert.equal(r.decision, null);
  for (const r of rows) assert.doesNotMatch(JSON.stringify(r), NOT_INDEXED);
  assert.ok(!Object.values(COPY).some((text) => NOT_INDEXED.test(text)), 'the wording is gone from the copy');
});

test('a missing reactiveTx gives the exact note and no link; Sepolia rows are unchanged', async () => {
  const escrows = await liveEscrows();
  const stages = STAGES.map((s) => (s.escrowId === 167 ? { ...s, reactiveTx: undefined } : s));
  const reactive = reactiveDecisionsFor('P1', { liveScenarios: { P1: { stages } } });
  const rows = planProofRows(PLAN_P1, escrows, { reactive });
  const row = rows.find((r) => r.escrowId === '167' && r.kind === 'reactive');
  assert.equal(row.url, null);
  assert.equal(row.hash, null);
  assert.equal(row.note, 'recorded on Lasna, not in the subgraph');
  assert.equal(COPY['plan.proof.lasnaOnly'], 'recorded on Lasna, not in the subgraph');
  for (const r of rows) assert.doesNotMatch(JSON.stringify(r), NOT_INDEXED);
  // No record at all: still one row per closed escrow, each with the note.
  const none = planProofRows(PLAN_P1, escrows, { reactive: new Map() }).filter((r) => r.kind === 'reactive');
  assert.equal(none.length, 5);
  assert.ok(none.every((r) => r.url === null && r.note === COPY['plan.proof.lasnaOnly']));
  // The Sepolia rows do not depend on the record.
  const sepolia = (list) => list.filter((r) => r.chain === 'sepolia').map((r) => `${r.escrowId}:${r.kind}:${r.url}`);
  assert.deepEqual(sepolia(rows), sepolia(planProofRows(PLAN_P1, escrows)));
  // Without any recorded event, the decision still reads from the final state of the escrow.
  assert.equal(none.find((r) => r.escrowId === '168').decision, 'refund');
  assert.ok(none.filter((r) => r.escrowId !== '168').every((r) => r.decision === 'pay'));
});

test('the five decisions of the reactive contract: one per event, each named and explained in copy/en.js', () => {
  assert.deepEqual([...REACTIVE_DECISIONS], ['pay', 'refund', 'ignore', 'retry', 'unlist']);
  assert.equal(decisionOfEvent('ReleaseRequested'), 'pay');
  assert.equal(decisionOfEvent('RefundRequested'), 'refund');
  assert.equal(decisionOfEvent('DuplicateLogIgnored'), 'ignore');
  assert.equal(decisionOfEvent('GasTopUpIgnored'), 'ignore');
  assert.equal(decisionOfEvent('ReleaseRetried'), 'retry');
  assert.equal(decisionOfEvent('EntryUnlisted'), 'unlist');
  assert.equal(decisionOfEvent(null, 'REFUNDED'), 'refund');
  assert.equal(decisionOfEvent(null, 'LOCKED'), null);
  // Every event named here is an event of the reactive contracts.
  const relay = read('packages', 'contracts', 'src', 'reactive', 'EscrowReactiveRelay.sol') + read('packages', 'contracts', 'src', 'reactive', 'OmniEscrowReactive.sol');
  for (const ev of ['ReleaseRequested', 'RefundRequested', 'DuplicateLogIgnored', 'GasTopUpIgnored', 'ReleaseRetried', 'EntryUnlisted']) {
    assert.match(relay, new RegExp(`event ${ev}\\(`), ev);
    assert.ok(COPY[`plan.proof.event.${ev}`], `plan.proof.event.${ev}`);
  }
  for (const d of REACTIVE_DECISIONS) {
    assert.ok(COPY[`reactive.decision.${d}`], d);
    assert.ok(COPY[`reactive.decision.${d}.what`], `${d}.what`);
  }
  const levels = read('apps', 'web', 'src', 'components', 'PlanLevels.jsx');
  assert.match(levels, /<ReactiveDecisionsLegend \/>/, 'the legend sits under the transactions');
  assert.match(levels, /reactive\.decision\.\$\{r\.decision\}/, 'each reactive row names its decision');
});

test('apps/web/src holds no hash, no address and no unlisted URL; new strings in copy/en.js only', () => {
  const src = join(ROOT, 'apps', 'web', 'src');
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|jsx|mjs|css|json)$/.test(name)) files.push(p);
    }
  };
  walk(src);
  const allowed = ['https://sepolia.etherscan.io', 'https://lasna.reactscan.net', 'https://repo.sourcify.dev'];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/, `${f}: 64-hex string`);
    assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/, `${f}: 40-hex address`);
  }
  const module = read('apps', 'web', 'src', 'logic', 'reactive-decisions.js');
  assert.match(module, /deployments\/testnet\.json/);
  assert.doesNotMatch(module, /https?:\/\//);
  const proof = read('apps', 'web', 'src', 'logic', 'plan-proof.js');
  assert.doesNotMatch(proof, /https?:\/\//);
  for (const key of ['plan.proof.kind.reactive', 'plan.proof.lasnaOnly', 'plan.proof.event.ReleaseRequested', 'plan.proof.event.RefundRequested']) {
    assert.match(COPY[key], /^[A-Za-z ,]+$/, `${key}: plain English text`);
  }
  const levels = read('apps', 'web', 'src', 'components', 'PlanLevels.jsx');
  assert.doesNotMatch(levels, /notIndexed/);
  assert.match(levels, /r\.note/);
  for (const f of files) {
    for (const url of readFileSync(f, 'utf8').match(/https?:\/\/[^\s'"`)]+/g) ?? []) {
      if (/reactive-decisions|plan-proof|PlanLevels/.test(f)) assert.ok(allowed.some((a) => url.startsWith(a)), `${f}: ${url}`);
    }
  }
});

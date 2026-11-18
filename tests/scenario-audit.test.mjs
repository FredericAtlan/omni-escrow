// 'Audit this run' of the 'What if…?' scenarios (logic/scenario-audit.js): main stack from the recorded subgraph
// snapshot and deployments/testnet.json, E1 and E4 from their own stack's record only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scenarioAudit } from '../apps/web/src/logic/scenario-audit.js';

const J = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const DEPLOYMENTS = { main: J('deployments/testnet.json'), e1: J('deployments/testnet-outage.json'), e4: J('deployments/testnet-dry.json') };
const SNAPSHOT = J('config/subgraph-snapshot.json');
const MAPPING = J('config/live-scenarios.json');
const audit = (scenarioId) => scenarioAudit({ deployments: DEPLOYMENTS, snapshot: SNAPSHOT, mapping: MAPPING, scenarioId });
const roles = (s) => s.links.map((l) => l.role);

test('every live scenario has an audit, every link opens an explorer', () => {
  for (const id of ['S1', 'S2', 'S3', 'S4', 'S5', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6']) {
    const a = audit(id);
    assert.ok(a, id);
    for (const l of a.steps.flatMap((s) => s.links)) assert.match(l.url, /^https:\/\/(sepolia\.etherscan\.io|lasna\.reactscan\.net)\/tx\/0x[0-9a-f]{64}$/i, id);
  }
  assert.equal(scenarioAudit({ deployments: DEPLOYMENTS, snapshot: SNAPSHOT, mapping: MAPPING, scenarioId: 'X9' }), null);
});

test('S1 released by Reactive (decision on Lasna), S2 refunded by the cron, S5 refunded by hand', () => {
  const s1 = audit('S1').steps[0];
  assert.deepEqual(roles(s1), ['Locked', 'Proof submitted', 'Release decided', 'Released (Reactive callback)']);
  assert.equal(s1.links[2].hash, DEPLOYMENTS.main.proofs.success.reactiveReleaseRequestedTx);
  assert.equal(s1.links[2].chain, 'lasna');
  assert.deepEqual(roles(audit('S2').steps[0]), ['Locked', 'Refund decided', 'Refunded (Reactive cron)']);
  const s5 = audit('S5').steps[0];
  assert.deepEqual(roles(s5), ['Locked', 'Refunded (manual)']);
  assert.equal(s5.links[1].hash, DEPLOYMENTS.main.liveScenarios.S5.refundTx);
});

test('rejected attempts: forged proofs (S3, E6) and the late proof of E2 are listed, no money moved', () => {
  for (const [id, role, rec] of [['S3', 'Forged proof rejected (wrong signer)', DEPLOYMENTS.main.liveScenarios.S3.rejected],
    ['E6', 'Forged proof rejected (wrong signer)', DEPLOYMENTS.main.liveScenarios.E6.rejected],
    ['E2', 'Late proof rejected (after the deadline)', DEPLOYMENTS.main.liveScenarios.E2.e2b.rejected]]) {
    const last = audit(id).steps.at(-1);
    assert.equal(last.outcome, 'stopped');
    assert.equal(last.links[0].role, role);
    assert.equal(last.links[0].hash, rec.tx);
  }
});

test('E1 and E4 come from their own stack, never from the snapshot (same ids, other escrows)', () => {
  const e1 = audit('E1');
  assert.equal(e1.who[0].address, DEPLOYMENTS.e1.daoEscrow);
  assert.deepEqual(roles(e1.steps[0]), ['Locked', 'Proof submitted', 'Verification recorded (starts the fallback delay)', 'Claimed through the fallback']);
  assert.equal(e1.steps[0].links[0].hash, DEPLOYMENTS.e1.liveScenarios.E1.lockTx);
  assert.match(e1.note, /Reactive outage/);
  const e4 = audit('E4');
  assert.equal(e4.who[0].address, DEPLOYMENTS.e4.daoEscrow);
  assert.equal(e4.steps.at(-1).links[0].chain, 'lasna', 'the top-up is on Lasna');
  // The snapshot is read under the stack's subgraph ids (2000008, 2000009), never the bare 8 and 9.
  assert.deepEqual(e4.file.data.escrows.map((e) => String(e.escrowId)), ['2000008', '2000009']);
  assert.ok(e4.steps.slice(0, 2).every((s) => s.outcome === 'refunded' && s.links.at(-1).role === 'Refunded (Reactive cron)'));
  assert.ok(SNAPSHOT.responses.escrows.escrows.every((e) => !['4', '8', '9'].includes(String(e.escrowId))), 'no main-stack escrow under E1/E4 ids');
});

test('E5: the 25 escrows of the deadline avalanche, each refunded by the cron', () => {
  const e5 = audit('E5');
  assert.equal(e5.steps.length, 25);
  assert.ok(e5.steps.every((s) => s.outcome === 'refunded'));
});

test('cockpit: the Real run screen offers the audit of the scenario', () => {
  const screen = readFileSync(new URL('../apps/web/src/components/ScenarioScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /view\.mode === 'live' && plan\.status === 'mapped' && !tour && <div className="run-audit-bar live-cutoff"><RunAudit scenarioId=\{scenario\.id\} \/><\/div>/);
  const comp = readFileSync(new URL('../apps/web/src/components/RunAudit.jsx', import.meta.url), 'utf8');
  assert.match(comp, /scenarioAudit\(\{\n\s*deployments: \{ main: TESTNET_DEPLOYMENT, e1: OUTAGE_DEPLOYMENT, e4: DRY_DEPLOYMENT \}/);
});

test('Real run of E1 and E4: the subgraph is read under the ids of their own stack', async () => {
  const { indexedPlan } = await import('../apps/web/src/logic/stacks.js');
  const { resolveLiveEscrow } = await import('../apps/web/src/logic/live-scenarios.js');
  assert.deepEqual([...indexedPlan(resolveLiveEscrow('E1', MAPPING), 'e1').escrowIds], ['1000004']);
  assert.deepEqual([...indexedPlan(resolveLiveEscrow('E4', MAPPING), 'e4').escrowIds], ['2000008', '2000009']);
  const s3 = resolveLiveEscrow('S3', MAPPING);
  assert.equal(indexedPlan(s3, null), s3, 'main stack unchanged');
  const screen = readFileSync(new URL('../apps/web/src/components/ScenarioScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /indexedPlan\(liveRunPlan\(scenario, liveScenarios\), stackOf\(scenario\.id\)\)/);
});

test('display: an escrow of a dedicated stack shows its own id (E1 #4, E4 #8 #9), queries keep the indexed one', async () => {
  const { shownEscrowId } = await import('../apps/web/src/logic/stacks.js');
  assert.equal(shownEscrowId('1000004'), '4');
  assert.equal(shownEscrowId('2000008'), '8');
  assert.equal(shownEscrowId(2000009), '9');
  assert.equal(shownEscrowId('184'), '184');
  assert.equal(shownEscrowId(null), null);
  const node = readFileSync(new URL('../apps/web/src/components/EscrowNode.jsx', import.meta.url), 'utf8');
  assert.match(node, /#\{shownEscrowId\(data\.escrowId\)\}/);
  const { pushPreview } = await import('../apps/web/src/logic/push-toast.js');
  assert.match(pushPreview({ kind: 'released-fallback', escrowId: '1000004', amount: '1', recipients: [] }).title, /escrow #4 \(fallback\)/);
  assert.equal(pushPreview({ kind: 'verified', escrowId: '1000004', title: 'Milestone Verified — escrow #1000004', recipients: [] }).title, 'Milestone Verified — escrow #4');
});

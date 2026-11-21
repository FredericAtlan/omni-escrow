// 'Audit this run' of the 'What if…?' scenarios (logic/scenario-audit.js): main stack from the recorded subgraph
// snapshot and deployments/testnet.json, E1 and E4 from their own stack's record only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scenarioAudit } from '../apps/web/src/logic/scenario-audit.js';
import { recordedIndexStack, recordedRegistryOf } from '../apps/web/src/data/recorded-registry.js';

const J = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
// main: the registry the recorded 'What if…?' runs were made on (v2 archive once testnet.json is v3, phase 2).
const DEPLOYMENTS = { main: recordedRegistryOf('S3'), e1: J('deployments/testnet-outage.json'), e4: J('deployments/testnet-dry.json') };
const SNAPSHOT = J('config/subgraph-snapshot.json');
const MAPPING = J('config/live-scenarios.json');
// Each scenario on the registry its run was made on, as RunAudit.jsx does (v3 proof run, 20/11: S1 and S2 replayed on v3).
const deploymentsOf = (scenarioId) => ({ ...DEPLOYMENTS, main: recordedRegistryOf(scenarioId) });
const audit = (scenarioId) => scenarioAudit({ deployments: deploymentsOf(scenarioId), snapshot: SNAPSHOT, mapping: MAPPING, scenarioId });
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
  assert.equal(s1.links[2].hash, recordedRegistryOf('S1').proofs.success.reactiveReleaseRequestedTx);
  assert.equal(s1.links[2].chain, 'lasna');
  assert.deepEqual(roles(audit('S2').steps[0]), ['Locked', 'Refund decided', 'Refunded (Reactive cron)']);
  const s5 = audit('S5').steps[0];
  assert.deepEqual(roles(s5), ['Locked', 'Refunded (manual)']);
  assert.equal(s5.links[1].hash, DEPLOYMENTS.main.liveScenarios.S5.refundTx);
});

test('rejected attempts: forged proofs (S3, E6) and the late proof of E2 are listed, no money moved', () => {
  for (const [id, role, rec] of [['S3', 'Forged proof rejected (not signed by Who approves)', DEPLOYMENTS.main.liveScenarios.S3.rejected],
    ['E6', 'Forged proof rejected (not signed by Who approves)', DEPLOYMENTS.main.liveScenarios.E6.rejected],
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
  assert.deepEqual(roles(e1.steps[0]), ['Locked', 'Proof submitted', 'Verification recorded (starts the fallback delay)', 'Claimed through the fallback',
    'Reactive contract topped up (its debt covered)', 'Late Reactive callback skipped (already paid)']);
  // The late callback is the escrow's own CallbackSkipped, on Sepolia, after the fallback claim; the top-up is on Lasna.
  assert.deepEqual(e1.steps[0].links.slice(-2).map((l) => l.chain), ['lasna', 'sepolia']);
  assert.equal(e1.steps[0].links.at(-1).hash, DEPLOYMENTS.e1.liveScenarios.E1.lateCallbackTx);
  assert.equal(e1.steps[0].links[0].hash, DEPLOYMENTS.e1.liveScenarios.E1.lockTx);
  assert.match(e1.note, /Reactive outage/);
  const e4 = audit('E4');
  assert.equal(e4.who[0].address, DEPLOYMENTS.e4.daoEscrow);
  assert.equal(e4.steps.at(-1).links[0].chain, 'lasna', 'the top-up is on Lasna');
  // The snapshot is read under the stack's subgraph ids (2000010, 2000011; replayed 20/11), never the bare 10 and 11.
  assert.deepEqual(e4.file.data.escrows.map((e) => String(e.escrowId)), ['2000010', '2000011']);
  assert.ok(e4.steps.slice(0, 2).every((s) => s.outcome === 'refunded' && s.links.at(-1).role === 'Refunded (Reactive cron)'));
  assert.ok(SNAPSHOT.responses.escrows.escrows.every((e) => !['1', '10', '11'].includes(String(e.escrowId))), 'no main-stack escrow under E1/E4 ids');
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
  assert.match(comp, /scenarioAudit\(\{\n\s*deployments: \{ main: recordedRegistryOf\(scenarioId\), e1: OUTAGE_DEPLOYMENT, e4: DRY_DEPLOYMENT \}/);
});

test('Real run of E1 and E4: the subgraph is read under the ids of their own stack', async () => {
  const { indexedPlan } = await import('../apps/web/src/logic/stacks.js');
  const { resolveLiveEscrow } = await import('../apps/web/src/logic/live-scenarios.js');
  assert.deepEqual([...indexedPlan(resolveLiveEscrow('E1', MAPPING), 'e1').escrowIds], ['1000001']);
  assert.deepEqual([...indexedPlan(resolveLiveEscrow('E4', MAPPING), 'e4').escrowIds], ['2000010', '2000011']);
  const s3 = resolveLiveEscrow('S3', MAPPING);
  assert.equal(indexedPlan(s3, null), s3, 'main stack unchanged');
  const screen = readFileSync(new URL('../apps/web/src/components/ScenarioScreen.jsx', import.meta.url), 'utf8');
  // The stack of the recorded run: its dedicated stack (E1, E4), or 'v3' for a run replayed on the v3 main stack.
  assert.match(screen, /indexedPlan\(liveRunPlan\(scenario, liveScenarios\), recordedIndexStack\(scenario\.id\)\)/);
  assert.equal(recordedIndexStack('E1'), 'e1');
  assert.equal(recordedIndexStack('E4'), 'e4');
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

test('What-if audits speak the imposed vocabulary: Homeowner, Trade, Who approves; never payer, beneficiary or signer', () => {
  for (const id of ['S1', 'S2', 'S3', 'S4', 'S5', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6']) {
    const a = audit(id);
    const shown = [
      ...a.who.map((w) => w.label),
      ...a.steps.flatMap((s) => [s.title, s.trade, s.result, ...s.links.flatMap((l) => [l.role, l.actor ?? l.by ?? ''])]),
      ...(a.checks ?? []).flatMap((c) => [c.title, c.text]),
    ].join('\n');
    assert.doesNotMatch(shown, /\b(payer|beneficiary|signer)\b/i, id);
  }
  assert.match(audit('S1').steps[0].trade, /^Trade$/);
});

test('S4: the audit says the old deadline did not refund (the extension counted); the refund came after the new one', () => {
  const s4 = audit('S4').steps[0];
  assert.deepEqual(roles(s4), ['Locked', 'Deadline extended', 'Refunded (Reactive cron)']);
  assert.match(s4.result, /No refund at the old deadline/);
  assert.match(audit('S2').steps[0].result, /^Refunded to the homeowner by the Reactive cron, after the deadline\.$/, 'S2 unchanged');
  for (const id of ['S1', 'E1', 'E4']) assert.deepEqual(audit(id).who.filter((w) => w.group === 'wallet').map((w) => w.label), ['Homeowner and trade wallet'], id);
});

test('E5 Real run: each CRON tick step points to a refund of its own tick (10, 10, then 5 refunds, three blocks)', async () => {
  const { observeSteps } = await import('../apps/web/src/logic/comparison.js');
  const { scenarioById } = await import('../apps/web/src/logic/scenarios.js');
  const { escrowToEvents, toObservedEvents } = await import('../apps/web/src/logic/sources/live-source.js');
  const all = [];
  const walk = (o, d = 0) => { if (d > 6 || !o || typeof o !== 'object') return; if (Array.isArray(o)) o.forEach((x) => (x && x.escrowId && x.lockTxHash ? all.push(x) : walk(x, d + 1))); else Object.values(o).forEach((v) => walk(v, d + 1)); };
  walk(SNAPSHOT);
  // Subgraph ids of the record (v3 offset once E5 is replayed on v3).
  const { indexedEscrowId } = await import('../apps/web/src/logic/stacks.js');
  const ids = MAPPING.E5.escrows.map((id) => indexedEscrowId(id, recordedIndexStack('E5')));
  const escrows = all.filter((e) => ids.includes(String(e.escrowId)));
  assert.equal(escrows.length, 25);
  // Same path as the cockpit's Real run (live-source.js liveObservations).
  const obs = observeSteps(scenarioById('E5').steps, toObservedEvents(escrows.flatMap((e) => escrowToEvents(e))));
  const ticks = ['E5.tick1', 'E5.tick2', 'E5.tick3'].map((id) => obs[id]);
  for (const o of ticks) assert.ok(o && o.txHash, `each tick is observed with its transaction: ${JSON.stringify(ticks.map((x) => x && [x.escrowId, x.txHash]))}`);
  assert.equal(new Set(ticks.map((o) => o.txHash.toLowerCase())).size, 3, 'three distinct transactions');
  assert.equal(new Set(ticks.map((o) => o.timestamp)).size, 3, 'three distinct blocks');
  const closedAt = (id) => Number(all.find((e) => String(e.escrowId) === String(id)).closedAt);
  assert.ok(closedAt(ticks[0].escrowId) < closedAt(ticks[1].escrowId) && closedAt(ticks[1].escrowId) < closedAt(ticks[2].escrowId));
});

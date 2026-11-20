// 'Audit this run' (logic/run-audit.js, plan-view.js renderAudit, main.js): built from deployments/testnet.json only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runAudit } from '../apps/web/src/logic/run-audit.js';
import { renderAudit, renderPlanView } from '../apps/web/src/pool3d/plan-view.js';
import { recordedRegistryOf } from '../apps/web/src/data/recorded-registry.js';

// Phase 2 (v3 redeploy, 20/11): the recorded runs P1R and P4R were made on v2; once testnet.json is v3 they are read on the
// archived v2 registry (data/recorded-registry.js), so the expected addresses come from the same registry.
const DEP = recordedRegistryOf('P1');
assert.equal(recordedRegistryOf('P4'), DEP, 'P1R and P4R share their deployment (v2)');
const SRC = (...p) => readFileSync(new URL(`../apps/web/${p.join('/')}`, import.meta.url), 'utf8');

test('P1 audit: six steps, lock → approval → Reactive decision on Lasna; the refunded one goes back home', () => {
  const a = runAudit(DEP, 'P1');
  const stages = DEP.liveScenarios.P1R.stages;
  assert.equal(a.steps.length, stages.length);
  stages.forEach((s, i) => {
    const step = a.steps[i];
    assert.equal(step.links[0].hash, s.lockTx);
    assert.equal(step.links.at(-1).hash, s.reactiveTx);
    assert.equal(step.links.at(-1).chain, 'lasna');
    assert.equal(step.to, s.outcome === 'REFUNDED' ? 'homeowner' : 'trade');
  });
  const refunded = a.steps.find((s) => s.outcome === 'refunded');
  assert.match(refunded.result, /Refunded to the homeowner by the Reactive cron.*then locked again/);
  // Lot R (18/11): one wallet per role — four contracts, then Homeowner, Who approves and the four trades.
  // 3.4 (20/11): plus the Reactive callback proxy, listed with the contracts.
  assert.equal(a.who.length, 11, 'five contracts and six role wallets');
  assert.deepEqual(a.who.filter((w) => w.group === 'wallet').map((w) => w.label),
    ['Homeowner', 'Who approves', 'Pool builder', 'Excavation crew', 'Heating installer', 'New heating installer']);
  const approvals = a.steps.flatMap((s) => s.links).filter((l) => l.role === 'Approved (proof)');
  assert.equal(approvals.length, 5);
  assert.ok(approvals.every((l) => l.actor === 'Who approves'), 'every approval is signed and sent by Who approves');
  assert.ok(a.steps.filter((s) => s.outcome === 'paid').every((s) => /once Who approves approved the step/.test(s.result)));
  assert.match(a.checks[1].text, /here Who approves, a wallet distinct from the homeowner/);
});

test('P4 audit: tasks released by the callback on Sepolia; stream 9 paused by Reactive and stopped; purchases', () => {
  const a = runAudit(DEP, 'P4');
  const run = DEP.liveScenarios.P4R;
  const task = a.steps.find((s) => s.mode === 'task');
  assert.deepEqual(task.links.map((l) => l.role), ['Locked', 'Approved (proof)', 'Released (Reactive callback)']);
  assert.ok(task.links.every((l) => l.chain === 'sepolia'));
  const stopped = a.steps.find((s) => s.outcome === 'stopped');
  assert.deepEqual(stopped.links.map((l) => l.role), ['Stream opened', 'Checked in', 'Paused (Reactive callback)', 'Stopped']);
  assert.match(stopped.result, /0\.066 test USDC paid for the time worked, 0\.034 test USDC back to the budget/);
  assert.equal(a.steps.length, run.stages.filter((s) => s.mode === 'task').length + run.streams.length);
  assert.equal(a.purchases.length, run.purchases.length);
  assert.ok(a.purchases.every((p) => p.link?.hash));
  assert.equal(a.file.data.run, run, 'the JSON is the public record itself');
});

test('no recorded run: no audit, no button; every link of the window opens an explorer', () => {
  assert.equal(runAudit({ liveScenarios: {} }, 'P4'), null);
  assert.equal(renderAudit(null), '');
  for (const id of ['P1', 'P4']) {
    const html = renderAudit(runAudit(DEP, id));
    for (const m of html.matchAll(/<a href="([^"]+)"/g)) assert.match(m[1], /^https:\/\/(sepolia\.etherscan\.io|lasna\.reactscan\.net)\//);
    assert.match(html, /Who's who[\s\S]*Step by step[\s\S]*How to check it yourself[\s\S]*Download the proofs \(JSON\)/);
    assert.match(renderPlanView(id), new RegExp(`<a class="audit-open" href="\\./index\\.html#/scenario/${id}/real-run\\?audit=1">`), 'opens the cockpit audit (lot 2)');
  }
});

test('page: a modal dialog, opened from the plan view, closed by ✕, Escape or the backdrop', () => {
  assert.match(SRC('pool-3d.html'), /<dialog id="audit" aria-labelledby="audit-title">/);
  const main = SRC('src', 'pool3d', 'main.js');
  assert.match(main, /button\[data-audit\]'\)\) b\.onclick = \(\) => openAudit/);
  assert.match(main, /auditBox\.showModal\(\);/);
  assert.match(main, /if \(e\.target === auditBox\) auditBox\.close\(\);/);
  assert.doesNotMatch(SRC('src', 'logic', 'run-audit.js'), /0x[0-9a-fA-F]{40}/);
});

test('cockpit: the same audit window on the P1 real run and the P4 recorded run', () => {
  const comp = SRC('src', 'components', 'RunAudit.jsx');
  // Each recorded run on the registry it was made on (phase 2: v2 archive once testnet.json is v3), with the recorded
  // snapshot to trace each payment to its Reactive callback on Sepolia (3.4, 20/11).
  assert.match(comp, /runAudit\(recordedRegistryOf\(scenarioId\), scenarioId, RECORDED_SNAPSHOT\)/);
  assert.match(comp, /<dialog ref=\{dialog\} className="help-dialog run-audit"/);
  assert.match(comp, /onCancel=\{\(e\) => \{ e\.preventDefault\(\); close\(\); \}\}/);
  // Lot 2 (18/11): one audit window per screen, behind the 'Proof · real run' door of the trio (ProjectTrio.jsx).
  const trio = SRC('src', 'components', 'ProjectTrio.jsx');
  assert.match(trio, /<RunAudit scenarioId=\{scenarioId\} autoOpen=\{autoOpen\} focusStep=\{focusStep\} label=\{t\('trio\.proof'\)\}/);
  assert.doesNotMatch(trio, /<p[^>]*><RunAudit/, 'a dialog never sits in a paragraph');
  const plan = SRC('src', 'components', 'PlanScreen.jsx');
  assert.equal((plan.match(/<ProjectTrio\b/g) ?? []).length, 1);
  assert.doesNotMatch(plan, /<RunAudit\b/, 'no second audit window');
  assert.match(plan, /<ProjectTrio scenarioId=\{plan\.id\} live=\{live && liveIds !== null\}/);
  const stream = SRC('src', 'components', 'StreamPlanScreen.jsx');
  assert.match(stream, /<ProjectTrio scenarioId="P4" live autoOpen=\{initialAudit\} focusStep=\{initialStep\} \/>/);
  assert.doesNotMatch(stream, /<RunAudit\b/, 'no second audit window');
});

test('M12: P4 "How to check it yourself" points to the stream escrow and the stream relay of deployments/testnet.json', () => {
  const a = runAudit(DEP, 'P4');
  const { streamEscrow, streamReactiveRelay } = DEP.streams;
  const lower = (s) => String(s).toLowerCase();
  assert.ok(lower(a.checks[0].url).endsWith(lower(streamEscrow)), 'first check opens the stream escrow');
  assert.match(a.checks[0].url, /^https:\/\/sepolia\.etherscan\.io\//);
  const relay = a.checks.find((c) => /stream relay/.test(c.text));
  assert.ok(relay && lower(relay.url).endsWith(lower(streamReactiveRelay)), 'a check opens the stream relay');
  assert.match(relay.url, /^https:\/\/lasna\.reactscan\.net\//);
  assert.ok(!a.checks.some((c) => c.url && lower(c.url).endsWith(lower(DEP.reactiveContract))), 'not the milestone relay');
  // P1 keeps the budget vault and the milestone Reactive contract.
  const p1 = runAudit(DEP, 'P1');
  assert.ok(lower(p1.checks[0].url).endsWith(lower(DEP.daoEscrow)));
  assert.ok(lower(p1.checks[2].url).endsWith(lower(DEP.reactiveContract)));
});

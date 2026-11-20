// stages[].reactiveTx (audit v3, M28): the field holds the Reactive decision on Lasna for P1 / P1R and the Reactive
// callback on Sepolia for P4R (checked by reading each recorded hash on both networks). Every reader takes the chain
// from logic/reactive-tx.js: the audit, the Lasna decisions of the plan proofs, the plan's proof groups, the 3D.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { REACTIVE_TX_KIND, reactiveTxChain, reactiveTxOf } from '../apps/web/src/logic/reactive-tx.js';
import { runAudit } from '../apps/web/src/logic/run-audit.js';
import { reactiveDecisionsFor } from '../apps/web/src/logic/reactive-decisions.js';
import { liveRunStages } from '../apps/web/src/logic/live-scenarios.js';
import { stepProofGroups } from '../apps/web/src/logic/plan.js';
import { p4RealRunView } from '../apps/web/src/logic/p4-real-run.js';
import { poolRun } from '../apps/web/src/pool3d/run-data.js';

const TESTNET = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
const H = `0x${'ab'.repeat(32)}`;

test('reactiveTxOf: decision on Lasna for P1 / P1R, callback on Sepolia for P4R; a declared chain wins', () => {
  assert.deepEqual({ ...reactiveTxOf('P1R', { reactiveTx: H }) }, { hash: H, chain: 'lasna', kind: 'decision' });
  assert.deepEqual({ ...reactiveTxOf('P1', { reactiveTx: { hash: H, event: 'ReleaseRequested' } }) }, { hash: H, chain: 'lasna', kind: 'decision' });
  assert.deepEqual({ ...reactiveTxOf('P4R', { reactiveTx: H }) }, { hash: H, chain: 'sepolia', kind: 'callback' });
  assert.equal(reactiveTxOf('P1R', { reactiveTx: H, reactiveTxChain: 'sepolia' }).kind, 'callback');
  assert.equal(reactiveTxOf('P4R', { reactiveTx: H, reactiveTxChain: 'mainnet' }).chain, 'sepolia', 'an unknown chain is ignored');
  assert.equal(reactiveTxOf('S9', { reactiveTx: H }), null, 'unknown run: no guess');
  assert.equal(reactiveTxOf('P4R', { reactiveTx: '0x12' }), null);
  assert.equal(reactiveTxChain('P4R'), 'sepolia');
  assert.equal(reactiveTxChain('P1R'), 'lasna');
  for (const k of Object.keys(REACTIVE_TX_KIND)) assert.ok(TESTNET.liveScenarios[k], `${k} is a recorded run`);
});

test('audit: P1 links its decisions to Reactscan, P4 its callbacks to Etherscan, worded after what they are', () => {
  const p1 = runAudit(TESTNET, 'P1').steps.flatMap((s) => s.links).filter((l) => l.actor === 'Reactive');
  assert.ok(p1.length >= 5);
  for (const l of p1) {
    assert.equal(l.chain, 'lasna');
    assert.match(l.url, /^https:\/\/lasna\.reactscan\.net\//);
    assert.match(l.role, /^(Release|Refund) decided$/);
  }
  const p4 = runAudit(TESTNET, 'P4').steps.filter((s) => s.mode === 'task').flatMap((s) => s.links).filter((l) => l.actor === 'Reactive');
  assert.equal(p4.length, 6);
  for (const l of p4) {
    assert.equal(l.chain, 'sepolia');
    assert.match(l.url, /^https:\/\/sepolia\.etherscan\.io\/tx\//);
    assert.match(l.role, /\(Reactive callback\)$/);
  }
});

test('Lasna decisions of the plan proofs: P1R gives its decisions, P4R none (its hashes are Sepolia callbacks)', () => {
  assert.equal(reactiveDecisionsFor('P1R', TESTNET).size, 6);
  assert.equal(reactiveDecisionsFor('P4R', TESTNET).size, 0);
});

test('plan proof groups and P4 view: the recorded chain reaches the link', () => {
  const stages = liveRunStages(TESTNET, TESTNET.liveScenarios.P1R.escrowIds);
  for (const s of Object.values(stages)) if (s.reactiveTx) assert.equal(s.reactiveTxChain, 'lasna');
  const sep = stepProofGroups({ history: [{ escrowId: '1', txs: [], reactiveTx: H, reactiveTxChain: 'sepolia' }] }, { live: true });
  assert.match(sep[0].links.at(-1).url, /^https:\/\/sepolia\.etherscan\.io\/tx\//);
  const las = stepProofGroups({ history: [{ escrowId: '1', txs: [], reactiveTx: H }] }, { live: true });
  assert.match(las[0].links.at(-1).url, /^https:\/\/lasna\.reactscan\.net\//);
  const view = p4RealRunView(TESTNET.liveScenarios.P4R);
  const releases = view.steps.flatMap((s) => s.proofs ?? []).filter((p) => p.kind === 'release');
  assert.equal(releases.length, 6);
  for (const p of releases) assert.match(p.url, /^https:\/\/sepolia\.etherscan\.io\/tx\//);
  // 3D (P1R): the Reactive decision opens Reactscan.
  for (const s of poolRun) if (s.proofs.callback) assert.match(s.proofs.callback, /^https:\/\/lasna\.reactscan\.net\//);
});

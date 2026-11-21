// Data of the 3D page (apps/web/src/pool3d/run-data.js): the six escrows of the pool project's real run, read from
// deployments/testnet.json and config/live-scenarios.json, with explorer links built by logic/explorers.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { buildPoolRun, fixedAmount, idRange, poolRun, poolTotals, getPoolRun } from '../apps/web/src/pool3d/run-data.js';
import { txUrl } from '../apps/web/src/logic/explorers.js';
import { formatTokenAmount } from '../apps/web/src/logic/token-amount.js';

const readJson = (...p) => JSON.parse(readFileSync(join(ROOT, ...p), 'utf8'));
const DEPLOYMENTS = readJson('deployments', 'testnet.json');
const SCENARIOS = readJson('config', 'live-scenarios.json');
const STAGES = DEPLOYMENTS.liveScenarios.P1R.stages;
const stageOf = (id) => STAGES.find((s) => Number(s.escrowId) === id);

test('six steps in the order of P1.escrowIds: 40, 41, 42, 43, 45, 44', () => {
  const steps = buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS });
  assert.deepEqual(steps.map((s) => s.id), [40, 41, 42, 43, 45, 44]);
  assert.deepEqual(steps.map((s) => s.id), SCENARIOS.P1.escrowIds);
  assert.deepEqual(poolRun.map((s) => s.id), [40, 41, 42, 43, 45, 44], 'the default run reads the same records');
  assert.equal(getPoolRun(), poolRun);
});

test('each amount is the recorded amount of its escrow, formatted by logic/token-amount.js', () => {
  for (const s of buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS })) {
    const stage = stageOf(s.id);
    assert.equal(s.amountRaw, stage.amount, `#${s.id} raw amount`);
    assert.equal(s.amount, formatTokenAmount(stage.amount), `#${s.id} amount`);
    assert.equal(s.title, stage.stage);
    assert.equal(s.trade, stage.trade);
    assert.equal(s.outcome, stage.outcome);
  }
});

test('totals: 1.00 paid to the trades, 0.15 refunded then locked again', () => {
  const steps = buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS });
  assert.deepEqual({ ...poolTotals(steps) }, { paidToTrades: '1.00', refundedThenRelocked: '0.15' });
  assert.equal(fixedAmount('1000000'), '1.00');
  assert.equal(fixedAmount('150000'), '0.15');
  assert.equal(fixedAmount('abc'), null);
  assert.equal(idRange(steps), '#40–#45');
});

test('43 refunded by the cron; 45 replaces 43 for the new heating installer', () => {
  const steps = buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS });
  const s43 = steps.find((s) => s.id === 43);
  const s45 = steps.find((s) => s.id === 45);
  assert.equal(s43.outcome, 'REFUNDED');
  assert.equal(s43.refundedBy, 'cron');
  assert.equal(s43.replaces, null);
  assert.equal(s45.replaces, 43);
  assert.equal(s45.trade, 'New heating installer');
  assert.equal(s45.title, 'Filtration, pump & heating');
  for (const s of steps.filter((x) => x.outcome === 'RELEASED')) assert.equal(s.refundedBy, null);
});

test('without a recorded refundedBy, a REFUNDED escrow with no manual refund transaction is credited to no one (unknown)', () => {
  const copy = structuredClone(DEPLOYMENTS);
  delete copy.liveScenarios.P1R.stages.find((s) => s.escrowId === 43).refundedBy;
  const s43 = buildPoolRun({ deployments: copy, scenarios: SCENARIOS }).find((s) => s.id === 43);
  assert.equal(s43.refundedBy, null);
});

test('every proof link is txUrl(...) on sepolia.etherscan.io (lock, approval) or lasna.reactscan.net (callback)', () => {
  const steps = buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS });
  for (const s of steps) {
    const stage = stageOf(s.id);
    assert.equal(s.proofs.lock, txUrl('sepolia', stage.lockTx));
    assert.equal(new URL(s.proofs.lock).host, 'sepolia.etherscan.io');
    assert.equal(s.proofs.callback, txUrl('lasna', stage.reactiveTx));
    assert.equal(new URL(s.proofs.callback).host, 'lasna.reactscan.net');
    if (stage.submitProofTx) {
      assert.equal(s.proofs.approval, txUrl('sepolia', stage.submitProofTx));
      assert.equal(new URL(s.proofs.approval).host, 'sepolia.etherscan.io');
    } else {
      assert.ok(!('approval' in s.proofs), `#${s.id}: no approval recorded, no approval link`);
    }
    for (const url of Object.values(s.proofs)) assert.ok(typeof url === 'string' && url.length > 0);
  }
});

test('a hash removed from a copy of the record removes its link only, without error', () => {
  const copy = structuredClone(DEPLOYMENTS);
  const target = copy.liveScenarios.P1R.stages.find((s) => s.escrowId === 41);
  delete target.submitProofTx;
  copy.liveScenarios.P1R.stages.find((s) => s.escrowId === 44).reactiveTx = 'not-a-hash';
  let steps;
  assert.doesNotThrow(() => { steps = buildPoolRun({ deployments: copy, scenarios: SCENARIOS }); });
  const s41 = steps.find((s) => s.id === 41);
  assert.ok(!('approval' in s41.proofs), 'approval link gone');
  assert.ok(!('approval' in s41.hashes));
  assert.equal(s41.proofs.lock, txUrl('sepolia', stageOf(41).lockTx), 'lock link intact');
  assert.equal(s41.proofs.callback, txUrl('lasna', stageOf(41).reactiveTx), 'callback link intact');
  const s44 = steps.find((s) => s.id === 44);
  assert.ok(!('callback' in s44.proofs), 'malformed hash: no link');
  assert.equal(s44.proofs.approval, txUrl('sepolia', stageOf(44).submitProofTx));
  // The original record is untouched.
  assert.ok(buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS }).find((s) => s.id === 41).proofs.approval);
});

test('an escrow of the plan without a recorded stage is left out; no record gives no step', () => {
  const copy = structuredClone(DEPLOYMENTS);
  copy.liveScenarios.P1R.stages = copy.liveScenarios.P1R.stages.filter((s) => s.escrowId !== 42);
  assert.deepEqual(buildPoolRun({ deployments: copy, scenarios: SCENARIOS }).map((s) => s.id), [40, 41, 43, 45, 44]);
  assert.deepEqual(buildPoolRun({ deployments: {}, scenarios: SCENARIOS }), []);
  assert.deepEqual(buildPoolRun({ deployments: DEPLOYMENTS, scenarios: {} }), []);
});

test('run-data.js is pure: no three, no DOM', () => {
  const src = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'run-data.js'), 'utf8');
  assert.doesNotMatch(src, /from 'three|import\('three/);
  assert.doesNotMatch(src, /\b(document|window|navigator)\./);
  // The recorded runs' registry comes from data/recorded-registry.js (v2 archive once v3 is live), itself plain JSON imports.
  assert.match(src, /from '\.\.\/data\/recorded-registry\.js'/);
  const reg = readFileSync(join(ROOT, 'apps', 'web', 'src', 'data', 'recorded-registry.js'), 'utf8');
  assert.match(reg, /deployments\/testnet\.json' with \{ type: 'json' \}/);
  assert.match(reg, /deployments\/archive\/testnet-v2\.json' with \{ type: 'json' \}/);
  assert.doesNotMatch(reg, /\b(document|window|navigator)\./);
  assert.match(src, /config\/live-scenarios\.json' with \{ type: 'json' \}/);
  assert.match(src, /from '\.\.\/logic\/explorers\.js'/);
  assert.match(src, /from '\.\.\/logic\/token-amount\.js'/);
});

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

test('six steps in the order of P1.escrowIds: 180, 181, 182, 183, 185, 184', () => {
  const steps = buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS });
  assert.deepEqual(steps.map((s) => s.id), [180, 181, 182, 183, 185, 184]);
  assert.deepEqual(steps.map((s) => s.id), SCENARIOS.P1.escrowIds);
  assert.deepEqual(poolRun.map((s) => s.id), [180, 181, 182, 183, 185, 184], 'the default run reads the same records');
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
  assert.equal(idRange(steps), '#180–#185');
});

test('183 refunded by the cron; 185 replaces 183 for the new heating installer', () => {
  const steps = buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS });
  const s183 = steps.find((s) => s.id === 183);
  const s185 = steps.find((s) => s.id === 185);
  assert.equal(s183.outcome, 'REFUNDED');
  assert.equal(s183.refundedBy, 'cron');
  assert.equal(s183.replaces, null);
  assert.equal(s185.replaces, 183);
  assert.equal(s185.trade, 'New heating installer');
  assert.equal(s185.title, 'Filtration, pump & heating');
  for (const s of steps.filter((x) => x.outcome === 'RELEASED')) assert.equal(s.refundedBy, null);
});

test('without a recorded refundedBy, a REFUNDED escrow with no manual refund transaction is credited to the cron', () => {
  const copy = structuredClone(DEPLOYMENTS);
  delete copy.liveScenarios.P1R.stages.find((s) => s.escrowId === 183).refundedBy;
  const s183 = buildPoolRun({ deployments: copy, scenarios: SCENARIOS }).find((s) => s.id === 183);
  assert.equal(s183.refundedBy, 'cron');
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
  const target = copy.liveScenarios.P1R.stages.find((s) => s.escrowId === 181);
  delete target.submitProofTx;
  copy.liveScenarios.P1R.stages.find((s) => s.escrowId === 184).reactiveTx = 'not-a-hash';
  let steps;
  assert.doesNotThrow(() => { steps = buildPoolRun({ deployments: copy, scenarios: SCENARIOS }); });
  const s181 = steps.find((s) => s.id === 181);
  assert.ok(!('approval' in s181.proofs), 'approval link gone');
  assert.ok(!('approval' in s181.hashes));
  assert.equal(s181.proofs.lock, txUrl('sepolia', stageOf(181).lockTx), 'lock link intact');
  assert.equal(s181.proofs.callback, txUrl('lasna', stageOf(181).reactiveTx), 'callback link intact');
  const s184 = steps.find((s) => s.id === 184);
  assert.ok(!('callback' in s184.proofs), 'malformed hash: no link');
  assert.equal(s184.proofs.approval, txUrl('sepolia', stageOf(184).submitProofTx));
  // The original record is untouched.
  assert.ok(buildPoolRun({ deployments: DEPLOYMENTS, scenarios: SCENARIOS }).find((s) => s.id === 181).proofs.approval);
});

test('an escrow of the plan without a recorded stage is left out; no record gives no step', () => {
  const copy = structuredClone(DEPLOYMENTS);
  copy.liveScenarios.P1R.stages = copy.liveScenarios.P1R.stages.filter((s) => s.escrowId !== 182);
  assert.deepEqual(buildPoolRun({ deployments: copy, scenarios: SCENARIOS }).map((s) => s.id), [180, 181, 183, 185, 184]);
  assert.deepEqual(buildPoolRun({ deployments: {}, scenarios: SCENARIOS }), []);
  assert.deepEqual(buildPoolRun({ deployments: DEPLOYMENTS, scenarios: {} }), []);
});

test('run-data.js is pure: no three, no DOM', () => {
  const src = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'run-data.js'), 'utf8');
  assert.doesNotMatch(src, /from 'three|import\('three/);
  assert.doesNotMatch(src, /\b(document|window|navigator)\./);
  assert.match(src, /deployments\/testnet\.json' with \{ type: 'json' \}/);
  assert.match(src, /config\/live-scenarios\.json' with \{ type: 'json' \}/);
  assert.match(src, /from '\.\.\/logic\/explorers\.js'/);
  assert.match(src, /from '\.\.\/logic\/token-amount\.js'/);
});

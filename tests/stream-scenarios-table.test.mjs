// P4 table: config/stream-scenarios.json holds exactly the validated P4 table (steps, trades, modes, amounts, caps, groups),
// the eight materials with their step, materials 0.45 + labour 0.55 = budget 1.00, and every step of P1 and P4 lights
// at least one group of PLAN_GROUPS. No '%' in the P4 texts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { formatUsdc, loadStreamScenario, stepCapMicro, vaultLine } from '../apps/web/src/logic/stream-scenarios.js';
import { simulateStream, scenarioEnd } from '../apps/web/src/logic/stream-sim.js';
import { toMicro } from '../apps/web/src/logic/token-amount.js';
import { groupsForStep, P1_STEPS, PLAN_GROUPS } from '../apps/web/src/pool3d/plan-groups.js';
import { renderPlanView } from '../apps/web/src/pool3d/plan-view.js';

const FILE = JSON.parse(readFileSync(join(ROOT, 'config', 'stream-scenarios.json'), 'utf8'));
const RAW = FILE.scenarios.P4;

// [n, title, trade, mode, amount | [days, ratePerDay, cap], groups]
const TABLE = [
  [1, 'Setting out & excavation', 'Excavation crew', 'by-the-day', [2, '0.05', '0.10'], ['excavation']],
  [2, 'Floor slab & walls', 'Mason', 'by-the-task', '0.07', ['shell']],
  [3, 'Plumbing & pressure test', 'Plumber', 'by-the-task', '0.07', ['plumbing']],
  [4, 'Backfill & coping beam', 'Mason', 'by-the-task', '0.05', ['shell', 'excavation']],
  [5, 'Electrical', 'Electrician', 'by-the-task', '0.06', ['electrical']],
  [6, 'Liner & filling', 'Liner fitter', 'by-the-task', '0.05', ['liner']],
  [7, 'Plant room: filtration & heat pump', 'Installer', 'by-the-task', '0.05', ['plant-room', 'heating']],
  [8, 'Coping, paving & garden', 'Landscaper', 'by-the-day', [3, '0.033', '0.10'], ['garden']],
];
const MATERIALS = [
  ['Pool kit (panels) & fittings to seal', '0.12', 2],
  ['Concrete, rebar, drainage gravel', '0.05', 2],
  ['PVC pressure pipes & fittings', '0.03', 3],
  ['Buried cable, switch box, 2 lights', '0.03', 5],
  ['Liner', '0.05', 6],
  ['Pump & sand filter', '0.05', 7],
  ['Heat pump', '0.07', 7],
  ['Coping, paving, plants', '0.05', 8],
];

test('the eight steps of P4 are exactly the validated table', () => {
  assert.equal(RAW.steps.length, 8);
  RAW.steps.forEach((s, i) => {
    const [n, title, trade, mode, pay, groups] = TABLE[i];
    assert.equal(s.n, n);
    assert.equal(s.title, title, `step ${n} title`);
    assert.equal(s.artisan, trade, `step ${n} trade`);
    assert.equal(s.mode, mode, `step ${n} mode`);
    if (mode === 'by-the-day') {
      assert.deepEqual([s.days, s.ratePerDay, s.cap], pay, `step ${n}: days x rate, cap`);
      assert.equal(s.amount, undefined);
    } else {
      assert.equal(s.amount, pay, `step ${n} amount`);
      assert.equal(s.cap, undefined);
    }
    assert.deepEqual(s.groups, groups, `step ${n} groups`);
  });
  assert.deepEqual([...new Set(RAW.steps.map((s) => s.artisan))],
    ['Excavation crew', 'Mason', 'Plumber', 'Electrician', 'Liner fitter', 'Installer', 'Landscaper'], 'seven trades');
});

test('the eight materials with their step', () => {
  assert.deepEqual(RAW.materials.map((m) => [m.label, m.amount, m.step]), MATERIALS);
});

test('materials 0.45 + labour 0.55 = budget 1.00, in test USDC, source simulated', () => {
  const p4 = loadStreamScenario('P4');
  const materials = p4.materials.reduce((a, m) => a + toMicro(m.amount), 0);
  const labour = p4.steps.reduce((a, s) => a + stepCapMicro(s), 0);
  assert.equal(formatUsdc(materials, 2), '0.45');
  assert.equal(formatUsdc(labour, 2), '0.55');
  assert.equal(formatUsdc(materials + labour, 2), '1.00');
  assert.equal(p4.budget, '1.00');
  assert.equal(p4.unit, 'test USDC');
  assert.equal(p4.title, 'I buy the kit and hire the trades');
  assert.equal(FILE.simulated, true);
  assert.equal(FILE.source, 'simulation');
  assert.equal(formatUsdc(73700), '0.0737');
  assert.equal(vaultLine(630000, 1000000), 'Vault 0.63 of 1.00 left');
  assert.throws(() => loadStreamScenario('P9'));
});

test('every step of P1 and P4 lights at least one group of PLAN_GROUPS', () => {
  assert.deepEqual([...PLAN_GROUPS], ['excavation', 'shell', 'plumbing', 'electrical', 'liner', 'plant-room', 'heating', 'garden']);
  for (const [id, count] of [['P1', P1_STEPS.length], ['P4', 8]]) {
    for (let i = 0; i < count; i += 1) {
      const groups = groupsForStep(id, i);
      assert.ok(groups.length > 0, `${id} step ${i + 1}`);
      for (const g of groups) assert.ok(PLAN_GROUPS.includes(g), `${id} step ${i + 1}: ${g}`);
    }
  }
  assert.equal(P1_STEPS.length, 5);
  const used = new Set(RAW.steps.flatMap((s) => s.groups));
  assert.deepEqual(PLAN_GROUPS.filter((g) => used.has(g)), [...PLAN_GROUPS], 'P4 lights every group at least once');
});

test("no '%' in the texts of P4", () => {
  const out = [];
  for (let t = 0; t <= scenarioEnd(loadStreamScenario('P4')); t += 2) {
    out.push(renderPlanView('P4', { t }), JSON.stringify(simulateStream(loadStreamScenario('P4'), t)));
  }
  out.push(JSON.stringify(RAW));
  assert.ok(!out.join('\n').includes('%'));
});

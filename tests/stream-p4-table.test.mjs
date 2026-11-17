// Scenario P4 of config/stream-scenarios.json against the validated table: steps, artisans, modes, amounts, rates,
// days, caps, groups, the eight materials with their step, totals in micro-units (materials 0.45, labour 0.55, budget
// 1.00), the simulated flag, and no '%' in any text produced for P4 (labels, counters, vault).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { P4, stepCapMicro } from '../apps/web/src/logic/stream-scenarios.js';
import { runP4, scenarioEnd } from '../apps/web/src/logic/stream-sim.js';
import { fromMicro, streamCounter, toMicro, vaultText } from '../apps/web/src/logic/token-amount.js';
import { streamPlanView, streamPlanDuration } from '../apps/web/src/logic/stream-plan.js';
import { materialRows, planRows, renderPlanView, vaultLabel } from '../apps/web/src/pool3d/plan-view.js';
import { p4Timeline } from '../apps/web/src/pool3d/scenarios-3d.js';

const RAW = JSON.parse(readFileSync(join(ROOT, 'config', 'stream-scenarios.json'), 'utf8')).scenarios.P4;

const TABLE = [
  { n: 1, title: 'Setting out & excavation', artisan: 'Excavation crew', mode: 'by-the-day', ratePerDay: '0.05', days: 2, cap: '0.10', groups: ['excavation'] },
  { n: 2, title: 'Floor slab & walls', artisan: 'Mason', mode: 'by-the-task', amount: '0.07', groups: ['shell'] },
  { n: 3, title: 'Plumbing & pressure test', artisan: 'Plumber', mode: 'by-the-task', amount: '0.07', groups: ['plumbing'] },
  { n: 4, title: 'Backfill & coping beam', artisan: 'Mason', mode: 'by-the-task', amount: '0.05', groups: ['shell', 'excavation'] },
  { n: 5, title: 'Electrical', artisan: 'Electrician', mode: 'by-the-task', amount: '0.06', groups: ['electrical'] },
  { n: 6, title: 'Liner & filling', artisan: 'Liner fitter', mode: 'by-the-task', amount: '0.05', groups: ['liner'] },
  { n: 7, title: 'Plant room: filtration & heat pump', artisan: 'Installer', mode: 'by-the-task', amount: '0.05', groups: ['plant-room', 'heating'] },
  { n: 8, title: 'Coping, paving & garden', artisan: 'Landscaper', mode: 'by-the-day', ratePerDay: '0.033', days: 3, cap: '0.10', groups: ['garden'] },
];
const MATERIALS = [
  { label: 'Pool kit (panels) & fittings to seal', amount: '0.12', step: 2 },
  { label: 'Concrete, rebar, drainage gravel', amount: '0.05', step: 2 },
  { label: 'PVC pressure pipes & fittings', amount: '0.03', step: 3 },
  { label: 'Buried cable, switch box, 2 lights', amount: '0.03', step: 5 },
  { label: 'Liner', amount: '0.05', step: 6 },
  { label: 'Pump & sand filter', amount: '0.05', step: 7 },
  { label: 'Heat pump', amount: '0.07', step: 7 },
  { label: 'Coping, paving, plants', amount: '0.05', step: 8 },
];
const KEYS = ['n', 'title', 'artisan', 'mode', 'ratePerDay', 'days', 'cap', 'amount', 'groups'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

test('P4 steps are exactly the validated table', () => {
  assert.equal(RAW.steps.length, 8);
  assert.deepEqual(RAW.steps.map((s) => pick(s, KEYS)), TABLE);
  assert.deepEqual(P4.steps.map((s) => pick(s, KEYS)), TABLE, 'the loader keeps the table as it is');
  assert.equal(new Set(RAW.steps.map((s) => s.artisan)).size, 7, 'seven artisans');
});

test('P4 materials are exactly the validated list, each delivered before its step', () => {
  assert.deepEqual(RAW.materials.map((m) => pick(m, ['label', 'amount', 'step'])), MATERIALS);
  for (const m of RAW.materials) {
    const step = RAW.steps.find((s) => s.n === m.step);
    assert.ok(m.at < step.startAt, `${m.label} delivered before step ${m.step}`);
  }
});

test('totals in micro-units: materials 0.45, labour 0.55, total = budget = 1.00, simulated', () => {
  const materials = RAW.materials.reduce((a, m) => a + toMicro(m.amount), 0);
  const labour = RAW.steps.reduce((a, s) => a + stepCapMicro(s), 0);
  assert.equal(materials, 450000);
  assert.equal(labour, 550000);
  assert.equal(materials + labour, 1000000);
  assert.equal(toMicro(RAW.budget), 1000000);
  assert.equal(RAW.budget, '1.00');
  assert.equal(RAW.unit, 'test USDC');
  assert.equal(RAW.simulated, true);
  for (const s of RAW.steps.filter((x) => x.mode === 'by-the-day')) assert.ok(toMicro(s.ratePerDay) * s.days <= toMicro(s.cap), `${s.title}: rate x days within the cap`);
});

test('incident: the Landscaper stops checking in on day 2, a second Landscaper takes over', () => {
  assert.equal(RAW.incident.step, 8);
  assert.equal(RAW.incident.artisan, 'Landscaper');
  assert.equal(RAW.incident.stopsOnDay, 2);
  assert.equal(RAW.incident.label, 'Paused by Reactive · no check-in');
  assert.equal(RAW.incident.replacement, 'Landscaper');
});

test('every material leaves the vault before its step, and step 8 never pays more than 0.10', () => {
  for (let t = 0; t <= scenarioEnd(P4); t += 0.25) {
    const run = runP4(P4, t);
    for (const s of run.steps) {
      if (s.state !== 'pending') for (const m of s.materials) assert.ok(m.delivered, `t=${t}: ${m.label} delivered before step ${s.n} starts`);
      assert.ok(s.paid <= s.cap, `t=${t}: step ${s.n} within its cap`);
    }
    assert.ok(run.steps[7].paid <= 100000, `t=${t}: step 8 at most 0.10`);
  }
});

test('amount formats: test USDC, never a percentage', () => {
  assert.equal(streamCounter(73700, 100000), '0.0737 / 0.10 test USDC');
  assert.equal(vaultText(630000, 1000000), 'Vault 0.63 of 1.00 left');
  assert.equal(vaultLabel(630000, 1000000), 'Vault 0.63 of 1.00 left');
  assert.equal(fromMicro(33000, 3), '0.033');
  assert.throws(() => toMicro('0.1234567'));
  assert.throws(() => toMicro('12%'));
});

test("no '%' in any text produced for P4", () => {
  const texts = [];
  for (let t = 0; t <= streamPlanDuration() + 1; t += 1) {
    const view = streamPlanView(undefined, t);
    texts.push(view.title, view.story, view.badge, view.paidText, view.vaultText, view.clockText);
    for (const s of view.steps) texts.push(s.label, s.trade, s.modeLabel, s.amountLabel, s.materialsText, s.stateText, s.counter, s.replacedText);
    for (const m of view.materials) texts.push(m.label, m.amountLabel, m.status);
    const run = runP4(P4, t);
    texts.push(run.vaultText, ...run.steps.map((s) => s.counter));
    for (const r of planRows('P4', t)) texts.push(r.title, r.badge, r.amountLabel, r.state, r.proofs);
    for (const m of materialRows('P4', t)) texts.push(m.label, m.amountLabel, m.status);
  }
  texts.push(renderPlanView('P4'), renderPlanView('P4', { t: 40 }), JSON.stringify(p4Timeline()));
  const all = texts.filter(Boolean).join('\n');
  assert.ok(all.length > 1000);
  assert.ok(!all.includes('%'), 'no percent sign');
  assert.match(all, /test USDC/);
});

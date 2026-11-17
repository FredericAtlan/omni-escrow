// Technical plan of the 3D page: the eight groups are declared, every element belongs to one, every group has an
// element, and every step of P1 and P4 lights at least one declared group.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  elementInfo, GROUP_COLORS, groupsForStep, PLAN_ELEMENTS, PLAN_GROUPS,
} from '../apps/web/src/pool3d/plan-groups.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';
import { poolRun } from '../apps/web/src/pool3d/run-data.js';

const GROUPS = ['excavation', 'shell', 'plumbing', 'electrical', 'liner', 'plant-room', 'heating', 'garden'];
const P1_STEPS = ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover'];

test('exactly the eight groups', () => {
  assert.deepEqual([...PLAN_GROUPS], GROUPS);
  for (const g of GROUPS) assert.match(GROUP_COLORS[g], /^#[0-9a-f]{6}$/);
});

test('every element belongs to a declared group, every group has an element, ids are unique', () => {
  assert.ok(PLAN_ELEMENTS.length >= GROUPS.length);
  for (const e of PLAN_ELEMENTS) {
    assert.ok(GROUPS.includes(e.group), `${e.id}: group ${e.group}`);
    for (const k of ['id', 'label', 'who', 'howPaid']) assert.ok(typeof e[k] === 'string' && e[k], `${e.id}: ${k}`);
  }
  for (const g of GROUPS) assert.ok(PLAN_ELEMENTS.some((e) => e.group === g), `group ${g} has an element`);
  assert.equal(new Set(PLAN_ELEMENTS.map((e) => e.id)).size, PLAN_ELEMENTS.length);
});

test('the plan holds the elements of the brief', () => {
  const ids = new Set(PLAN_ELEMENTS.map((e) => e.id));
  for (const id of ['house', 'terrace', 'dig', 'basin', 'liner', 'steps', 'skimmers', 'returns', 'pipes', 'plant-room', 'pump', 'filter', 'heat-pump', 'power-line', 'deck', 'beds', 'hedge', 'dimensions']) {
    assert.ok(ids.has(id), id);
  }
});

test('every step of P1 lights at least one declared group', () => {
  for (const step of P1_STEPS) {
    const groups = groupsForStep('P1', step);
    assert.ok(groups.length > 0, step);
    for (const g of groups) assert.ok(GROUPS.includes(g), `${step}: ${g}`);
  }
  for (const s of poolRun) assert.ok(groupsForStep('P1', s.replaces ? 'Heating · new installer' : s.title).length > 0, `run step ${s.id}`);
  assert.throws(() => groupsForStep('P1', 'Roof'));
});

test('every step of P4 lights at least one declared group, by id and by label', () => {
  assert.equal(P4.steps.length, 8);
  for (const s of P4.steps) {
    for (const key of [s.id, s.title, s.n - 1]) {
      const groups = groupsForStep('P4', key);
      assert.ok(groups.length > 0, key);
      for (const g of groups) assert.ok(GROUPS.includes(g), `${key}: ${g}`);
    }
  }
  const lit = new Set(P4.steps.flatMap((s) => groupsForStep('P4', s.id)));
  assert.deepEqual([...lit].sort(), [...GROUPS].sort(), 'P4 lights the whole plan over its steps');
});

test('elementInfo says what it is, who does it and how it is paid, per scenario', () => {
  const p1 = elementInfo('dig');
  assert.equal(p1.who, 'Excavation crew');
  assert.match(p1.howPaid, /approve/);
  const p4 = elementInfo('dig', 'P4');
  assert.equal(p4.who, 'Excavation crew');
  assert.match(p4.howPaid, /By the day/);
  assert.match(elementInfo('liner', 'P4').howPaid, /By the task/);
  assert.equal(elementInfo('hedge', 'P4').who, 'Landscaper');
  assert.throws(() => elementInfo('rocket'));
});

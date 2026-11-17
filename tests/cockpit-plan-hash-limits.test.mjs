// Tracking address of a visitor plan: the plan name (n) is bounded like the step labels; a longer name refuses the link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LABEL_LENGTH, MAX_PLAN_NAME_LENGTH, planFromHash, planToHash } from '../apps/web/src/logic/plan-builder.js';

const link = (name) => planToHash({ name, steps: [{ label: 'Fence' }] }, [12]);

test('the plan name bound is exported and of the same order as the label bound', () => {
  assert.ok(Number.isInteger(MAX_PLAN_NAME_LENGTH) && MAX_PLAN_NAME_LENGTH > 0);
  assert.equal(MAX_PLAN_NAME_LENGTH, MAX_LABEL_LENGTH);
});

test('a name at the bound is accepted, one character more refuses the link', () => {
  const ok = planFromHash(link('a'.repeat(MAX_PLAN_NAME_LENGTH)));
  assert.ok(ok);
  assert.equal(ok.name.length, MAX_PLAN_NAME_LENGTH);
  assert.equal(planFromHash(link('a'.repeat(MAX_PLAN_NAME_LENGTH + 1))), null);
  assert.equal(planFromHash(`#/plan/yours?n=${'x'.repeat(5000)}&s=1:Fence`), null);
  assert.equal(planFromHash(link('My pool')).name, 'My pool');
});

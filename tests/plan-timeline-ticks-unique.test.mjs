// Graduations of a short Real run (about one minute): never the same label twice ('min 1' under 'min 1').
import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutTimeline } from '../apps/web/src/logic/plan-timeline.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';

const T0 = 1_780_000_000;
const escrowOf = (spanSec) => [{
  escrowId: '1', lockedAt: T0, deadline: T0 + spanSec,
  events: [{ name: 'FundsLocked', timestamp: T0 }, { name: 'FundsReleased', timestamp: T0 + spanSec }],
}];

for (const spanSec of [61, 70, 85, 100, 130, 200]) {
  for (const widthPx of [1280, 390]) {
    test(`a ${spanSec} s run at ${widthPx} px: every graduation label is unique`, () => {
      const { ticks } = layoutTimeline({ plan: PLAN_P1, escrows: escrowOf(spanSec), widthPx, mode: 'real' });
      assert.ok(ticks.length >= 2, 'start and end');
      const labels = ticks.map((k) => k.label);
      assert.equal(new Set(labels).size, labels.length, labels.join(' | '));
    });
  }
}

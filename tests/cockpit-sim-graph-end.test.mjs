// Regression (full pass over the scenarios): in Simulate, the graph must end in the final state of the scenario.
// E4 and E5 replayed "FundsRefunded" without "FundsLocked": the graph rejected the transition and stayed empty.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { stepAnimation } from '../apps/web/src/logic/scenario-run.js';
import { hasFixture, SCENARIOS } from '../apps/web/src/logic/scenarios.js';
import { simulate } from './cockpit-scenario-helpers.mjs';

test('Simulate: the DAOEscrow of the graph ends in the final state of each scenario', () => {
  for (const scenario of SCENARIOS.filter((s) => hasFixture(s))) {
    const { replay } = simulate(scenario);
    let state = initialState('sim');
    let now = 0;
    for (const step of scenario.steps) {
      const action = stepAnimation(step, replay.observations[step.id]);
      now += 1000;
      if (action) state = reducer(state, { ...action, now });
    }
    const followed = state.escrows[state.focusId];
    assert.ok(followed, `${scenario.id}: a followed escrow`);
    const end = scenario.id === 'E2' ? [STATE.RELEASED, STATE.REFUNDED] : [STATE[scenario.endState]];
    assert.ok(end.includes(followed.state), `${scenario.id}: state ${followed.state}, expected ${scenario.endState}`);
  }
});

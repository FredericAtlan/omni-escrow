// The fallback step of E1 expects the contract state RELEASED (ABI code 2), not the event name
// FallbackClaimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { buildRows, expectedStateOf, observedStateName } from '../apps/web/src/logic/comparison.js';
import { STATE, stateName, toState } from '../apps/web/src/logic/escrow-states.js';
import { fixtureFiles, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { replayScenario } from '../apps/web/src/logic/fixtures.js';
import { emptyLiveRun } from '../apps/web/src/logic/live-availability.js';
import { stateStyle } from '../apps/web/src/theme/state-style.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const e1 = scenarioById('E1');
const claim = e1.steps.find((s) => s.event === 'FallbackClaimed');

test('E1 fallback step: expected state = RELEASED (code 2 of escrow-states.js), event carried separately', () => {
  assert.ok(claim, 'E1 has a FallbackClaimed step');
  assert.equal(STATE.RELEASED, 2, 'ABI code of RELEASED');
  assert.equal(toState(claim.state), STATE.RELEASED);
  const expected = expectedStateOf(claim);
  assert.equal(expected.code, STATE.RELEASED);
  assert.equal(expected.name, 'RELEASED');
  assert.equal(expected.event, 'FallbackClaimed');
  assert.notEqual(expected.name, 'FallbackClaimed');
});

test('E1 Expected view (Simulate): the fallback step shows RELEASED, never FallbackClaimed', () => {
  const fixtures = Object.fromEntries(fixtureFiles(e1).map((f) => [f, JSON.parse(read('packages', 'subgraph', 'mock', 'fixtures', f))]));
  const replay = replayScenario(e1, fixtures);
  const sim = { ran: true, observations: replay.observations, revealed: e1.steps.length };
  const row = buildRows(e1, { mode: 'simulate', sim, live: emptyLiveRun() }).find((r) => r.stepId === claim.id);
  assert.equal(row.expected.code, STATE.RELEASED);
  assert.equal(row.expected.name, 'RELEASED');
  assert.equal(toState(row.expectedObs.state), STATE.RELEASED, 'state observed in the e1.json fixture');
  assert.equal(observedStateName(row.expectedObs), 'RELEASED');
  // Compact badge rendered by StepsLevel (no fallback option): on-chain term RELEASED.
  assert.equal(stateStyle(toState(row.expectedObs.state)).onchain, 'RELEASED');
  assert.equal(stateName(row.expected.code), 'RELEASED');
});

test('StepsLevel does not show the FallbackClaimed style as the state of a step', () => {
  const src = read('apps', 'web', 'src', 'components', 'StepsLevel.jsx');
  assert.doesNotMatch(src, /fallback=\{/, 'no step badge in FallbackClaimed style');
  assert.doesNotMatch(src, /'FallbackClaimed'/);
});

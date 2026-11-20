// Replay controls shared by every scenario and by the pool plan: Play / Pause, previous / next step, cursor, keyboard.
// Each scenario (S1–S5, E1–E6) and P1 is replayed in Simulate (its typed fixture) and in Real run (simulated events in
// the shape of the subgraph), and the state at the cursor is checked forward, backward, paused and played.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observationsAtCursor, createReplay, keyToReplayAction, replayReducer, stateAtCursor, timedSteps, axisProgress } from '../apps/web/src/logic/replay.js';
import { SCENARIOS, PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { compressedTimeline, planEscrows, planEscrowsFromFixture } from '../apps/web/src/logic/plan.js';
import { normalizeResponse } from '../apps/web/src/logic/sources/live-source.js';
import { read, readFixture, simulate } from './cockpit-scenario-helpers.mjs';
import { P1_IDS, p1LiveResponse } from './cockpit-plan-live-p1.mjs';

const IDS = ['S1', 'S2', 'S3', 'S4', 'S5', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6'];

/** Replay steps of a scenario: its catalog steps with the observation of each (Simulate) or the Real run cut. */
function scenarioSteps(scenario, mode) {
  const { replay } = simulate(scenario);
  assert.ok(replay.available, `${scenario.id}: fixture available`);
  const all = replay.observations;
  if (mode === 'simulate') return scenario.steps.map((s) => ({ id: s.id, observation: all[s.id] ?? null }));
  // Real run: the screen keeps only the observations of the steps reached by the cursor (observationsAtCursor).
  const last = scenario.steps.length - 1;
  const cut = observationsAtCursor(scenario.steps, all, last);
  return scenario.steps.map((s) => ({ id: s.id, observation: cut[s.id] ?? null }));
}

function p1Steps(mode) {
  if (mode === 'simulate') {
    const escrows = planEscrowsFromFixture(PLAN_P1, readFixture(PLAN_P1.fixture));
    return timedSteps(compressedTimeline(PLAN_P1, escrows).events);
  }
  const events = normalizeResponse(p1LiveResponse(), { follow: 'all' });
  return timedSteps(compressedTimeline(PLAN_P1, planEscrows(events, P1_IDS)).events);
}

const CASES = [
  ...IDS.flatMap((id) => ['simulate', 'live'].map((mode) => ({ id, mode, steps: () => scenarioSteps(SCENARIOS.find((s) => s.id === id), mode) }))),
  { id: 'P1', mode: 'simulate', steps: () => p1Steps('simulate') },
  { id: 'P1', mode: 'live', steps: () => p1Steps('live') },
];

for (const c of CASES) {
  test(`replay ${c.id} (${c.mode === 'live' ? 'Real run' : 'Simulate'}): next, prev, seek, pause, play and back-and-forth`, () => {
    const steps = c.steps();
    const n = steps.length;
    assert.ok(n >= 1, `${c.id}: at least one step`);
    let s = createReplay(n);
    assert.deepEqual({ ...s }, { index: 0, playing: false, count: n });
    // next advances by one step, prev goes back by one.
    if (n > 1) {
      s = replayReducer(s, { type: 'next' });
      assert.equal(s.index, 1);
      assert.equal(stateAtCursor(steps, s.index).visibleSteps.length, 2);
      s = replayReducer(s, { type: 'prev' });
      assert.equal(s.index, 0);
    }
    // seek sets the index and the state at the cursor, bounded at both ends.
    s = replayReducer(s, { type: 'seek', index: n + 10 });
    assert.equal(s.index, n - 1);
    assert.equal(stateAtCursor(steps, s.index).currentStep, steps[n - 1]);
    assert.equal(stateAtCursor(steps, s.index).visibleSteps.length, n);
    s = replayReducer(s, { type: 'seek', index: -4 });
    assert.equal(s.index, 0);
    assert.equal(stateAtCursor(steps, s.index).currentStep, steps[0]);
    s = replayReducer(s, { type: 'prev' });
    assert.equal(s.index, 0, 'never below the first step');
    // pause freezes the index whatever the ticks.
    s = replayReducer(replayReducer(s, { type: 'play' }), { type: 'pause' });
    const frozen = s.index;
    for (let i = 0; i < 5; i += 1) s = replayReducer(s, { type: 'tick' });
    assert.equal(s.index, frozen);
    assert.equal(s.playing, false);
    // play advances on each tick and pauses on the last step.
    s = replayReducer(createReplay(n), { type: 'play' });
    for (let i = 0; i < n + 3; i += 1) s = replayReducer(s, { type: 'tick' });
    assert.equal(s.index, n - 1);
    assert.equal(s.playing, false, 'paused at the last step');
    // Going back then forward again gives the same state.
    const end = stateAtCursor(steps, n - 1);
    let back = replayReducer(s, { type: 'seek', index: 0 });
    for (let i = 0; i < n - 1; i += 1) back = replayReducer(back, { type: 'next' });
    assert.deepEqual(stateAtCursor(steps, back.index), end);
    // The escrow states at the cursor only come from the steps already reached.
    if (n > 1) {
      const first = stateAtCursor(steps, 0);
      assert.ok(Object.keys(first.escrowStates).length <= Object.keys(end.escrowStates).length || n === 1);
    }
  });
}

test('P1 Real run: the last step closes every escrow (four RELEASED, one REFUNDED); the needle follows the cursor', () => {
  const steps = p1Steps('live');
  const end = stateAtCursor(steps, steps.length - 1).escrowStates;
  assert.deepEqual(Object.values(end).sort(), ['REFUNDED', 'RELEASED', 'RELEASED', 'RELEASED', 'RELEASED']);
  const start = stateAtCursor(steps, 0).escrowStates;
  assert.ok(Object.values(start).every((v) => v === 'LOCKED'));
  assert.equal(axisProgress({ start: 10, end: 20 }, 15), 0.5);
  assert.equal(axisProgress({ start: 10, end: 20 }, 99), 1);
  assert.equal(axisProgress(null, 15), 0);
});

test('Real run cut: only the observations of the steps reached by the cursor are kept', () => {
  const s1 = SCENARIOS.find((s) => s.id === 'S1');
  const { replay } = simulate(s1);
  const cut = observationsAtCursor(s1.steps, replay.observations, 0);
  assert.deepEqual(Object.keys(cut), Object.keys(replay.observations).includes(s1.steps[0].id) ? [s1.steps[0].id] : []);
});

test('keyboard: space = Play / Pause, arrows = step, nothing from a form field', () => {
  const body = { tagName: 'BODY' };
  assert.deepEqual(keyToReplayAction({ key: ' ', target: body }), { type: 'toggle' });
  assert.deepEqual(keyToReplayAction({ key: 'ArrowRight', target: body }), { type: 'next' });
  assert.deepEqual(keyToReplayAction({ key: 'ArrowLeft', target: body }), { type: 'prev' });
  assert.equal(keyToReplayAction({ key: 'Enter', target: body }), null);
  for (const tagName of ['INPUT', 'textarea', 'SELECT']) assert.equal(keyToReplayAction({ key: ' ', target: { tagName } }), null, tagName);
  assert.equal(keyToReplayAction({ key: 'ArrowRight', target: { tagName: 'DIV', isContentEditable: true } }), null);
  assert.equal(keyToReplayAction({ key: 'ArrowLeft', target: { tagName: 'DIV', getAttribute: () => 'true' } }), null);
});

test('keyboard (audit v3, M27): Space on a button, a link or a role=button element is left to the element', () => {
  for (const tagName of ['BUTTON', 'button', 'A', 'a']) assert.equal(keyToReplayAction({ key: ' ', target: { tagName } }), null, tagName);
  const roleButton = { tagName: 'DIV', getAttribute: (n) => (n === 'role' ? 'button' : null) };
  assert.equal(keyToReplayAction({ key: ' ', target: roleButton }), null);
  assert.equal(keyToReplayAction({ key: 'Spacebar', target: { tagName: 'SPAN', role: 'Button' } }), null);
  // The arrows still step the replay from a focused button; Space still toggles elsewhere.
  assert.deepEqual(keyToReplayAction({ key: 'ArrowRight', target: { tagName: 'BUTTON' } }), { type: 'next' });
  assert.deepEqual(keyToReplayAction({ key: ' ', target: { tagName: 'DIV', getAttribute: (n) => (n === 'role' ? 'region' : null) } }), { type: 'toggle' });
});

test('one replay component for every scenario and for P1; the former cursor of P1 is gone', () => {
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  const plan = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  for (const src of [screen, plan]) {
    assert.match(src, /import ReplayControls from '\.\/ReplayControls\.jsx';/);
    assert.match(src, /<ReplayControls\b/);
    assert.match(src, /replayReducer/);
  }
  const timeline = read('apps', 'web', 'src', 'components', 'PlanTimeline.jsx');
  assert.doesNotMatch(timeline, /type="range"|onTogglePlay|onSeek|plan-play/);
  assert.doesNotMatch(plan, /togglePlay|setProgress|PLAY_MS/);
  const controls = read('apps', 'web', 'src', 'components', 'ReplayControls.jsx');
  assert.match(controls, /keyToReplayAction/);
  assert.match(controls, /type="range"/);
  for (const k of ['replay.play', 'replay.pause', 'replay.prev', 'replay.next', 'replay.cursor']) assert.match(controls, new RegExp(`'${k.replace('.', '\\.')}'`));
});

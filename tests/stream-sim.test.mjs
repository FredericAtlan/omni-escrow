// Streams of the scenario 'I buy the kit and hire the trades' (P4), simulated: streamed amount bounded by the cap and
// monotone, pause then stop of the landscaper with a frozen amount, pause label, states, file checks (8 steps,
// 7 artisans, 8 materials, simulated, no 0x value) and the 'Simulated' source label. Amounts in micro-units.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import {
  counterText, modeLabel, pauseLabel, replacementStream, runP4, scenarioEnd, stepStream, streamedAt, streamState,
} from '../apps/web/src/logic/stream-sim.js';
import {
  hasRealRun, loadStreamScenarios, P4, recordedRuns, sourceLabel,
} from '../apps/web/src/logic/stream-scenarios.js';

const RAW_TEXT = readFileSync(join(ROOT, 'config', 'stream-scenarios.json'), 'utf8');
const RAW = JSON.parse(RAW_TEXT);
const dayStreams = P4.steps.filter((s) => s.mode === 'by-the-day');
const streamOf = (s) => stepStream(s, P4.dayLength);
const incStep = P4.steps.find((s) => s.n === P4.incident.step);

test('every stream paid by the day: 0 before startAt, monotone, never above cap even at a very large t', () => {
  assert.equal(dayStreams.length, 2, 'two artisans paid by the day');
  for (const s of dayStreams) {
    const stream = streamOf(s);
    assert.equal(streamedAt(stream, stream.startAt - 1), 0, `${s.id}: 0 before the start`);
    assert.equal(streamedAt(stream, stream.startAt), 0, `${s.id}: 0 at the start`);
    assert.equal(streamedAt(stream, -1e9), 0);
    let prev = -1;
    for (let t = stream.startAt - 5; t <= stream.endAt + 30; t += 0.25) {
      const v = streamedAt(stream, t);
      assert.ok(Number.isInteger(v), 'integer micro-units');
      assert.ok(v >= prev, `${s.id}: monotone at t=${t}`);
      assert.ok(v <= stream.cap, `${s.id}: bounded at t=${t}`);
      prev = v;
    }
    assert.equal(streamedAt(stream, 1e12), Math.min(stream.cap, stream.rate * s.days), `${s.id}: rate x days at the end`);
    assert.ok(streamedAt({ ...stream, rate: 1e12 }, stream.startAt + 1) <= stream.cap, 'cap holds for a huge rate');
  }
});

test('stream states: pending, flowing, done', () => {
  const stream = streamOf(dayStreams[0]);
  assert.equal(streamState(stream, stream.startAt - 1), 'pending');
  assert.equal(streamState(stream, (stream.startAt + stream.endAt) / 2), 'flowing');
  assert.equal(streamState(stream, stream.endAt), 'done');
  assert.equal(streamState(stream, 1e12), 'done');
});

test('landscaper incident: paused on day 2, stopped, he keeps what flowed, exact pause label', () => {
  const inc = P4.incident;
  assert.equal(inc.artisan, 'Landscaper');
  assert.equal(inc.reason, 'no check-in');
  assert.equal(inc.stopsOnDay, 2);
  const stream = streamOf(incStep);
  const day2 = stream.startAt + P4.dayLength;
  assert.ok(inc.pausedAt >= day2 && inc.pausedAt < day2 + P4.dayLength, 'pause on day 2');
  assert.equal(streamState(stream, inc.pausedAt - 0.5, inc), 'flowing');
  assert.equal(streamState(stream, inc.pausedAt, inc), 'paused');
  assert.equal(streamState(stream, (inc.pausedAt + inc.stoppedAt) / 2, inc), 'paused');
  assert.equal(streamState(stream, inc.stoppedAt, inc), 'stopped');
  const frozen = streamedAt(stream, inc.pausedAt, inc);
  assert.ok(frozen > 0 && frozen < stream.cap);
  for (const t of [inc.pausedAt + 0.1, inc.stoppedAt, stream.endAt, 1e9]) assert.equal(streamedAt(stream, t, inc), frozen, `frozen at t=${t}`);
  assert.equal(pauseLabel(), 'Paused by Reactive · no check-in');
  assert.equal(inc.label, pauseLabel());
  const mid = runP4(P4, inc.pausedAt + 1).steps.find((s) => s.n === inc.step);
  assert.equal(mid.state, 'paused');
  assert.equal(mid.statusLabel, 'Paused by Reactive · no check-in');
  const stopped = runP4(P4, inc.stoppedAt).steps.find((s) => s.n === inc.step);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.kept, frozen, 'he keeps what flowed');
  // The second landscaper is paid the rest of the cap only, as a stream.
  const next = replacementStream(stream, inc);
  assert.equal(frozen + next.cap, stream.cap);
  const during = runP4(P4, (next.startAt + next.endAt) / 2).steps.find((s) => s.n === inc.step);
  assert.equal(during.state, 'flowing');
  assert.equal(during.trade, 'Second landscaper');
  const end = runP4(P4, scenarioEnd(P4)).steps.find((s) => s.n === inc.step);
  assert.equal(end.trade, 'Second landscaper');
  assert.equal(end.state, 'done');
  assert.equal(end.paid, stream.cap);
  assert.ok(end.paid <= 100000, 'step 8 never above 0.10');
});

test('mode labels and counter text in test USDC', () => {
  assert.equal(modeLabel('by-the-day'), 'By the day');
  assert.equal(modeLabel('by-the-task'), 'By the task');
  assert.throws(() => modeLabel('weekly'));
  assert.equal(counterText(73700, 100000), '0.0737 / 0.10 test USDC');
  assert.equal(counterText(250000, 100000), '0.1000 / 0.10 test USDC', 'never above the cap');
});

test('config/stream-scenarios.json: 8 steps, 7 distinct artisans, 8 materials, simulated, no 0x value', () => {
  assert.equal(RAW.simulated, true);
  assert.equal(RAW.source, 'simulation');
  const sc = RAW.scenarios.P4;
  assert.equal(sc.title, 'I buy the kit and hire the trades');
  assert.equal(sc.simulated, true);
  assert.equal(sc.steps.length, 8);
  assert.equal(new Set(sc.steps.map((s) => s.artisan)).size, 7);
  assert.equal(sc.materials.length, 8);
  assert.doesNotMatch(RAW_TEXT, /0x[0-9a-fA-F]{6,}/);
  assert.doesNotMatch(RAW_TEXT, /[éèêàçùûôî]/, 'English text only');
  for (const s of sc.steps) assert.ok(['by-the-day', 'by-the-task'].includes(s.mode));
  assert.ok(loadStreamScenarios(RAW).P4);
});

test('the loader rejects a file not marked simulated, a 0x value, a wrong step count and a wrong total', () => {
  const clone = () => JSON.parse(RAW_TEXT);
  const a = clone(); a.simulated = false;
  assert.throws(() => loadStreamScenarios(a), /simulated/);
  const b = clone(); b.scenarios.P4.steps[0].artisan = `Crew 0x${'ab'.repeat(20)}`;
  assert.throws(() => loadStreamScenarios(b), /0x/);
  const c = clone(); c.scenarios.P4.steps.pop();
  assert.throws(() => loadStreamScenarios(c), /8 steps/);
  const d = clone(); d.scenarios.P4.materials[0].amount = '0.13';
  assert.throws(() => loadStreamScenarios(d), /budget/);
  const e = clone(); e.scenarios.P4.materials[0].at = 99;
  assert.throws(() => loadStreamScenarios(e), /before its step/);
});

// Run 9 on Sepolia (17/11) recorded liveScenarios.P4R: P4 has a real run; without P4R it is Simulated again.
test('P4 has its recorded run P4R; without it, P4 is Simulated', () => {
  assert.ok(recordedRuns().includes('P4R'));
  assert.equal(sourceLabel('P4', recordedRuns()), 'Recorded run available');
  assert.equal(hasRealRun('P4'), true);
  assert.equal(sourceLabel('P4', []), 'Simulated');
  assert.equal(hasRealRun('P4', []), false);
  assert.equal(hasRealRun('P4', { P4R: {} }), true);
});

test('runP4 plays to the end: every step done, every material delivered, the whole budget spent', () => {
  const start = runP4(P4, 0);
  assert.equal(start.finished, false);
  assert.equal(start.landscapers, 1);
  assert.equal(start.vaultText, 'Vault 1.00 of 1.00 left');
  const end = runP4(P4, scenarioEnd(P4));
  assert.equal(end.finished, true);
  assert.ok(end.steps.every((s) => s.state === 'done'));
  assert.ok(end.deliveries.every((d) => d.delivered));
  assert.equal(end.deliveries.length, 8);
  assert.equal(end.paid, 550000);
  assert.equal(end.spent, 450000);
  assert.equal(end.vaultLeft, 0);
  assert.equal(end.landscapers, 2);
  // Spent amounts never go down while the demo plays; the vault never goes up.
  let prev = 0;
  for (let t = 0; t <= scenarioEnd(P4); t += 0.5) {
    const now = runP4(P4, t);
    assert.ok(now.paid + now.spent >= prev, `spent total monotone at t=${t}`);
    assert.equal(now.paid + now.spent + now.vaultLeft, 1000000, 'conservation of the budget');
    prev = now.paid + now.spent;
  }
});

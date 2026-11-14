// Honest Expected / Actual comparison: without live data, no step is "Matched"
// and never "N of N steps matched" (copy keys compare.*).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';
import {
  buildRows, COMPARISON, compareSteps, LIVE_STATUS, liveStatusOf, summarize, summarizeComparison,
} from '../apps/web/src/logic/comparison.js';
import { fixtureFiles, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { replayScenario } from '../apps/web/src/logic/fixtures.js';
import { emptyLiveRun } from '../apps/web/src/logic/live-availability.js';
import { toState } from '../apps/web/src/logic/escrow-states.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const loadFixtures = (scenario) => Object.fromEntries(
  fixtureFiles(scenario).map((f) => [f, JSON.parse(read('packages', 'subgraph', 'mock', 'fixtures', f))]),
);
const ALL_N_OF_N = /\b(\d+) of \1 steps matched\b/;
const IDS = ['S1', 'S3', 'E1'];

/** Simulate fully played (every step revealed) from the real fixtures of packages/subgraph/mock/fixtures. */
function simulated(id) {
  const scenario = scenarioById(id);
  const replay = replayScenario(scenario, loadFixtures(scenario));
  assert.equal(replay.available, true, `${id}: fixture available`);
  const sim = { ran: true, observations: replay.observations, revealed: scenario.steps.length };
  return { scenario, replay, sim };
}

test('Simulate played, Live not started: no "matched" row, Actual = "Not run yet" (S1, S3, E1)', () => {
  assert.equal(t('compare.notRun'), 'Not run yet');
  for (const id of IDS) {
    const { scenario, sim } = simulated(id);
    const rows = buildRows(scenario, { mode: 'simulate', sim, live: emptyLiveRun(), liveStatus: LIVE_STATUS.NOT_STARTED });
    assert.equal(rows.length, scenario.steps.length);
    for (const row of rows) {
      assert.notEqual(row.status, COMPARISON.MATCHED, `${id}/${row.stepId} must not be Matched`);
      assert.notEqual(row.actual.status, COMPARISON.MATCHED);
      assert.equal(row.actual.status, COMPARISON.NOT_RUN);
      assert.equal(row.actual.label, 'Not run yet');
      assert.ok(row.expectedObs, `${id}/${row.stepId}: Expected filled by Simulate`);
    }
    // Without an explicit liveStatus, the state is derived from the empty live run: same result.
    const derived = buildRows(scenario, { mode: 'simulate', sim, live: emptyLiveRun() });
    assert.ok(derived.every((r) => r.status === COMPARISON.NOT_RUN));
    assert.equal(liveStatusOf(emptyLiveRun()), LIVE_STATUS.NOT_STARTED);
  }
});

test('Simulate played, Live unavailable: no "matched" row, Actual = "Live is unavailable" (S1, S3, E1)', () => {
  assert.equal(t('compare.liveUnavailable'), 'Live is unavailable');
  for (const id of IDS) {
    const { scenario, sim } = simulated(id);
    const liveStatus = liveStatusOf(emptyLiveRun(), { unavailable: true });
    assert.equal(liveStatus, LIVE_STATUS.UNAVAILABLE);
    const rows = compareSteps(scenario, { mode: 'simulate', sim, live: emptyLiveRun(), liveStatus });
    for (const row of rows) {
      assert.notEqual(row.status, COMPARISON.MATCHED, `${id}/${row.stepId}`);
      assert.equal(row.actual.status, COMPARISON.LIVE_UNAVAILABLE);
      assert.equal(row.actual.label, 'Live is unavailable');
    }
  }
});

test('even with observations provided, "notStarted" / "unavailable" never give "matched"', () => {
  for (const id of IDS) {
    const { scenario, sim, replay } = simulated(id);
    const fake = { ran: true, observations: replay.observations, indexed: true };
    for (const liveStatus of [LIVE_STATUS.NOT_STARTED, LIVE_STATUS.UNAVAILABLE]) {
      const rows = buildRows(scenario, { mode: 'simulate', sim, live: fake, liveStatus });
      assert.ok(rows.every((r) => r.status !== COMPARISON.MATCHED), `${id} ${liveStatus}`);
      const summary = summarize(rows, { liveStatus });
      assert.notEqual(summary.kind, 'allMatched');
      assert.doesNotMatch(summary.text, ALL_N_OF_N);
    }
  }
});

test('summary without live data: never "N of N steps matched", kind ≠ allMatched; counter-check in "done"', () => {
  for (const id of IDS) {
    const { scenario, sim, replay } = simulated(id);
    const cases = [
      [LIVE_STATUS.NOT_STARTED, 'notRun', t('compare.summary.notRun')],
      [LIVE_STATUS.UNAVAILABLE, 'liveUnavailable', t('compare.summary.liveUnavailable')],
    ];
    for (const [liveStatus, kind, text] of cases) {
      const rows = buildRows(scenario, { mode: 'simulate', sim, live: emptyLiveRun(), liveStatus });
      const summary = summarizeComparison(rows, { liveStatus });
      assert.equal(summary.kind, kind, `${id} ${liveStatus}`);
      assert.notEqual(summary.kind, 'allMatched');
      assert.equal(summary.text, text);
      assert.doesNotMatch(summary.text, ALL_N_OF_N);
      assert.doesNotMatch(summary.text, /steps matched/);
      // Same verdict with liveStatus passed as a string; without liveStatus, no more derivation from the rows.
      assert.equal(summarize(rows, liveStatus).kind, kind);
      assert.throws(() => summarize(rows), (e) => e instanceof TypeError && /liveStatus/.test(e.message));
    }
    // Counter-check: live events covering every step (indexed run) → all match.
    const live = { ran: true, observations: replay.observations, indexed: true };
    const rows = buildRows(scenario, { mode: 'simulate', sim, live, liveStatus: LIVE_STATUS.DONE });
    const summary = summarize(rows, { liveStatus: LIVE_STATUS.DONE });
    assert.equal(summary.kind, 'allMatched', `${id}: ${rows.map((r) => `${r.stepId}=${r.status}`).join(', ')}`);
    assert.equal(summary.matched, scenario.steps.length);
    assert.match(summary.text, ALL_N_OF_N);
    assert.equal(summary.text, `${scenario.steps.length} of ${scenario.steps.length} steps matched`);
  }
});

test('partial live run: "partial" summary, never "N of N"', () => {
  const { scenario, sim, replay } = simulated('S1');
  const first = scenario.steps[0].id;
  const live = { ran: true, observations: { [first]: replay.observations[first] }, indexed: false };
  const liveStatus = liveStatusOf(live);
  assert.equal(liveStatus, LIVE_STATUS.RUNNING);
  const rows = buildRows(scenario, { mode: 'live', sim, live, liveStatus });
  assert.equal(rows[0].status, COMPARISON.MATCHED);
  assert.ok(rows.slice(1).every((r) => r.status === COMPARISON.PENDING));
  const summary = summarize(rows, { liveStatus });
  assert.equal(summary.kind, 'partial');
  assert.equal(summary.text, `1 of ${scenario.steps.length} steps matched`);
});

test('summarize() requires liveStatus: TypeError without it, with undefined or null, even if the rows hint at it', () => {
  const unavailableRows = [{ status: null, actual: { status: COMPARISON.LIVE_UNAVAILABLE } }];
  const notRunRows = [{ status: COMPARISON.NOT_RUN }, { status: COMPARISON.NOT_RUN }];
  const isLiveStatusError = (e) => e instanceof TypeError && /liveStatus/.test(e.message);
  for (const rows of [unavailableRows, notRunRows, []]) {
    assert.throws(() => summarize(rows), isLiveStatusError);
    assert.throws(() => summarize(rows, undefined), isLiveStatusError);
    assert.throws(() => summarize(rows, null), isLiveStatusError);
    assert.throws(() => summarize(rows, {}), isLiveStatusError);
    assert.throws(() => summarize(rows, { liveStatus: null }), isLiveStatusError);
    assert.throws(() => summarizeComparison(rows), isLiveStatusError);
  }
  // String form and object form give the same result.
  assert.deepEqual(summarize(notRunRows, LIVE_STATUS.NOT_STARTED), summarize(notRunRows, { liveStatus: LIVE_STATUS.NOT_STARTED }));
  assert.equal(summarize(unavailableRows, LIVE_STATUS.UNAVAILABLE).text, 'Not compared: Live is unavailable');
});

test('matched computed from its values: matching row → matched, diverging row → not matched', () => {
  const { scenario, sim, replay } = simulated('S1');
  const [first, second] = scenario.steps;
  const good = replay.observations[first.id];
  assert.ok(good, 'matching observation of the first step');
  // Matching row: same event, same state → matched, counted in the summary.
  const liveOk = { ran: true, observations: { [first.id]: good }, indexed: false };
  const ok = buildRows(scenario, { mode: 'live', sim, live: liveOk, liveStatus: LIVE_STATUS.RUNNING });
  assert.equal(ok[0].status, COMPARISON.MATCHED);
  assert.equal(summarize(ok, LIVE_STATUS.RUNNING).matched, 1);
  // Diverging row: another event instead of the expected one → diverged, never counted.
  const wrongEvent = second && second.event && second.event !== first.event ? second.event : 'FundsRefunded';
  const bad = { ...good, event: wrongEvent };
  const liveBad = { ran: true, observations: { [first.id]: bad }, indexed: false };
  const ko = buildRows(scenario, { mode: 'live', sim, live: liveBad, liveStatus: LIVE_STATUS.RUNNING });
  assert.equal(ko[0].status, COMPARISON.DIVERGED);
  assert.equal(summarize(ko, LIVE_STATUS.RUNNING).matched, 0);
  // Same event but a different state → diverged too.
  const wrongState = toState(first.state) === 1 ? 2 : 1;
  const koState = buildRows(scenario, {
    mode: 'live', sim, live: { ran: true, observations: { [first.id]: { ...good, state: wrongState } }, indexed: false },
    liveStatus: LIVE_STATUS.RUNNING,
  });
  assert.equal(koState[0].status, COMPARISON.DIVERGED);
  assert.equal(summarize(koState, LIVE_STATUS.RUNNING).matched, 0);
  // Not indexed (expected revert in live) counts as matching; pending / not run do not count.
  const rowsOf = (statuses) => statuses.map((status) => ({ status }));
  const mixed = rowsOf([COMPARISON.MATCHED, COMPARISON.NOT_INDEXED, COMPARISON.PENDING, COMPARISON.DIVERGED, COMPARISON.NOT_RUN]);
  assert.equal(summarize(mixed, LIVE_STATUS.RUNNING).matched, 2);
  assert.equal(summarize(mixed, LIVE_STATUS.RUNNING).text, '2 of 5 steps matched');

  // The components have neither a hard-coded "steps matched" text nor a computation of the Matched status.
  for (const file of ['StepsLevel.jsx', 'ScenarioScreen.jsx']) {
    const src = read('apps', 'web', 'src', 'components', file);
    assert.doesNotMatch(src, /steps matched/, `${file}: hard-coded "steps matched"`);
    assert.doesNotMatch(src, /COMPARISON\.MATCHED/, `${file}: Matched status computed in the component`);
  }
  const steps = read('apps', 'web', 'src', 'components', 'StepsLevel.jsx');
  assert.match(steps, /summarize\(rows, liveStatus\)/, 'summary from logic/comparison.js, explicit liveStatus');
  assert.match(steps, /row\.actual\.label/, 'Actual label from logic/comparison.js');
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /liveStatusOf\(/, 'Live availability passed to the comparison');
  const copy = read('apps', 'web', 'src', 'copy', 'en.js');
  assert.match(copy, /'compare\.summary': '\{matched\} of \{total\} steps matched'/);
});

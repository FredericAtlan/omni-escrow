// Live unavailable: "Live is unavailable" only once per step row
// (Actual column), neutral status column; summary unchanged ("Not compared: Live is unavailable").
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';
import { buildRows, COMPARISON, LIVE_STATUS, liveStatusOf, summarize } from '../apps/web/src/logic/comparison.js';
import { fixtureFiles, scenarioById, SCENARIOS } from '../apps/web/src/logic/scenarios.js';
import { replayScenario } from '../apps/web/src/logic/fixtures.js';
import { emptyLiveRun } from '../apps/web/src/logic/live-availability.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const LABEL = 'Live is unavailable';

/** Every string reachable in a row (step definition excluded: it is the catalog entry, not row output). */
function rowStrings(row) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  const { step, ...rest } = row;
  walk(rest);
  return out;
}

function rowsUnavailable(id) {
  const scenario = scenarioById(id);
  const fixtures = Object.fromEntries(
    fixtureFiles(scenario).map((f) => [f, JSON.parse(read('packages', 'subgraph', 'mock', 'fixtures', f))]),
  );
  const replay = replayScenario(scenario, fixtures);
  const sim = { ran: true, observations: replay.observations, revealed: scenario.steps.length };
  const liveStatus = liveStatusOf(emptyLiveRun(), { unavailable: true });
  return { scenario, liveStatus, rows: buildRows(scenario, { mode: 'live', sim, live: emptyLiveRun(), liveStatus }) };
}

test('Live unavailable row: label in actual, status null, a single occurrence per row', () => {
  assert.equal(t('compare.liveUnavailable'), LABEL);
  const live = ['S1', 'S3', 'E1'];
  for (const id of live) {
    const { scenario, rows } = rowsUnavailable(id);
    assert.ok(scenario.live, `${id} can be played live`);
    for (const row of rows) {
      assert.equal(row.actual.label, LABEL, `${id}/${row.stepId}: Actual carries the label`);
      assert.equal(row.actual.status, COMPARISON.LIVE_UNAVAILABLE);
      assert.ok(row.status === null || row.status === 'neutral', `${id}/${row.stepId}: neutral status`);
      assert.notEqual(row.status, LABEL);
      assert.notEqual(row.status, COMPARISON.MATCHED);
      const hits = rowStrings(row).filter((s) => s === LABEL || s.includes(LABEL));
      assert.equal(hits.length, 1, `${id}/${row.stepId}: "${LABEL}" appears ${hits.length} times`);
    }
  }
});

test('the other statuses keep their status column (no regression)', () => {
  const scenario = scenarioById('S1');
  const rows = buildRows(scenario, { mode: 'simulate', sim: null, live: emptyLiveRun(), liveStatus: LIVE_STATUS.NOT_STARTED });
  for (const row of rows) {
    assert.equal(row.status, COMPARISON.NOT_RUN);
    assert.equal(row.actual.label, t('compare.notRun'));
  }
  // Scenario without live (simulation only): status not_run, never neutral.
  const simOnly = SCENARIOS.find((s) => !s.live);
  if (simOnly) {
    const r = buildRows(simOnly, { mode: 'simulate', sim: null, live: emptyLiveRun(), liveStatus: LIVE_STATUS.UNAVAILABLE });
    assert.ok(r.every((row) => row.status === COMPARISON.NOT_RUN));
  }
});

test('rendering: the neutral status cell is empty (StepsLevel.jsx)', () => {
  const src = read('apps', 'web', 'src', 'components', 'StepsLevel.jsx');
  assert.match(src, /row\.status !== null &&/, 'status label rendered only when status is not null');
  assert.match(src, /status-\$\{row\.status \?\? 'neutral'\}/, 'neutral class for a null status');
  assert.match(src, /row\.actual\.label/, 'Actual comes from logic/comparison.js');
});

test('Live unavailable summary strictly equal to the copy key, unchanged', () => {
  assert.equal(t('compare.summary.liveUnavailable'), 'Not compared: Live is unavailable');
  for (const id of ['S1', 'S3', 'E1']) {
    const { rows, liveStatus } = rowsUnavailable(id);
    const summary = summarize(rows, liveStatus);
    assert.equal(summary.kind, 'liveUnavailable');
    assert.equal(summary.text, t('compare.summary.liveUnavailable'));
    assert.equal(summary.text, 'Not compared: Live is unavailable');
    assert.equal(summary.matched, 0);
  }
});

test('copy table: compare.* keys present with their expected texts', () => {
  assert.equal(t('compare.liveUnavailable'), LABEL);
  assert.equal(t('compare.summary.liveUnavailable'), 'Not compared: Live is unavailable');
  assert.equal(t('compare.notRun'), 'Not run yet');
});

// 'Simulated' badges: none for a scenario run on testnet (config/live-scenarios.json), kept for one without
// association; the help and the tour no longer present those scenarios as simulated only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COPY } from '../apps/web/src/copy/en.js';
import { hasLiveRun } from '../apps/web/src/logic/live-scenarios.js';
import { isPlayed } from '../apps/web/src/logic/picker.js';
import { cardCopy, SCENARIOS, whatIfGroups } from '../apps/web/src/logic/scenarios.js';
import { whatIfModel } from '../apps/web/src/logic/what-if.js';
import { read } from './cockpit-scenario-helpers.mjs';

const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));
const rowsOf = (model) => model.groups.flatMap((g) => g.rows);

test('hasLiveRun: true for every association of config/live-scenarios.json, false otherwise', () => {
  // Escrow associations: always a live run. The stream plan P4 ({ title, run: 'P4R' }) is not an escrow association:
  // its Real run is read from liveScenarios.P4R (logic/p4-real-run.js, tests/p4-cockpit.test.mjs).
  for (const id of Object.keys(CONFIG)) {
    if (id === 'P4') assert.deepEqual(Object.keys(CONFIG[id]).sort(), ['run', 'title']);
    else assert.equal(hasLiveRun(id, CONFIG), true, id);
  }
  assert.equal(hasLiveRun('P4', CONFIG), false, 'no escrow association for the stream plan');
  assert.equal(hasLiveRun('P1', CONFIG), true, 'the pool plan (escrowIds form)');
  assert.equal(hasLiveRun('S1', {}), false);
  assert.equal(hasLiveRun('P1', { P1: { escrowIds: [] } }), false, 'empty list = no association');
  assert.equal(hasLiveRun('S1', null), false);
});

test('no "Simulated" badge for an associated scenario, one for a scenario without association', () => {
  const model = whatIfModel(SCENARIOS, CONFIG);
  for (const row of rowsOf(model)) {
    assert.equal(row.simulated, !hasLiveRun(row.id, CONFIG), row.id);
    if (hasLiveRun(row.id, CONFIG)) assert.equal(row.simulated, false, `${row.id}: ran on testnet, no badge`);
  }
  // Fabricated record: S3 without association keeps its badge, the others do not.
  const partial = { ...CONFIG };
  delete partial.S3;
  const rows = rowsOf(whatIfModel(SCENARIOS, partial));
  assert.equal(rows.find((r) => r.id === 'S3').simulated, true);
  assert.equal(rows.filter((r) => r.simulated).length, 1);
  // Cards: with an association, the card shows 'See the real run' and no 'Simulate only' / 'Not run' mention.
  for (const s of SCENARIOS) {
    const played = isPlayed(s, CONFIG);
    assert.equal(played, hasLiveRun(s.id, CONFIG), s.id);
    assert.equal(cardCopy(s, { played }).liveTag, 'live', s.id);
  }
  assert.equal(cardCopy(SCENARIOS[0], { played: false }).liveTag, 'not-run', 'kept for a scenario without association');
  assert.equal(whatIfGroups.flatMap((g) => g.ids).length, SCENARIOS.length);
});

test('help and tour: the scenarios are presented as run on testnet, never as simulated only', () => {
  const texts = Object.entries(COPY).filter(([k]) => /^(help|tour)\./.test(k));
  for (const [k, v] of texts) assert.doesNotMatch(v, /simulate only|simulated only|only simulated|not run on testnet/i, k);
  assert.match(COPY['help.mode.realRun'], /every scenario, the pool project included, was run on testnet/);
  assert.match(COPY['tour.note'], /ran on testnet/);
  assert.match(read('apps', 'web', 'src', 'components', 'HelpButton.jsx'), /t\('help\.mode\.realRun'\)/);
  const section = read('apps', 'web', 'src', 'components', 'WhatIfSection.jsx');
  assert.match(section, /row\.simulated && <span className="what-if-sim">/);
  assert.doesNotMatch(section, /played === false/);
});

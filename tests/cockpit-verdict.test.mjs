// Explicit result of a finished scenario, in all three modes: tone of the expected result per scenario (paid green,
// refunded orange, funds kept amber, fallback pink), red if a step diverges; nothing until it is finished.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { expectedTone, scenarioVerdict } from '../apps/web/src/logic/verdict.js';
import { SCENARIOS, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

test('verdict: expected tone per scenario', () => {
  const tones = Object.fromEntries(SCENARIOS.map((s) => [s.id, expectedTone(s)]));
  assert.deepEqual(tones, {
    S1: 'released', S2: 'refunded', S3: 'held', S4: 'held', S5: 'refunded',
    E1: 'fallback', E2: 'released', E3: 'released', E4: 'refunded', E5: 'refunded', E6: 'released',
  });
});

test('verdict: nothing before the end; expected or diverged (red) depending on the rows, for each mode', () => {
  const s = scenarioById('S1');
  const ok = [{ stepId: 'S1.lock', status: 'matched' }, { stepId: 'S1.release', status: 'matched' }];
  const bad = [{ stepId: 'S1.lock', status: 'matched' }, { stepId: 'S1.release', status: 'diverged' }];
  assert.equal(scenarioVerdict(s, { mode: 'simulate', rows: ok, simDone: false }), null);
  assert.equal(scenarioVerdict(s, { mode: 'live', rows: ok, liveDone: false }), null);
  assert.equal(scenarioVerdict(s, { mode: 'wallet', rows: ok, walletOver: false }), null);
  assert.deepEqual({ ...scenarioVerdict(s, { mode: 'simulate', rows: ok, simDone: true }) }, { kind: 'expected', tone: 'released', icon: 'check', stepId: null });
  assert.deepEqual({ ...scenarioVerdict(s, { mode: 'live', rows: bad, liveDone: true }) }, { kind: 'diverged', tone: 'diverged', icon: 'cross', stepId: 'S1.release' });
  assert.equal(scenarioVerdict(s, { mode: 'wallet', rows: ok, walletOver: true, walletFailed: true }).kind, 'diverged');
  assert.equal(scenarioVerdict(scenarioById('S3'), { mode: 'wallet', rows: [], walletOver: true }).icon, 'shield');
  assert.equal(scenarioVerdict(scenarioById('E1'), { mode: 'live', rows: [], liveDone: true }).tone, 'fallback');
});

test('banner: above the graph, texts per mode, colour on the border and the icon only', () => {
  for (const k of ['result.kicker.expected', 'result.kicker.diverged', 'result.detail.simulate', 'result.detail.live',
    'result.detail.wallet', 'result.diverged.title', 'result.diverged.detail']) assert.ok(COPY[k], k);
  for (const s of SCENARIOS) assert.ok(COPY[`picker.outcome.${s.id}`], s.id);
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /<ResultBanner verdict=\{verdict\}/);
  assert.match(screen, /walletOver: Boolean\(wallet\.closed \|\| wallet\.ended\)/);
  const css = read('apps', 'web', 'src', 'styles.css');
  assert.match(css, /\.result-banner\.tone-diverged \{ --result: var\(--oe-danger\); \}/);
  assert.doesNotMatch(css, /\.result-(title|detail|kicker) \{[^}]*color: var\(--result\)/, 'never text in the alert colour');
});

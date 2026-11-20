// Measured figures of the cockpit: `loop-metrics.mjs --app` writes only numbers and a date (no URL or address),
// and the cockpit shows the "Measured on N on-chain runs…" line only when something was measured.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { APP_JSON, appMetrics } from '../scripts/loop-metrics.mjs';
import { formatDuration, measuredLine, measuredParts } from '../apps/web/src/logic/loop-metrics.js';

const addr = (c) => `0x${c.repeat(40)}`;
const hash = (c) => `0x${c.repeat(64)}`;

// computeMetrics output (real shape), with addresses, hashes and labels that must not reach the app.
const metrics = () => ({
  subgraph: { block: 70, timestamp: 1234, deployment: 'QmFake', hasIndexingErrors: false },
  total: {
    escrows: 21,
    reactiveRelease: { n: 12, median: 96.5, p90: 171, min: 60, max: 200 },
    cronRefund: { n: 6, median: 120, p90: 300, min: 40, max: 320 },
    refundsWithoutHumanSigner: 6,
    fraudAttempts: 4,
    fraudRejectedOnChain: 4,
  },
  stacks: {
    main: { label: 'main stack', escrows: 15, refundsWithoutHumanSigner: 5, manualRefunds: 0, fallbackReleases: 0 },
    e1: { label: 'E1 (Reactive down)', escrows: 3, refundsWithoutHumanSigner: 0, manualRefunds: 2, fallbackReleases: 1 },
    e4: { label: 'E4 (Reactive out of funds)', escrows: 3, refundsWithoutHumanSigner: 1, manualRefunds: 0, fallbackReleases: 0 },
  },
  fraud: [{ scenario: 'S3', step: 'S3.forged', reason: 'InvalidSignature', tx: hash('8'), confirmedFailed: true }],
  escrows: [{ stack: 'main', id: '1', scenarios: ['S1'], status: 'RELEASED', kind: 'reactive-release', seconds: 96 }],
  callbackProxy: addr('a'),
  blockRange: { min: 10, max: 61 },
});

// Example of an apps/web/src/data/loop-metrics.json file (the real one is generated after the replays).
const EXAMPLE = Object.freeze(appMetrics(metrics(), '2026-11-20T09:30:00.000Z'));

/** Every leaf of a JSON object. */
const leaves = (node, path = '', out = []) => {
  if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) leaves(v, `${path}.${k}`, out);
  else out.push([path, node]);
  return out;
};

test('--app: numbers and date only, no URL, address, hash or label', () => {
  assert.deepEqual(EXAMPLE, {
    generatedAt: '2026-11-20T09:30:00.000Z',
    escrows: 21,
    release: { n: 12, median: 96.5, p90: 171 },
    refunds: { cron: 6, total: 6 },
    forged: { rejected: 4, attempts: 4 },
  });
  for (const [path, v] of leaves(EXAMPLE)) {
    if (path === '.generatedAt') assert.match(v, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    else assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v)), `${path} must be a number`);
  }
  const text = JSON.stringify(EXAMPLE);
  assert.doesNotMatch(text, /0x[0-9a-fA-F]{8}/);
  assert.doesNotMatch(text, /https?:|Qm|stack|InvalidSignature/);
  assert.equal(APP_JSON, 'apps/web/src/data/loop-metrics.json');
});

test('--app: CRON refunds counted on the stacks where Reactive runs (E1 excluded), manual ones in the denominator', () => {
  const m = metrics();
  m.stacks.main.manualRefunds = 1;
  assert.deepEqual(appMetrics(m, 'x').refunds, { cron: 6, total: 7 });
  const empty = appMetrics({}, '2026-11-20T00:00:00Z');
  assert.deepEqual(empty, { generatedAt: '2026-11-20T00:00:00Z', escrows: 0, release: { n: 0, median: null, p90: null }, refunds: { cron: 0, total: 0 }, forged: { rejected: 0, attempts: 0 } });
});

test('durations: seconds under a minute, minutes with one decimal above', () => {
  assert.equal(formatDuration(45.4), '45 s');
  assert.equal(formatDuration(96.5), '1.6 min');
  assert.equal(formatDuration(120), '2 min');
  assert.equal(formatDuration(null), null);
  assert.equal(formatDuration(-1), null);
  assert.equal(formatDuration(NaN), null);
});

test('measured line: the text of the hero and of the help', () => {
  assert.equal(
    measuredLine(EXAMPLE),
    'Measured on 21 on-chain runs: release in 1.6 min (median of 12 releases) · 6/6 refunds by CRON · 4/4 forged proofs rejected',
  );
  const m = measuredParts(EXAMPLE);
  assert.equal(m.p90, '2.9 min');
  assert.equal(m.minutes, true);
  assert.equal(m.date, '2026-11-20');
});

test('measured line: missing, empty or malformed → nothing shown; a part at zero is omitted', () => {
  for (const bad of [null, undefined, {}, [], 'x', { escrows: 0, refunds: { cron: 1, total: 1 } }, appMetrics({}, 'x')]) {
    assert.equal(measuredParts(bad), null, JSON.stringify(bad));
    assert.equal(measuredLine(bad), null);
  }
  const noRelease = { ...EXAMPLE, release: { n: 0, median: null, p90: null } };
  assert.equal(measuredLine(noRelease), 'Measured on 21 on-chain runs: 6/6 refunds by CRON · 4/4 forged proofs rejected');
  assert.equal(measuredParts(noRelease).p90, null);
  assert.equal(measuredParts(noRelease).minutes, false);
  assert.equal(measuredLine({ ...EXAMPLE, refunds: { cron: 7, total: 6 } }).includes('refunds'), false, 'never more CRON refunds than refunds');
  assert.equal(measuredParts({ ...EXAMPLE, release: { n: 3, median: 40, p90: 50 } }).minutes, false, 'no "minutes" if the median is under a minute');
});

test('the data file, if it exists, follows the same contract', () => {
  const file = join(ROOT, APP_JSON);
  if (!existsSync(file)) return;
  const data = JSON.parse(readFileSync(file, 'utf8'));
  for (const [path, v] of leaves(data)) {
    if (path === '.generatedAt') assert.equal(typeof v, 'string');
    else assert.ok(v === null || typeof v === 'number', `${path} must be a number`);
  }
  assert.doesNotMatch(JSON.stringify(data), /0x[0-9a-fA-F]{8}|https?:/);
});

test('the cockpit reads the file through a glob (missing is tolerated) and shows the line in the hero and the help', () => {
  const read = (p) => readFileSync(join(ROOT, 'apps', 'web', 'src', p), 'utf8');
  assert.match(read('components/MeasuredLine.jsx'), /import\.meta\.glob\('\.\.\/data\/loop-metrics\.json'/);
  assert.match(read('components/ScenarioPicker.jsx'), /<MeasuredHero \/>/);
  assert.match(read('components/HelpButton.jsx'), /k === 'tech' && <MeasuredHelp \/>/);
});

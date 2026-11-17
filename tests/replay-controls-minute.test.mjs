// The time of the replay cursor ('Minute N' in Real run, 'Week N' in Simulate) sits in the row of the replay controls,
// right after 'Step n of m', and nowhere else: the plan timeline no longer shows it on its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t } from '../apps/web/src/copy/en.js';
import { replayTimeLabel, WEEK_SEC } from '../apps/web/src/logic/plan.js';

const src = (name) => readFileSync(new URL(`../apps/web/src/components/${name}`, import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('replayTimeLabel: minute of the real run, week of the simulated schedule, empty when unknown', () => {
  const real = { startedAt: 1000, endedAt: 4000 };
  assert.equal(replayTimeLabel({ real, nowSec: 1000 + 12 * 60 + 59 }), 'Minute 12');
  assert.equal(replayTimeLabel({ real, nowSec: 900 }), 'Minute 0');
  const timeline = { start: 0, end: 10 * WEEK_SEC };
  assert.equal(replayTimeLabel({ timeline, nowSec: 3.5 * WEEK_SEC }), 'Week 3');
  assert.equal(replayTimeLabel({ timeline, nowSec: null }), '');
  assert.equal(replayTimeLabel({ timeline: { start: null }, nowSec: 5 }), '');
  assert.equal(t('plan.timeline.nowMinute', { n: 4 }), 'Minute 4');
});

test('ReplayControls renders the time label inside its group, right after "Step n of m"', () => {
  const controls = src('ReplayControls.jsx');
  assert.match(controls, /function ReplayControls\(\{[^}]*timeLabel = ''/);
  const group = controls.slice(controls.indexOf('<div className="replay-controls"'), controls.indexOf('</div>', controls.indexOf('<div className="replay-controls"')));
  assert.ok(group.length > 0, 'the group of the controls');
  assert.match(group, /<span className="replay-position">\{position\}<\/span>\s*\{timeLabel && <span className="replay-time">\{timeLabel\}<\/span>\}\s*$/);
  assert.equal((controls.match(/replay-time/g) ?? []).length, 1);
});

test('the plan timeline no longer renders the minute label; the plan screen hands it to the controls', () => {
  const timeline = src('PlanTimeline.jsx');
  assert.doesNotMatch(timeline, /plan-now/);
  assert.doesNotMatch(timeline, /plan\.timeline\.nowMinute|plan\.timeline\.now'/);
  assert.doesNotMatch(timeline, /nowMinute|nowWeek/);
  const screen = src('PlanScreen.jsx');
  assert.doesNotMatch(screen, /nowMinute=|nowWeek=/);
  assert.match(screen, /<ReplayControls[^>]*timeLabel=\{replayTimeLabel\(\{ real, timeline, nowSec \}\)\}/);
  assert.doesNotMatch(screen, /plan\.timeline\.nowMinute/);
  // The label key is read in one place only: logic/plan.js replayTimeLabel.
  const all = ['PlanTimeline.jsx', 'PlanScreen.jsx', 'ReplayControls.jsx', 'PlanLevels.jsx', 'PlanStepCard.jsx'].map(src).join('\n');
  assert.doesNotMatch(all, /nowMinute'/);
});

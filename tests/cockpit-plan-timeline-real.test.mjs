// The Real run timeline of P1 at the real scale of the run (a few minutes on
// testnet), every event at its true time and every step with its true deadline; Simulate stays in weeks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveEscrowTimes } from '../apps/web/src/logic/live-scenarios.js';
import {
  compressedTimeline, createPlanLiveSource, planEscrows, planEscrowsFromFixture, planRealTimeline, realDeadlineLabel,
  realRunWindow, realTieStep, timelinePosition,
} from '../apps/web/src/logic/plan.js';
import { ESCROW_FIELDS } from '../apps/web/src/logic/queries.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';
import { P1_IDS, p1LiveResponse, RUN_START } from './cockpit-plan-live-p1.mjs';
import { read, readFixture } from './cockpit-scenario-helpers.mjs';

const noSchedule = () => () => {};

async function liveEvents() {
  const response = p1LiveResponse();
  const { fetch, calls } = countingFetch(response);
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return { got, response, calls };
}

test('the live query reads Escrow.deadline (schema field) and live-scenarios exposes the real times', async () => {
  assert.ok(ESCROW_FIELDS.includes('deadline'));
  const { got, response, calls } = await liveEvents();
  assert.match(calls[0].body.query, /\bdeadline\b/);
  const times = liveEscrowTimes(got, P1_IDS);
  assert.deepEqual(times.map((x) => x.escrowId), P1_IDS);
  times.forEach((x, i) => {
    const e = response.data.escrows[i];
    assert.equal(x.lockedAt, Number(e.lockedAt));
    assert.equal(x.deadline, Number(e.deadline));
    assert.equal(x.closedAt, Number(e.closedAt));
    assert.equal(x.verifiedAt, e.verifiedAt === null ? null : Number(e.verifiedAt));
  });
});

test('Escrow.deadline is a field of the subgraph schema and is set by the mapping (EscrowTermsSet, DeadlineExtended)', async () => {
  const { readFileSync } = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const schema = readFileSync(new URL('packages/subgraph/schema.graphql', root), 'utf8');
  const entity = schema.match(/type\s+Escrow\s+@entity\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(entity, 'entity Escrow found in packages/subgraph/schema.graphql');
  const fields = new Set([...entity[1].matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/gm)].map((m) => m[1]));
  assert.match(entity[1], /^\s*deadline\s*:\s*BigInt\b/m, 'Escrow.deadline: BigInt');
  // Every field read by the live query exists on the entity: the Real run query cannot fail on an unknown field.
  for (const f of ESCROW_FIELDS) assert.ok(fields.has(f), `Escrow.${f} is in the schema`);
  const mapping = readFileSync(new URL('packages/subgraph/src/dao-escrow.ts', root), 'utf8');
  const handler = (name) => {
    const m = mapping.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`));
    assert.ok(m, `${name} in the mapping`);
    return m[0];
  };
  assert.match(handler('handleEscrowTermsSet'), /escrow\.deadline\s*=\s*event\.params\.deadline/);
  assert.match(handler('handleDeadlineExtended'), /escrow\.deadline\s*=\s*event\.params\.newDeadline/);
  const yaml = readFileSync(new URL('packages/subgraph/subgraph.yaml', root), 'utf8');
  assert.match(yaml, /EscrowTermsSet\(indexed uint256,indexed address,uint64\)[\s\S]*?handler:\s*handleEscrowTermsSet/);
});

test('planRealTimeline — x in [0,1] at the real scale, strictly increasing per escrow, true deadlines, caption', async () => {
  const { got, response } = await liveEvents();
  const records = planEscrows(got, P1_IDS);
  const real = planRealTimeline({ plan: PLAN_P1, escrows: records });
  assert.ok(real);
  assert.equal(real.startedAt, RUN_START, 'first FundsLocked');
  const closes = response.data.escrows.map((e) => Number(e.closedAt));
  const deadlines = response.data.escrows.map((e) => Number(e.deadline));
  // The run ends at its last closing event; deadlines never stretch it.
  assert.equal(real.endedAt, Math.max(...closes));
  assert.equal(real.durationSec, real.endedAt - real.startedAt);
  assert.ok(real.durationSec < 3600, 'a few minutes');
  assert.equal(real.items.length, 5);
  const allX = [];
  real.items.forEach((item, i) => {
    assert.equal(item.escrowId, P1_IDS[i]);
    assert.equal(item.stage, PLAN_P1.steps[i].key);
    const xs = item.events.map((e) => e.x);
    for (let k = 1; k < xs.length; k += 1) assert.ok(xs[k] > xs[k - 1], `${item.stage}: x strictly increasing`);
    assert.equal(new Set(xs).size, xs.length, 'distinct');
    for (const e of item.events) {
      assert.ok(e.x >= 0 && e.x <= 1);
      // No two events of one P1 escrow share a second: every x is EXACTLY proportional to the real time.
      assert.equal(e.x, (e.at - real.startedAt) / real.durationSec, 'proportional to the real time');
    }
    assert.equal(typeof item.deadline, 'number', 'numeric deadline');
    assert.equal(item.deadline, deadlines[i]);
    assert.ok(item.deadlineX >= 0 && item.deadlineX <= 1);
    allX.push(...xs, item.deadlineX);
    assert.doesNotMatch(realDeadlineLabel(item.deadline, real.startedAt), /—/, 'a real deadline, never "—"');
  });
  assert.equal(Math.min(...real.items.flatMap((it) => it.events.map((e) => e.x))), 0);
  assert.equal(Math.max(...allX), 1);
  const minutes = Math.max(1, Math.round(real.durationSec / 60));
  assert.equal(real.caption, `Real run: ${minutes} min on testnet, shown as the building schedule`);
  assert.match(real.caption, /^Real run: \d+ min on testnet/);
});

test('tie rule: events of one escrow in the same second — order kept, spread by realTieStep, exact otherwise', () => {
  const start = 1794778476;
  const ev = (name, timestamp) => ({ name, txHash: null, chain: 'sepolia', timestamp });
  // Escrow A: proof then EscrowVerified in the same block second; escrow B: release and the end of the run tied.
  const a = { escrowId: '1', deadline: start + 600, events: [ev('FundsLocked', start), ev('MilestoneVerified', start + 120), ev('EscrowVerified', start + 120), ev('FundsReleased', start + 180)] };
  const b = { escrowId: '2', deadline: start + 900, events: [ev('FundsLocked', start + 30), ev('MilestoneVerified', start + 900), ev('FundsReleased', start + 900)] };
  const real = planRealTimeline([a, b]);
  const span = 900;
  assert.equal(real.durationSec, span);
  const tie = realTieStep(span);
  assert.equal(tie, 1e-4, 'capped at 1e-4 of the width (a tenth of a second would be 1/9000 here)');
  assert.equal(realTieStep(100000), 1 / 1000000, 'a tenth of a second of a long run');
  const [ia, ib] = real.items;
  assert.deepEqual(ia.events.map((e) => e.type), ['FundsLocked', 'MilestoneVerified', 'EscrowVerified', 'FundsReleased']);
  assert.deepEqual(ia.events.map((e) => e.x), [0, 120 / span, 120 / span + tie, 180 / span], 'forward spread from the true place');
  assert.deepEqual(ib.events.map((e) => e.x), [30 / span, 1 - tie, 1], 'backward spread at the end of the run');
  for (const it of real.items) {
    const xs = it.events.map((e) => e.x);
    for (let k = 1; k < xs.length; k += 1) assert.ok(xs[k] > xs[k - 1]);
    for (const e of it.events) assert.ok(Math.abs(e.x - (e.at - start) / span) <= tie, 'at most one tie step from the true time');
  }
  assert.equal(Math.min(...real.items.flatMap((it) => it.events.map((e) => e.x))), 0);
  assert.equal(Math.max(...real.items.flatMap((it) => it.events.map((e) => e.x))), 1);
  assert.equal(realTieStep(10), 1e-4, 'never more than 1e-4 of the width');
});

test('the step cards show the true deadline (clock time, minute of the run)', () => {
  const label = realDeadlineLabel(RUN_START + 300, RUN_START);
  assert.match(label, /^\d{2}:\d{2} · min 5$/);
  assert.equal(realDeadlineLabel(null, RUN_START), '—');
  const card = read('apps', 'web', 'src', 'components', 'PlanStepCard.jsx');
  assert.match(card, /realDeadlineLabel\(/);
  const tl = read('apps', 'web', 'src', 'components', 'PlanTimeline.jsx');
  assert.match(tl, /real\.caption/);
  assert.match(tl, /layoutTimeline\(/);
  assert.match(read('apps', 'web', 'src', 'logic', 'plan-timeline.js'), /realRunWindow\(/, 'the pixel layout keeps the real-run window');
  assert.match(read('apps', 'web', 'src', 'components', 'PlanScreen.jsx'), /planRealTimeline\(/);
});

/** P1 response with the real one-hour deadlines of the paid steps (the heating step: deadline passed, CRON refund). */
function p1OneHourDeadlines() {
  const response = p1LiveResponse();
  for (const e of response.data.escrows) {
    if (e.status === 'RELEASED') e.deadline = String(Number(e.lockedAt) + 3600);
    else e.closedAt = String(Number(e.deadline) + 90);
  }
  return response;
}

test('with one-hour deadlines, the announced duration = first lock → last closing event, never 61 min', async () => {
  const response = p1OneHourDeadlines();
  const { fetch } = countingFetch(response);
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  const records = planEscrows(got, P1_IDS);
  const win = realRunWindow(records);
  const firstLock = Math.min(...response.data.escrows.map((e) => Number(e.lockedAt)));
  const lastClose = Math.max(...response.data.escrows.map((e) => Number(e.closedAt)));
  const lastDeadline = Math.max(...response.data.escrows.map((e) => Number(e.deadline)));
  assert.equal(win.startTs, firstLock);
  assert.equal(win.endTs, lastClose);
  assert.ok(lastDeadline - firstLock >= 3600, 'the deadlines reach one hour after the lock');
  assert.equal(win.minutes, Math.round((lastClose - firstLock) / 60));
  assert.ok(win.minutes < 30, `${win.minutes} min, well under 60`);
  const real = planRealTimeline({ plan: PLAN_P1, escrows: records });
  assert.equal(real.endedAt, lastClose);
  assert.equal(real.caption, `Real run: ${win.minutes} min on testnet, shown as the building schedule`);
  assert.doesNotMatch(real.caption, /61 min/);
});

test('the last event sits at x = 1; later deadlines are off scale, bounded to 1, window unchanged', async () => {
  const response = p1OneHourDeadlines();
  const { fetch } = countingFetch(response);
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  const records = planEscrows(got, P1_IDS);
  const win = realRunWindow(records);
  const before = { ...win };
  assert.deepEqual({ ...timelinePosition(win.endTs, win) }, { x: 1, offScale: false });
  assert.deepEqual({ ...timelinePosition(win.startTs, win) }, { x: 0, offScale: false });
  for (const e of response.data.escrows) {
    const pos = timelinePosition(Number(e.deadline), win);
    if (Number(e.deadline) > win.endTs) {
      assert.equal(pos.offScale, true);
      assert.equal(pos.x, 1);
    } else assert.equal(pos.offScale, false);
  }
  assert.deepEqual({ ...win }, before, 'the window is not modified');
  const real = planRealTimeline({ plan: PLAN_P1, escrows: records });
  const paid = real.items.filter((it, i) => response.data.escrows[i].status === 'RELEASED');
  assert.ok(paid.length === 4 && paid.every((it) => it.deadlineOffScale && it.deadlineX === 1));
  // The cards keep the true deadline (one hour after the lock).
  real.items.forEach((it, i) => assert.equal(it.deadline, Number(response.data.escrows[i].deadline)));
  assert.match(realDeadlineLabel(paid[0].deadline, real.startedAt), /· min 60$/);
  // No closing event yet: the end is the last known event.
  const open = realRunWindow([{ lockedAt: 100, events: [{ name: 'FundsLocked', timestamp: 100 }, { name: 'MilestoneVerified', timestamp: 400 }] }]);
  assert.deepEqual({ ...open }, { startTs: 100, endTs: 400, minutes: 5 });
  assert.equal(realRunWindow([]), null);
  const tl = read('apps', 'web', 'src', 'components', 'PlanTimeline.jsx');
  assert.match(tl, /is-offscale/);
});

test('Simulate keeps the timeline in weeks, without any "Real run" caption', () => {
  const escrows = planEscrowsFromFixture(PLAN_P1, readFixture('p1.json'));
  const tl = compressedTimeline(PLAN_P1, escrows);
  assert.equal(tl.weeks, 10);
  assert.equal(tl.caption, undefined);
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  assert.match(screen, /live \? planRealTimeline/, 'real timeline only in Real run');
  assert.equal(planRealTimeline([]), null);
});

// Timeline of the signed plan (logic/signed-plan-timeline.js, components/SignedPlanTimeline.jsx, its CSS and its copy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planTimeline } from '../apps/web/src/logic/signed-plan-timeline.js';
import { hasCopy } from '../apps/web/src/copy/en.js';

const H = '0x' + '11'.repeat(20);
const T = '0x' + '22'.repeat(20);
const P = '0x' + '33'.repeat(20);
const DECIMALS = 6;
const COMPONENT = new URL('../apps/web/src/components/SignedPlanTimeline.jsx', import.meta.url);
const CSS = new URL('../apps/web/src/signed-plan-timeline.css', import.meta.url);
const LOGIC = new URL('../apps/web/src/logic/signed-plan-timeline.js', import.meta.url);

/** Plan of the brief: one step of 0.20, planned at minute 3, final at minute 10, 2 tranches of 5 % every 2 minutes. */
const plan = Object.freeze({
  v: 1,
  chainId: 11155111,
  escrow: '0x' + '44'.repeat(20),
  name: 'Kitchen',
  homeowner: H,
  trade: T,
  approver: P,
  steps: [{ label: 'Cabinet', amount: '0.20', plannedMinutes: 3, finalMinutes: 10 }],
  penalty: { tranches: 2, percent: 5, everyMinutes: 2 },
  revision: 1,
  previous: null,
});

const twoSteps = Object.freeze({
  ...plan,
  steps: [
    { label: 'Cabinet', amount: '0.20', plannedMinutes: 3, finalMinutes: 10 },
    { label: 'Floor', amount: '0.40', plannedMinutes: 20, finalMinutes: 40 },
  ],
});

test('the escrows sit at their dates on the axis, with their amounts', () => {
  const view = planTimeline(plan, DECIMALS);
  assert.equal(view.axis.endMinute, 10);
  assert.deepEqual(view.axis.points.map((p) => p.minute), [3, 5, 10]);
  assert.deepEqual(view.axis.points.map((p) => p.amountBaseUnits), [10_000n, 10_000n, 180_000n]);
  assert.deepEqual(view.axis.points.map((p) => p.kind), ['tranche', 'tranche', 'main']);
  assert.deepEqual(view.axis.points.map((p) => p.n), [2, 3, 1]);
  assert.deepEqual(view.axis.points.map((p) => p.state), ['planned', 'planned', 'planned']);
});

test('the lock comes after the three signatures, in role order', () => {
  const view = planTimeline(plan, DECIMALS);
  assert.deepEqual(view.before.map((b) => b.id), ['sign.homeowner', 'sign.trade', 'sign.approver', 'lock']);
  assert.deepEqual(view.before.map((b) => b.kind), ['sign', 'sign', 'sign', 'lock']);
  assert.equal(view.before[0].role, 'homeowner');
});

test('statuses give each point its state, in ladder order', () => {
  const view = planTimeline(plan, DECIMALS, { statuses: ['PAID', 'REFUNDED', 'APPROVED'] });
  const byId = Object.fromEntries(view.axis.points.map((p) => [p.id, p.state]));
  assert.deepEqual(byId, { 'escrow-1': 'done', 'escrow-2': 'late', 'escrow-3': 'now' });
  const other = planTimeline(plan, DECIMALS, { statuses: ['LOCKED', 'DEADLINE_PASSED', null] });
  assert.deepEqual(other.axis.points.map((p) => p.state), ['planned', 'planned', 'planned']);
  const short = planTimeline(plan, DECIMALS, { statuses: ['PAID'] });
  assert.equal(short.axis.points.find((p) => p.n === 1).state, 'done');
  assert.equal(short.axis.points.find((p) => p.n === 2).state, 'planned');
});

test('segments: paid in full, then each lost tranche, then the final date', () => {
  const view = planTimeline(plan, DECIMALS);
  const segs = view.axis.segments.map((s) => [s.fromMinute, s.toMinute, s.lostPercent]);
  assert.deepEqual(segs, [[0, 3, 0], [3, 5, 5], [5, 10, 10]]);
  assert.equal(view.axis.segments[0].label, 'Paid in full');
  assert.equal(view.axis.segments[1].label, 'Tranches returned: 5% of each step');
  assert.equal(view.axis.segments[2].label, 'Until the final date');
});

test('a plan without tranches has a paid-in-full phase and a final-date phase', () => {
  const none = Object.freeze({ ...plan, penalty: { tranches: 0, percent: 5, everyMinutes: 2 } });
  const view = planTimeline(none, DECIMALS);
  assert.deepEqual(view.axis.points.map((p) => [p.kind, p.minute]), [['main', 10]]);
  assert.deepEqual(view.axis.segments.map((s) => [s.fromMinute, s.toMinute, s.lostPercent]), [[0, 3, 0], [3, 10, 0]]);
});

test('several steps: points sorted by minute, endMinute is the latest final date', () => {
  const view = planTimeline(twoSteps, DECIMALS);
  assert.equal(view.axis.endMinute, 40);
  const minutes = view.axis.points.map((p) => p.minute);
  assert.deepEqual(minutes, [...minutes].sort((a, b) => a - b));
  assert.equal(view.axis.points.length, 6);
});

test('an invalid plan has no timeline', () => {
  assert.equal(planTimeline({ ...plan, steps: [] }, DECIMALS), null);
  assert.equal(planTimeline(null, DECIMALS), null);
});

test('the result and its lists are frozen', () => {
  const view = planTimeline(plan, DECIMALS);
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(view.axis.points), true);
  assert.equal(Object.isFrozen(view.axis.segments[0]), true);
});

test('every copy key of the timeline exists', () => {
  const sources = [COMPONENT, LOGIC].map((url) => readFileSync(url, 'utf8')).join('\n');
  const keys = new Set(sources.match(/'signed\.timeline\.[\w.]+'/g).map((k) => k.slice(1, -1)));
  assert.ok(keys.size >= 15);
  for (const key of keys) assert.equal(hasCopy(key), true, key);
});

test('the component renders nothing for an invalid plan and shows the textual list', () => {
  const src = readFileSync(COMPONENT, 'utf8');
  assert.match(src, /validateSignedPlan\(plan/);
  assert.match(src, /return null/);
  assert.match(src, /import '\.\.\/signed-plan-timeline\.css'/);
  assert.match(src, /<ul className="signed-timeline-points">/);
  assert.match(src, /aria-hidden="true"/);
  assert.match(src, /aria-labelledby="signed-timeline-title"/);
});

test('the component and its CSS hold no literal address, URL or colour', () => {
  for (const url of [COMPONENT, LOGIC, CSS]) {
    const text = readFileSync(url, 'utf8');
    assert.equal(/0x[0-9a-fA-F]{40}/.test(text), false, url.pathname);
    assert.equal(/https?:\/\//.test(text), false, url.pathname);
  }
  const css = readFileSync(CSS, 'utf8');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(css), false);
  assert.match(css, /var\(--oe-state-refunded\)/);
});

test('the timeline text has no forbidden word', () => {
  const copy = readFileSync(new URL('../apps/web/src/copy/signed/timeline.js', import.meta.url), 'utf8');
  assert.equal(/\bsigner\b|\bDAO\b|\bbeneficiary\b/.test(copy), false);
});

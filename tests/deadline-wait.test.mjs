// A step past its deadline and not refunded yet says so honestly: 'waiting for the cron' with the time since the
// deadline, instead of a frozen status. Pure logic (logic/deadline-wait.js) and the rendered badge of the step card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { deadlineWait, formatSinceDeadline, planCronNoteKey, stepCronWait } from '../apps/web/src/logic/deadline-wait.js';
import { planEscrowsFromFixture, planView } from '../apps/web/src/logic/plan.js';
import { MAIN_PLAN_ID, planById } from '../apps/web/src/logic/scenarios.js';
import { readFixture } from './cockpit-scenario-helpers.mjs';
import StepStatusBadge from '../apps/web/src/components/StepStatusBadge.js';
import { importComponent, render } from './render-jsx.mjs';

const WAITING = 'Deadline passed · waiting for the cron (usually a few minutes)';

test('deadlineWait: LOCKED past its deadline waits, with the elapsed seconds', () => {
  assert.deepEqual({ ...deadlineWait({ state: 1, deadline: 1000, now: 1420 }) }, { waiting: true, elapsedSec: 420 });
  assert.deepEqual({ ...deadlineWait({ state: STATE.VERIFIED, deadline: 1000, now: 1001 }) }, { waiting: true, elapsedSec: 1 });
  assert.deepEqual({ ...deadlineWait({ state: 'LOCKED', deadline: '1000', now: 1060 }) }, { waiting: true, elapsedSec: 60 });
  assert.deepEqual({ ...deadlineWait({ state: 1, deadline: 1000n, now: 1060 }) }, { waiting: true, elapsedSec: 60 });
});

test('deadlineWait: no wait before or at the deadline, nor once released or refunded', () => {
  assert.equal(deadlineWait({ state: 1, deadline: 1000, now: 1000 }).waiting, false);
  assert.equal(deadlineWait({ state: 1, deadline: 1000, now: 900 }).waiting, false);
  assert.equal(deadlineWait({ state: 4, deadline: 1000, now: 999 }).waiting, false);
  assert.equal(deadlineWait({ state: 2, deadline: 1000, now: 5000 }).waiting, false);
  assert.equal(deadlineWait({ state: 3, deadline: 1000, now: 5000 }).waiting, false);
  assert.equal(deadlineWait({ state: STATE.RELEASED, deadline: 1000, now: 5000 }).elapsedSec, 0);
  assert.equal(deadlineWait({ state: 1, deadline: null, now: 5000 }).waiting, false);
  assert.equal(deadlineWait({ state: 1, deadline: 1000, now: Number.NaN }).waiting, false);
  assert.equal(deadlineWait({ state: null, deadline: 1000, now: 5000 }).waiting, false);
});

test('elapsed time in English: seconds, whole minutes (rounded down), hours, days', () => {
  assert.equal(formatSinceDeadline(42), '42 s since deadline');
  assert.equal(formatSinceDeadline(420), '7 min since deadline');
  assert.equal(formatSinceDeadline(479), '7 min since deadline');
  assert.equal(formatSinceDeadline(3600 * 2 + 5), '2 h since deadline');
  assert.equal(formatSinceDeadline(86400 * 3), '3 d since deadline');
  assert.equal(COPY['cron.waiting'], WAITING);
});

test('stepCronWait: only a LOCKED step waits for the cron; the merged status wins', () => {
  const step = { status: 'DEADLINE_PASSED', state: 1, deadline: 1000 };
  const w = stepCronWait(step, 1420);
  assert.equal(w.waiting, true);
  assert.equal(w.text, WAITING);
  assert.equal(w.since, '7 min since deadline');
  // Chain state merged by 'Your wallet': already refunded or paid, no wait even if the index still says LOCKED.
  assert.equal(stepCronWait({ ...step, status: 'REFUNDED' }, 1420).waiting, false);
  assert.equal(stepCronWait({ ...step, status: 'PAID' }, 1420).waiting, false);
  // Approved past the deadline: waits for its release, not for a refund. DAOEscrow.refundExpired skips an escrow whose
  // proof is verified (CallbackSkipped) and refund reverts with MilestoneAlreadyVerified: the cron never refunds it.
  assert.equal(stepCronWait({ status: 'APPROVED', state: 4, deadline: 1000 }, 1420).waiting, false);
  assert.equal(stepCronWait({ status: 'LOCKED', state: 1, deadline: 1000 }, 900).waiting, false);
  assert.equal(planCronNoteKey([step], 1420), 'cron.delay');
  assert.equal(planCronNoteKey([step], 900), null);
});

test('rendered badge of a LOCKED step past its deadline: waiting text and elapsed time, no frozen status', () => {
  const step = { status: 'DEADLINE_PASSED', state: 1, deadline: 1000 };
  const wait = stepCronWait(step, 1420);
  const html = renderToStaticMarkup(createElement(StepStatusBadge, { statusText: wait.text, wait }));
  assert.ok(html.includes(WAITING.replace('&', '&amp;')), html);
  assert.match(html, /7 min/);
  assert.ok(html.includes(t('cron.delay')), 'the honest delay of the cron is on the card');
  // The old frozen badge (a bare 'Deadline passed') is gone.
  assert.doesNotMatch(html, /role="status">Deadline passed</);
  assert.doesNotMatch(html, />Deadline passed<\/p>/);
  // A step that does not wait keeps its plain status.
  const plain = renderToStaticMarkup(createElement(StepStatusBadge, { statusText: 'Paid', wait: stepCronWait({ status: 'PAID', state: 2, deadline: 1000 }, 1420) }));
  assert.equal(plain, '<p class="plan-card-badge" role="status">Paid</p>');
});

test('P1 replay: the heating step, between its deadline and the cron refund, waits for the cron', () => {
  const plan = planById(MAIN_PLAN_ID);
  const fixture = readFixture(plan.fixture);
  const full = planEscrowsFromFixture(plan, fixture);
  const refunded = full.find((e) => e && e.events.some((ev) => ev.name === 'FundsRefunded'));
  assert.ok(refunded, 'P1 has a refund by the cron');
  const refundAt = refunded.events.find((ev) => ev.name === 'FundsRefunded').timestamp;
  assert.ok(refunded.deadline < refundAt, 'the cron refunds after the deadline');
  const now = refundAt - 1;
  const view = planView(plan, planEscrowsFromFixture(plan, fixture, { until: now }), now);
  const heating = view.steps.find((s) => s.key === 'filtration-heating');
  assert.equal(heating.status, 'DEADLINE_PASSED');
  const wait = stepCronWait(heating, now);
  assert.equal(wait.waiting, true);
  assert.equal(wait.elapsedSec, now - Number(heating.deadline));
  assert.equal(planCronNoteKey(view.steps, now), 'cron.delay');
  // Once refunded, no more wait.
  const after = planView(plan, planEscrowsFromFixture(plan, fixture, { until: refundAt }), refundAt);
  assert.equal(stepCronWait(after.steps.find((s) => s.key === 'filtration-heating'), refundAt).waiting, false);
});

test('rendered PlanStepCard of the LOCKED heating step past its deadline: waiting text, elapsed time, no frozen status', async () => {
  const PlanStepCard = await importComponent('components/PlanStepCard.jsx');
  const plan = planById(MAIN_PLAN_ID);
  const fixture = readFixture(plan.fixture);
  const refunded = planEscrowsFromFixture(plan, fixture).find((e) => e && e.events.some((ev) => ev.name === 'FundsRefunded'));
  const deadline = Number(refunded.deadline);
  const now = Number(refunded.events.find((ev) => ev.name === 'FundsRefunded').timestamp) - 1;
  assert.ok(now > deadline, 'past the deadline, not refunded yet');
  const since = formatSinceDeadline(now - deadline);
  assert.match(since, /^\d+ (s|min) since deadline$/);
  const view = planView(plan, planEscrowsFromFixture(plan, fixture, { until: now }), now);
  const index = view.steps.findIndex((s) => s.key === 'filtration-heating');
  const step = view.steps[index];
  assert.equal(step.status, 'DEADLINE_PASSED');
  const html = render(PlanStepCard, { step, index, nowSec: now });
  assert.ok(html.includes(WAITING.replace('&', '&amp;')), html);
  assert.ok(html.includes(since), html);
  assert.ok(html.includes(t('cron.delay')));
  // A step 7 minutes past its deadline reads '7 min since deadline' on the rendered card.
  const late = render(PlanStepCard, { step, index, nowSec: deadline + 420 });
  assert.ok(late.includes('7 min since deadline'), late);
  assert.doesNotMatch(html, />Deadline passed</, 'the old frozen label is gone');
  // Without the time (no cursor), the same card keeps its plain status.
  const frozen = render(PlanStepCard, { step, index, nowSec: null });
  assert.match(frozen, />Deadline passed</);
  assert.ok(!frozen.includes(WAITING.replace('&', '&amp;')));
});

test('the step card renders the badge with the wait, and passes the cursor time', () => {
  const card = readFileSync(new URL('../apps/web/src/components/PlanStepCard.jsx', import.meta.url), 'utf8');
  assert.match(card, /import StepStatusBadge from '\.\/StepStatusBadge\.js';/);
  assert.match(card, /const wait = stepCronWait\(step, nowSec\);/);
  assert.match(card, /<StepStatusBadge statusText=\{statusText\} wait=\{wait\} \/>/);
  assert.doesNotMatch(card, /className="plan-card-badge"/, 'the badge is rendered by StepStatusBadge only');
  const screen = readFileSync(new URL('../apps/web/src/components/PlanScreen.jsx', import.meta.url), 'utf8');
  assert.equal((screen.match(/nowSec=\{nowSec\}/g) ?? []).length, 2, 'both plan pages pass the time to the cards');
});

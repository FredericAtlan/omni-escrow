// The homeowner's approvals are counted apart from their other actions, in the final
// summary and in the home figures. A refund by the Reactive CRON counts 0 action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, summary } from '../apps/web/src/copy/en.js';
import {
  heroStats, isApproval, ownerActionsText, planEscrows, planEscrowsFromFixture, planOwnerActions, planView,
} from '../apps/web/src/logic/plan.js';
import { createPlanLiveSource } from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { fixtureEvents } from '../apps/web/src/logic/fixtures.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';
import { P1_IDS, p1LiveResponse } from './cockpit-plan-live-p1.mjs';
import { read, readFixture } from './cockpit-scenario-helpers.mjs';

const FIXTURE = readFixture('p1.json');
const END = Math.max(...FIXTURE.events.map((e) => e.timestamp)) + 1;
const noSchedule = () => () => {};

async function liveRecords() {
  const { fetch } = countingFetch(p1LiveResponse());
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: noSchedule });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return planEscrows(got, P1_IDS);
}

test('Simulate fixture p1.json — 5 approvals, 1 re-lock, 0 other action, the CRON refund counts 0', () => {
  const records = planEscrowsFromFixture(PLAN_P1, FIXTURE);
  assert.deepEqual({ ...planOwnerActions(records) }, { approvals: 5, otherActions: 0, refundActions: 0 });
  const view = planView(PLAN_P1, records, END);
  assert.deepEqual({ ...planOwnerActions(view) }, { approvals: 5, otherActions: 0, refundActions: 0 });
  assert.equal(view.totals.approvals, 5);
  assert.equal(view.totals.relocks, 1);
  assert.equal(view.totals.otherActions, 0);
  const heating = view.steps.find((s) => s.key === 'filtration-heating');
  assert.equal(heating.status, 'PAID');
  assert.equal(heating.history[0].status, 'REFUNDED');
  assert.equal(heating.history[0].refundedBy, 'cron');
  assert.equal(heating.ownerActions, 0, 'the CRON refund is not an action of the homeowner');
  assert.equal(heating.approved, true, 'the New heating installer is approved');
  assert.equal(ownerActionsText(5, 0, 1), '5 approvals · 1 re-lock · nothing else to do');
});

test('Real run of P1 (live subgraph shape) — 4 approvals, 0 other action', async () => {
  const records = await liveRecords();
  assert.deepEqual({ ...planOwnerActions(records) }, { approvals: 4, otherActions: 0, refundActions: 0 });
  const view = planView(PLAN_P1, records, 1900000000);
  assert.deepEqual(view.steps.map((s) => s.status), ['PAID', 'PAID', 'PAID', 'REFUNDED', 'PAID']);
  assert.deepEqual({ ...planOwnerActions(view) }, { approvals: 4, otherActions: 0, refundActions: 0 });
  const stats = heroStats(view, { live: true });
  const actions = stats.find((s) => s.key === 'ownerActions');
  assert.equal(actions.text, '4 approvals · nothing else to do', 'home figure');
  assert.equal(actions.approvals, 4);
  assert.equal(actions.value, 0);
});

test('summary text — "4 approvals · nothing else to do", other actions counted apart', () => {
  assert.equal(summary.ownerActions(4, 0), '4 approvals · nothing else to do');
  assert.equal(ownerActionsText(4, 0), '4 approvals · nothing else to do');
  assert.equal(summary.ownerActions(1, 0), '1 approval · nothing else to do');
  assert.equal(summary.ownerActions(4, 1), '4 approvals · 1 other action');
  assert.equal(summary.ownerActions(2, 3), '2 approvals · 3 other actions');
  assert.equal(summary.ownerActions(0, 0), 'no approval yet · nothing else to do');
});

test('extendDeadline and a manual refund are other actions, never approvals', () => {
  const evs = fixtureEvents(FIXTURE, ['4']).filter((e) => e.name !== 'FundsRefunded');
  const ext = { name: 'DeadlineExtended', escrowId: '4', txHash: null, timestamp: evs.at(-1).timestamp + 10, args: { newDeadline: '1899999999' } };
  const refund = { name: 'FundsRefunded', escrowId: '4', txHash: null, timestamp: 1899999999 + 10, args: { amount: '150000' } };
  const records = planEscrows([...evs, ext, refund], ['4'], { cronRefunds: new Set() });
  assert.deepEqual({ ...planOwnerActions(records) }, { approvals: 0, otherActions: 2, refundActions: 1 });
});

test('an approval needs the signer designated at the lock; a proof signed by anyone else is not counted', () => {
  const evs = fixtureEvents(FIXTURE, ['1']);
  const terms = evs.find((e) => e.name === 'EscrowTermsSet');
  const approver = terms.args.signer;
  const verified = evs.find((e) => e.name === 'MilestoneVerified');
  assert.equal(verified.args.signer, approver, 'p1.json: the homeowner approves');
  // Same escrow, MilestoneVerified signed by another address (submitter or signer of a third party).
  const other = `0x${'0'.repeat(36)}beef`;
  const forged = evs.map((e) => (e === verified ? { ...e, args: { ...e.args, signer: other } } : e));
  assert.deepEqual({ ...planOwnerActions(planEscrows(forged, ['1'])) }, { approvals: 0, otherActions: 0, refundActions: 0 });
  // Case differences do not matter; a different submitter does not matter either (the approval is the signature).
  const mixed = evs.map((e) => (e === verified ? { ...e, args: { ...e.args, signer: approver.toUpperCase().replace('0X', '0x'), submitter: other } } : e));
  assert.equal(planOwnerActions(planEscrows(mixed, ['1'])).approvals, 1);
  // Designated approver from MilestoneRegistered only (no EscrowTermsSet): still checked.
  const noTerms = forged.filter((e) => e.name !== 'EscrowTermsSet');
  assert.equal(planOwnerActions(planEscrows(noTerms, ['1'])).approvals, 0);
});

test('isApproval — compares when both are known; otherwise relies on ProofVerifier (forged proofs revert)', () => {
  const a = `0x${'0'.repeat(36)}da0a`;
  const b = `0x${'0'.repeat(36)}beef`;
  assert.equal(isApproval(a, a), true);
  assert.equal(isApproval(a, b), false);
  assert.equal(isApproval(null, a), true, 'Real run: per-event signer not in the live query');
  assert.equal(isApproval(a, null), true);
  // E6 fixture: the forged attempt emits no MilestoneVerified, only the valid proof does.
  const e6 = readFixture('e6.json');
  const mv = e6.events.filter((e) => e.event === 'MilestoneVerified');
  const terms = e6.events.filter((e) => e.event === 'EscrowTermsSet' || e.event === 'MilestoneRegistered');
  for (const m of mv) {
    const designated = terms.find((t) => String(t.args.escrowId) === String(m.args.escrowId))?.args.signer;
    if (designated && m.args.signer) assert.equal(isApproval(m.args.signer, designated), true, 'E6: only valid proofs are events');
  }
});

test('"Your actions after the lock: 0" is gone; the summary and the hero use the approvals text', () => {
  for (const v of Object.values(COPY)) assert.doesNotMatch(v, /Your actions after the lock/);
  const summaryJsx = read('apps', 'web', 'src', 'components', 'PlanSummary.jsx');
  // The summary component renders the lines of logic/plan.js summaryLines, whose actions line is ownerActionsText.
  assert.match(summaryJsx, /summaryLines\(/);
  assert.match(read('apps', 'web', 'src', 'logic', 'plan.js'), /line\('actions', [^\n]*ownerActionsText\(/);
  assert.doesNotMatch(summaryJsx, /\{totals\.ownerActions\}/);
  // The hero shows no figure at all (the approvals text lives on the pool project's screen).
  const hero = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
  assert.doesNotMatch(hero, /heroStats|ownerActions|String\(s\.value\)/);
  assert.match(readFileSync(new URL('../apps/web/src/components/PlanSummary.jsx', import.meta.url), 'utf8'), /tokenOptions\(/, 'amounts in the token');
});

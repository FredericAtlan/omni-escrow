// Plan P1 'Pool project': fixture p1.json, step states, budget vault, final summary, hero figures,
// compressed timeline and Proof links. Event names are checked against the frozen ABIs (packages/contracts/abi).
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { fixtureEvents, validateFixture } from '../apps/web/src/logic/fixtures.js';
import {
  compressedTimeline, cursorTime, formatPlanAmount, heroStats, isSettled, narrationAt, planEscrows, planEscrowsFromFixture, planView,
  shareTotal, STEP_STATUS, stepProofLinks, stepStatus, TIMELINE_EVENTS, WEEK_SEC,
} from '../apps/web/src/logic/plan.js';
import { PLAN_P1, planById, TRADES } from '../apps/web/src/logic/scenarios.js';
import { escrowToEvents } from '../apps/web/src/logic/sources/live-source.js';
import { ABI_EVENT_NAMES, fixtureProblems, mockStore, read, readFixture } from './cockpit-scenario-helpers.mjs';

const FIXTURE = readFixture('p1.json');
const ESCROWS = planEscrowsFromFixture(PLAN_P1, FIXTURE);
const END = Math.max(...FIXTURE.events.map((e) => e.timestamp)) + 1;
const VIEW = planView(PLAN_P1, ESCROWS, END);
const BUDGET = 1_000_000n;

test('P1 catalog: kind plan, five steps in the imposed order, shares 30/20/25/15/10, trades and expected outcome', () => {
  assert.equal(planById('P1'), PLAN_P1);
  assert.equal(PLAN_P1.kind, 'plan');
  assert.deepEqual(PLAN_P1.steps.map((s) => s.key), ['deposit', 'excavation', 'shell-liner', 'filtration-heating', 'handover']);
  assert.deepEqual(PLAN_P1.steps.map((s) => s.share), [0.30, 0.20, 0.25, 0.15, 0.10]);
  assert.equal(shareTotal(PLAN_P1), 1);
  assert.deepEqual(PLAN_P1.steps.map((s) => s.trade), ['pool-builder', 'excavation-crew', 'pool-builder', 'heating-installer', 'pool-builder']);
  assert.deepEqual(PLAN_P1.steps.map((s) => s.expected), ['RELEASED', 'RELEASED', 'RELEASED', 'REFUNDED', 'RELEASED']);
  assert.deepEqual(PLAN_P1.steps.map((s) => s.deadlineWeeks), [1, 3, 6, 8, 10]);
  for (const s of PLAN_P1.steps) assert.ok(TRADES.includes(s.trade), s.key);
});

test('p1.json: typed fixture valid against the frozen ABI, loaded by the subgraph mock without warning', () => {
  assert.deepEqual(fixtureProblems('p1.json'), []);
  assert.equal(FIXTURE.scenario, 'P1');
  const { store, warnings } = mockStore('p1.json');
  assert.deepEqual(warnings, []);
  assert.equal(store.size, 6);
  assert.deepEqual([...store.values()].map((e) => e.status), ['RELEASED', 'RELEASED', 'RELEASED', 'REFUNDED', 'RELEASED', 'RELEASED']);
  // Same entities as the subgraph: the mock store gives the same plan view through the Live event mapping.
  const liveLike = [...store.values()].flatMap(escrowToEvents);
  const fromStore = planView(PLAN_P1, planEscrows(liveLike, PLAN_P1.fixtureEscrowIds, { stages: PLAN_P1.fixtureStages }), END);
  assert.deepEqual(fromStore.steps.map((s) => s.status), VIEW.steps.map((s) => s.status));
});

test('p1.json: budget of 1 test USDC split 30/20/25/15/10, deadlines at 1/3/6/8/10 weeks after the lock', () => {
  const locks = FIXTURE.events.filter((e) => e.event === 'FundsLocked');
  assert.deepEqual(locks.map((e) => e.args.amount), ['300000', '200000', '250000', '150000', '100000', '150000']);
  const terms = FIXTURE.events.filter((e) => e.event === 'EscrowTermsSet');
  terms.slice(0, 5).forEach((e, i) => {
    assert.equal(Number(e.args.deadline) - locks[0].timestamp, PLAN_P1.steps[i].deadlineWeeks * WEEK_SEC, `deadline of step ${i + 1}`);
  });
  // The re-lock for the New heating installer: same amount as the refunded escrow, deadline after the re-lock.
  const relock = locks.at(-1);
  assert.equal(relock.args.escrowId, '6');
  assert.ok(Number(terms.at(-1).args.deadline) > relock.timestamp);
  assert.ok(relock.timestamp > FIXTURE.events.find((e) => e.event === 'FundsRefunded').timestamp, 're-locked after the refund');
});

test('planView returns the five steps in order, all PAID; filtration-heating refunded by the CRON then re-locked and paid', () => {
  assert.deepEqual(VIEW.steps.map((s) => s.key), PLAN_P1.steps.map((s) => s.key));
  assert.deepEqual(VIEW.steps.map((s) => s.status), ['PAID', 'PAID', 'PAID', 'PAID', 'PAID']);
  assert.equal(VIEW.steps[3].key, 'filtration-heating');
  assert.equal(VIEW.steps[3].history[0].refundedBy, 'cron', 'refund attributed to the Reactive CRON (cron_tick marker)');
  assert.deepEqual(VIEW.steps.map((s) => s.escrowId), ['1', '2', '3', '6', '5']);
  assert.deepEqual([...VIEW.steps[3].escrows], ['4', '6']);
  assert.equal(isSettled(VIEW), true);
});

test('totals — the whole budget paid to the trades, 15 % returned then re-locked, zero other homeowner action, vault empty at the end', () => {
  // 30+20+25+10 % paid to the first trades, the refunded 15 % re-locked and paid to the New heating installer.
  // The vault counts the budget once: the re-locked 15 % is the refund put back, not new money.
  assert.equal(VIEW.vault.total, BUDGET);
  assert.equal(VIEW.totals.paidToTrades, BUDGET);
  assert.equal(VIEW.totals.returnedToOwner, (BUDGET * 15n) / 100n);
  assert.equal(VIEW.totals.relocked, (BUDGET * 15n) / 100n);
  assert.equal(VIEW.totals.relocks, 1);
  assert.equal(VIEW.totals.ownerActions, 0);
  assert.equal(VIEW.vault.remaining, 0n);
  // Conservation: still locked = budget − paid − (returned − re-locked).
  assert.equal(VIEW.vault.remaining, VIEW.vault.total - VIEW.totals.paidToTrades - (VIEW.totals.returnedToOwner - VIEW.totals.relocked));
  // After the plan lock, the homeowner's only transaction is the re-lock of escrow 6; every other later event is a
  // trade's proof, a callback or the CRON.
  const owner = FIXTURE.events.find((e) => e.event === 'FundsLocked').args.dao;
  const lockAt = Math.max(...FIXTURE.events.filter((e) => e.event === 'FundsLocked' && e.args.escrowId !== '6').map((e) => e.timestamp));
  for (const e of FIXTURE.events.filter((x) => x.timestamp > lockAt)) {
    assert.notEqual(e.args.submitter, owner, `${e.event}: not submitted by the homeowner`);
    if (['FundsLocked', 'MilestoneRegistered', 'EscrowTermsSet'].includes(e.event)) assert.equal(e.args.escrowId, '6', 'the re-lock');
    else assert.ok(['MilestoneVerified', 'FundsReleased', 'FundsRefunded'].includes(e.event), e.event);
  }
});

test('the vault balance goes down step after step as the cursor moves', () => {
  const tl = compressedTimeline(PLAN_P1, ESCROWS);
  const remaining = [0.05, 0.3, 0.6, 0.85, 1].map((p) => {
    const at = cursorTime(tl, p);
    return planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE, { until: at }), at).vault.remaining;
  });
  for (let i = 1; i < remaining.length; i += 1) assert.ok(remaining[i] <= remaining[i - 1], `step ${i}`);
  assert.equal(remaining.at(-1), 0n);
  assert.equal(remaining[0], BUDGET - 300000n, 'deposit paid in the first days');
});

test('the vault total stays the budget at every cursor, never above it, and the fill never exceeds 1', () => {
  const tl = compressedTimeline(PLAN_P1, ESCROWS);
  for (const p of [0.05, 0.3, 0.6, 0.7, 0.85, 1]) {
    const at = cursorTime(tl, p);
    const { vault } = planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE, { until: at }), at);
    assert.ok(vault.total <= BUDGET, `total at ${p}`);
    assert.ok(vault.remaining <= vault.total, `remaining at ${p}`);
  }
});

test('stepStatus maps the ABI codes and gives DEADLINE_PASSED for a LOCKED escrow past its deadline', () => {
  assert.equal(stepStatus({ state: STATE.LOCKED, deadline: 100 }, 50), STEP_STATUS.LOCKED);
  assert.equal(stepStatus({ state: STATE.LOCKED, deadline: 100 }, 101), STEP_STATUS.DEADLINE_PASSED);
  assert.equal(stepStatus({ state: STATE.LOCKED, deadline: null }, 1e12), STEP_STATUS.LOCKED);
  assert.equal(stepStatus({ state: STATE.VERIFIED, deadline: 100 }, 200), STEP_STATUS.APPROVED);
  assert.equal(stepStatus({ state: STATE.RELEASED }, 0), STEP_STATUS.PAID);
  assert.equal(stepStatus({ state: STATE.REFUNDED }, 0), STEP_STATUS.REFUNDED);
  assert.equal(stepStatus(null, 0), null);
  // On the fixture: just after the heating deadline and before the CRON refund, the step reads 'Deadline passed'.
  const deadline = Number(FIXTURE.events.find((e) => e.event === 'EscrowTermsSet' && e.args.escrowId === '4').args.deadline);
  const at = deadline + 60;
  const view = planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE, { until: at }), at);
  assert.equal(view.steps[3].status, STEP_STATUS.DEADLINE_PASSED);
  assert.equal(view.steps[4].status, STEP_STATUS.LOCKED);
});

test('an owner action is counted: extendDeadline (DeadlineExtended) and a refund not attributed to the CRON', () => {
  const evs = fixtureEvents(FIXTURE, ['4']).filter((e) => e.name !== 'FundsRefunded');
  const ext = { name: 'DeadlineExtended', escrowId: '4', txHash: null, timestamp: evs.at(-1).timestamp + 10, args: { newDeadline: '1899999999' } };
  const refund = { name: 'FundsRefunded', escrowId: '4', txHash: null, timestamp: 1899999999 + 10, args: { amount: '150000' } };
  const [e] = planEscrows([...evs, ext, refund], ['4'], { cronRefunds: new Set() });
  assert.equal(e.ownerActions, 2);
  assert.equal(e.deadline, 1899999999);
  const [live] = planEscrows([...evs, refund], ['4']);
  assert.equal(live.ownerActions, 0, 'Real run: the sender of a refund is not indexed, it is never guessed');
});

test('heroStats: three figures (paid, returned, owner actions) in Real run only, null otherwise', () => {
  assert.equal(heroStats(VIEW, { live: false }), null);
  assert.equal(heroStats(null, { live: true }), null);
  const stats = heroStats(VIEW, { live: true });
  assert.deepEqual(stats.map((s) => s.key), ['paid', 'returned', 'ownerActions']);
  assert.deepEqual(stats.map((s) => s.value), [1000000n, 150000n, 0]);
});

test('compressedTimeline: weeks from the first lock, events of the frozen ABI placed on their week', () => {
  const tl = compressedTimeline(PLAN_P1, ESCROWS);
  assert.equal(tl.weeks, 10);
  for (const name of TIMELINE_EVENTS) assert.ok(ABI_EVENT_NAMES.has(name), `${name} in the frozen ABI`);
  for (const e of tl.events) {
    assert.ok(ABI_EVENT_NAMES.has(e.type), e.type);
    assert.ok(e.week >= 0 && e.week <= tl.weeks, `${e.type} week ${e.week}`);
  }
  const refund = tl.events.find((e) => e.type === 'FundsRefunded');
  assert.equal(refund.stepKey, 'filtration-heating');
  assert.ok(Math.abs(refund.week - 8) < 0.01, 'refund at the 8-week deadline');
  assert.equal(tl.events.filter((e) => e.type === 'FundsLocked').length, 6);
  assert.equal(tl.events.filter((e) => e.type === 'FundsReleased').length, 5);
  assert.equal(tl.events.find((e) => e.type === 'FundsLocked' && e.escrowId === '6').stepKey, 'filtration-heating');
  for (let i = 1; i < tl.events.length; i += 1) assert.ok(tl.events[i].at >= tl.events[i - 1].at, 'chronological');
  assert.equal(cursorTime(tl, 0), tl.start);
  assert.equal(cursorTime(tl, 1), tl.end);
  assert.equal(cursorTime(tl, 2), tl.end, 'clamped');
});

test('narration: opening sentence, then the last event reached, the CRON refund told as automatic', () => {
  const tl = compressedTimeline(PLAN_P1, ESCROWS);
  assert.match(narrationAt(tl, VIEW, tl.start - 1), /lock the whole plan once/);
  const refund = tl.events.find((e) => e.type === 'FundsRefunded');
  const view = planView(PLAN_P1, planEscrowsFromFixture(PLAN_P1, FIXTURE, { until: refund.at }), refund.at);
  const text = narrationAt(tl, view, refund.at);
  assert.match(text, /Filtration, pump & heating/);
  assert.match(text, /Reactive CRON/);
  assert.match(text, /0\.15 USDC/);
});

test('Proof links — Real run builds explorer URLs (logic/explorers.js), Simulate never builds a URL', () => {
  for (const step of VIEW.steps) {
    const sim = stepProofLinks(step, { live: false });
    assert.ok(sim.length >= 2, `${step.key}: lock and closing transactions`);
    for (const l of sim) {
      assert.equal(l.url, null, `${step.key}: no URL in Simulate`);
      assert.equal(l.simulated, true);
      assert.match(l.txHash, /^0x[0-9a-f]{64}$/, 'transaction of the fixture');
    }
    const live = stepProofLinks(step, { live: true });
    for (const l of live) {
      assert.match(l.url, /^https:\/\/(sepolia\.etherscan\.io|lasna\.reactscan\.net)\/tx\/0x[0-9a-f]{64}$/);
      assert.ok(l.url.endsWith(l.txHash));
    }
  }
  const lasna = stepProofLinks({ txs: [{ name: 'FundsReleased', txHash: VIEW.steps[0].txs[0].txHash, chain: 'lasna' }] }, { live: true });
  assert.match(lasna[0].url, /^https:\/\/lasna\.reactscan\.net\/tx\//);
  assert.equal(stepProofLinks({ txs: [{ name: 'FundsLocked', txHash: 'nope', chain: 'sepolia' }] }, { live: true })[0].url, null);
});

test('amounts: Simulate in test USDC, Real run only from the real escrow (base units without token data)', () => {
  assert.equal(formatPlanAmount(150000n), '0.15 USDC');
  assert.equal(formatPlanAmount(150000n, { live: true }), '150000 base units (token decimals not indexed)');
  assert.equal(formatPlanAmount(150000n, { live: true, decimals: 6, symbol: 'USDC' }), '0.15 test USDC');
  assert.equal(formatPlanAmount(null), '—');
});

test('fixture-data.js registers p1.json by Vite import from the subgraph mock (never copied)', () => {
  const src = read('apps', 'web', 'src', 'logic', 'fixture-data.js');
  assert.match(src, /import p1 from '\.\.\/\.\.\/\.\.\/\.\.\/packages\/subgraph\/mock\/fixtures\/p1\.json'/);
  assert.match(src, /'p1\.json': p1/);
  assert.deepEqual(validateFixture(FIXTURE, { eventNames: ABI_EVENT_NAMES }), []);
});

test('plan screen: cards, vault, timeline, summary and narration wired; plan.css on transform/opacity, reduced motion', () => {
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  for (const c of ['BudgetVault', 'PlanTimeline', 'PlanStepCard', 'PlanSummary', 'ModeSwitch']) assert.match(screen, new RegExp(`<${c}\\b`), c);
  assert.match(screen, /createPlanLiveSource/);
  const card = read('apps', 'web', 'src', 'components', 'PlanStepCard.jsx');
  assert.match(card, /stepProofGroups/, 'one group of stepProofLinks per escrow of the step');
  const controls = read('apps', 'web', 'src', 'components', 'ReplayControls.jsx');
  assert.match(screen, /<ReplayControls\b/, 'the shared replay controls drive the plan');
  assert.match(controls, /type="range"/, 'pointer-friendly cursor');
  assert.match(controls, /onClick=\{\(\) => onAction\(\{ type: 'toggle' \}\)\}/, 'play / pause with a pointer');
  const css = read('apps', 'web', 'src', 'plan.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/, 'tokens only');
  const roots = new Set([...(/:root\s*\{([^}]*)\}/.exec(read('apps', 'web', 'src', 'styles.css').replace(/\/\*[\s\S]*?\*\//g, ''))?.[1] ?? '').matchAll(/(--oe-[\w-]+)\s*:/g)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--oe-[\w-]+)/g)) if (m[1] !== '--oe-tone') assert.ok(roots.has(m[1]), `${m[1]} declared`);
  for (const m of css.matchAll(/transition:\s*([^;]+);/g)) {
    if (m[1].trim() === 'none') continue;
    assert.match(m[1], /^(transform|opacity)\b/, `transition ${m[1]}`);
  }
  for (const block of css.matchAll(/@keyframes[^{]+\{([\s\S]*?\})\s*\}/g)) {
    for (const prop of block[1].matchAll(/([a-z-]+)\s*:/g)) assert.ok(['transform', 'opacity'].includes(prop[1]), `keyframe property ${prop[1]}`);
  }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/);
  assert.match(css, /@media \(max-width: 760px\)/);
});

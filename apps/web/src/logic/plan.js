// Pure logic of a plan (kind 'plan', logic/scenarios.js): several escrows locked together, one per step.
// Input: typed events of the plan's escrows, either from the subgraph mock fixture (Simulate, logic/fixtures.js
// fixtureEvents) or from the subgraph (Real run, logic/sources/live-source.js). Output: the state of each step, the
// budget vault, the final summary, the hero figures and the compressed timeline. Importable by node --test.
// State codes come from logic/escrow-states.js (frozen ABI codes); event names are those of the events themselves
// (frozen ABI), checked against packages/contracts/abi/*.json by tests/cockpit-plan.test.mjs.
import { STATE } from './escrow-states.js';
import { proofLink } from './explorers.js';
import { fixtureEvents, fixtureMarkers } from './fixtures.js';
import { createLiveSource } from './sources/live-source.js';
import { indexedEscrowId } from './stacks.js';
import { amountLabel, escrowIdsFor } from './live-scenarios.js';
import { formatDemoAmount } from './demo-data.js';
import { summary, t } from '../copy/en.js';

export const WEEK_SEC = 7 * 24 * 3600;

/** Step statuses of a plan card. */
export const STEP_STATUS = Object.freeze({
  LOCKED: 'LOCKED',
  APPROVED: 'APPROVED',
  PAID: 'PAID',
  DEADLINE_PASSED: 'DEADLINE_PASSED',
  REFUNDED: 'REFUNDED',
});

/** Events shown on the plan timeline (names of the frozen ABI, in life-cycle order). */
export const TIMELINE_EVENTS = Object.freeze([
  'FundsLocked', 'DeadlineExtended', 'MilestoneVerified', 'EscrowVerified', 'FundsReleased', 'FallbackClaimed', 'FundsRefunded',
]);

/** Owner-only transactions after the lock (DAOEscrow: extendDeadline, refund by the locking account). */
const OWNER_EVENTS = new Set(['DeadlineExtended']);

const toBig = (v) => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return BigInt(v.trim());
  return null;
};
const toSec = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const tsOf = (ev) => toSec(ev.timestamp ?? ev.blockTimestamp) ?? 0;
const addressOf = (v) => (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null);

/**
 * Is a MilestoneVerified an approval by the approver designated at the lock?
 * - signer and approver both known (Simulate fixtures: MilestoneVerified.signer, EscrowTermsSet/MilestoneRegistered
 *   signer): they must be equal (case-insensitive); a proof signed by anyone else is not an approval;
 * - otherwise (Real run: the live query reads the Escrow entity, whose MilestoneVerified signer is not exposed per
 *   event): the contract guarantee applies. ProofVerifier.submitProof only emits MilestoneVerified when the signature
 *   recovers to signerOf(escrowId), the approver designated at the lock; a forged proof reverts (InvalidSignature,
 *   scenarios S3/E6) and emits nothing. A third-party *submitter* (MilestoneVerified.submitter) does not matter: the
 *   approval is the signature, not the sender.
 */
export function isApproval(signer, approver) {
  const s = addressOf(signer);
  const a = addressOf(approver);
  return s === null || a === null ? true : s === a;
}

/**
 * Escrow records of a plan, in the order of `escrowIds`, from typed events (any order). Events of other escrows are
 * ignored. A record: { escrowId, amount (BigInt|null), state (ABI code|null), deadline, lockedAt, closedAt,
 * events: [{ name, txHash, chain, timestamp }], ownerActions, refundByCron }.
 * @param {Array<object>} events typed events ({ name, escrowId, txHash, timestamp|blockTimestamp, args, chain })
 * @param {string[]} escrowIds escrows of the plan, step order
 * @param {{ cronRefunds?: Set<string>|null, until?: number|null }} [options] cronRefunds: escrows whose refund is
 *   known to come from the Reactive CRON (fixture markers); a refund not known as such counts as an owner action
 *   only when cronRefunds is given (Simulate); in Real run the sender of a refund is not indexed and is not counted.
 *   until: only the events at or before that time (seconds), for the time cursor.
 */
export function planEscrows(events, escrowIds, { cronRefunds = null, until = null, stages = null } = {}) {
  const ids = (escrowIds ?? []).map(String);
  const byId = new Map(ids.map((id) => {
    const meta = stageMetaOf(stages, id);
    return [id, {
      escrowId: id, amount: null, state: null, deadline: null, lockedAt: null, verifiedAt: null, closedAt: null, events: [],
      ownerActions: 0, manualRefunds: 0, approved: false, refundByCron: false, approver: null, beneficiary: null,
      replaces: meta.replaces, trade: meta.trade, reactiveTx: meta.reactiveTx, reactiveTxChain: meta.reactiveTxChain, refundedBy: meta.refundedBy,
    }];
  }));
  const sorted = [...(Array.isArray(events) ? events : [])].filter((ev) => ev && byId.has(String(ev.escrowId)))
    .map((ev, i) => ({ ev, i })).sort((a, b) => (tsOf(a.ev) - tsOf(b.ev)) || (a.i - b.i)).map((x) => x.ev);
  for (const ev of sorted) {
    const ts = tsOf(ev);
    if (until !== null && ts > until) continue;
    const e = byId.get(String(ev.escrowId));
    const a = ev.args ?? {};
    switch (ev.name) {
      case 'FundsLocked':
        if (e.state !== null) break;
        e.state = STATE.LOCKED;
        e.amount = toBig(a.amount);
        e.lockedAt = ts;
        // Real run: the subgraph Escrow entity carries the deadline set by EscrowTermsSet in the lock transaction.
        e.deadline = toSec(a.deadline) ?? e.deadline;
        // Who approves, from the Escrow entity of the subgraph (set by EscrowTermsSet in the lock transaction).
        e.approver = addressOf(a.signer) ?? e.approver;
        // The wallet paid for the step (a visitor plan names it by its address).
        e.beneficiary = addressOf(a.beneficiary) ?? e.beneficiary;
        break;
      case 'MilestoneRegistered':
        // Approver designated by the homeowner at the lock (ProofVerifier.registerMilestone).
        e.approver = addressOf(a.signer) ?? e.approver;
        break;
      case 'EscrowTermsSet':
        e.deadline = toSec(a.deadline) ?? e.deadline;
        e.approver = addressOf(a.signer) ?? e.approver;
        break;
      case 'DeadlineExtended':
        e.deadline = toSec(a.newDeadline) ?? e.deadline;
        break;
      case 'MilestoneVerified':
      case 'EscrowVerified':
        // An approval = a MilestoneVerified whose signer is the approver designated at the lock (isApproval).
        if (ev.name === 'MilestoneVerified' && e.state !== null && isApproval(a.signer, e.approver)) e.approved = true;
        if (e.state === STATE.LOCKED) {
          e.state = STATE.VERIFIED;
          e.verifiedAt = ts;
        }
        break;
      case 'FundsReleased':
      case 'FallbackClaimed':
        if (e.state === STATE.LOCKED || e.state === STATE.VERIFIED) {
          e.state = STATE.RELEASED;
          e.closedAt = ts;
        }
        break;
      case 'FundsRefunded':
        if (e.state === STATE.LOCKED || e.state === STATE.VERIFIED) {
          e.state = STATE.REFUNDED;
          e.closedAt = ts;
          e.refundByCron = Boolean(cronRefunds && cronRefunds.has(e.escrowId)) || e.refundedBy === 'cron';
          if (e.refundByCron) e.refundedBy = 'cron';
          if (cronRefunds && !e.refundByCron) {
            e.ownerActions += 1;
            e.manualRefunds += 1;
          }
        }
        break;
      default:
        break;
    }
    if (OWNER_EVENTS.has(ev.name)) e.ownerActions += 1;
    if (TIMELINE_EVENTS.includes(ev.name)) {
      e.events.push(Object.freeze({ name: ev.name, txHash: ev.txHash ?? null, chain: ev.chain ?? 'sepolia', timestamp: ts }));
    }
  }
  return ids.map((id) => byId.get(id));
}

/**
 * Stage facts of one escrow ({ replaces, trade, reactiveTx, reactiveTxChain, refundedBy }, nulls when unknown) from a table keyed by
 * escrow id (plan.fixtureStages in Simulate, logic/live-scenarios.js liveRunStages in Real run).
 */
function stageMetaOf(stages, id) {
  const raw = stages && typeof stages === 'object' ? (stages instanceof Map ? stages.get(id) : stages[id]) : null;
  const str = (v) => (v === undefined || v === null || v === '' ? null : String(v));
  return {
    replaces: str(raw?.replaces),
    trade: typeof raw?.trade === 'string' && raw.trade ? raw.trade : null,
    reactiveTx: typeof raw?.reactiveTx === 'string' && raw.reactiveTx ? raw.reactiveTx : null,
    reactiveTxChain: raw?.reactiveTxChain === 'lasna' || raw?.reactiveTxChain === 'sepolia' ? raw.reactiveTxChain : null,
    refundedBy: typeof raw?.refundedBy === 'string' && raw.refundedBy ? raw.refundedBy : null,
  };
}

/** Escrow records of a plan in Simulate, from its typed fixture (cron_tick markers attribute the refunds). */
export function planEscrowsFromFixture(plan, fixture, { until = null } = {}) {
  const cronRefunds = new Set(fixtureMarkers(fixture).filter((m) => m.kind === 'cron_tick').flatMap((m) => m.escrowIds.map(String)));
  return planEscrows(fixtureEvents(fixture, plan.fixtureEscrowIds), plan.fixtureEscrowIds, {
    cronRefunds, until, stages: plan.fixtureStages ?? null,
  });
}

/**
 * Step of every escrow record of a plan (index in plan.steps, or -1 when the plan has no step left for it). An escrow
 * whose stage replaces another (record.replaces = X) belongs to the step of X, after X; every other escrow takes the
 * next free step, in order. With one escrow per step (no replacement), escrow i is step i.
 */
export function stepIndexes(plan, escrows) {
  const list = Array.isArray(escrows) ? escrows : [];
  const stepOfId = new Map();
  let next = 0;
  return list.map((e) => {
    let index;
    const replaced = e?.replaces ?? null;
    if (replaced !== null && stepOfId.has(String(replaced))) index = stepOfId.get(String(replaced));
    else {
      index = next < (plan?.steps?.length ?? 0) ? next : -1;
      next += 1;
    }
    if (e?.escrowId !== undefined && e?.escrowId !== null) stepOfId.set(String(e.escrowId), index);
    return index;
  });
}

/** Escrow records grouped by step: one array per plan step, in chronological (record) order. */
export function stepGroups(plan, escrows) {
  const groups = (plan?.steps ?? []).map(() => []);
  const indexes = stepIndexes(plan, escrows);
  (Array.isArray(escrows) ? escrows : []).forEach((e, i) => {
    if (indexes[i] >= 0) groups[indexes[i]].push(e ?? null);
  });
  return groups;
}

/**
 * Status of one step card. ABI state 1 → LOCKED, or DEADLINE_PASSED once the deadline is over; 4 → APPROVED;
 * 2 → PAID; 3 → REFUNDED. null when the escrow is not locked (yet).
 */
export function stepStatus(escrow, nowSec) {
  if (!escrow) return null;
  switch (escrow.state) {
    case STATE.LOCKED: {
      const deadline = toSec(escrow.deadline);
      return deadline !== null && Number.isFinite(nowSec) && nowSec > deadline ? STEP_STATUS.DEADLINE_PASSED : STEP_STATUS.LOCKED;
    }
    case STATE.VERIFIED: return STEP_STATUS.APPROVED;
    case STATE.RELEASED: return STEP_STATUS.PAID;
    case STATE.REFUNDED: return STEP_STATUS.REFUNDED;
    default: return null;
  }
}

/**
 * View of a plan: steps in plan order, budget vault and final summary. Amounts are BigInt raw token units;
 * vault.remaining = vault.total − paidToTrades − returnedToOwner. totals.approvals (steps approved by the homeowner)
 * is kept apart from totals.ownerActions (= otherActions: extendDeadline, manual refund).
 * @param {object} plan catalog entry (kind 'plan')
 * @param {Array<object|null>} escrows records of planEscrows, aligned with plan.steps
 * @param {number} nowSec current time of the view (seconds)
 */
export function planView(plan, escrows, nowSec) {
  let total = 0n;
  let paidToTrades = 0n;
  let returnedToOwner = 0n;
  let ownerActions = 0;
  let approvals = 0;
  let relocked = 0n;
  let relocks = 0;
  const paidByTrade = {};
  const relockTrades = new Set();
  const groups = stepGroups(plan, escrows);
  const steps = plan.steps.map((s, i) => {
    const group = groups[i] ?? [];
    // The last escrow already locked at the cursor holds the state of the step; before any lock, the first one.
    const opened = group.filter((x) => x && x.state !== null);
    const e = opened.at(-1) ?? group[0] ?? null;
    const status = stepStatus(e, nowSec);
    let stepOwnerActions = 0;
    let stepManualRefunds = 0;
    let stepApproved = false;
    for (const x of group) {
      if (!x) continue;
      const st = stepStatus(x, nowSec);
      const amt = x.amount ?? null;
      if (amt !== null && st !== null) total += amt;
      if (amt !== null && st === STEP_STATUS.PAID) {
        paidToTrades += amt;
        const trade = x.trade ?? s.trade;
        paidByTrade[trade] = (paidByTrade[trade] ?? 0n) + amt;
      }
      if (amt !== null && st === STEP_STATUS.REFUNDED) returnedToOwner += amt;
      if (x.replaces !== null && x.replaces !== undefined && x.state !== null) {
        relocks += 1;
        relockTrades.add(x.trade ?? s.trade);
        if (amt !== null) relocked += amt;
      }
      stepOwnerActions += x.ownerActions ?? 0;
      stepManualRefunds += x.manualRefunds ?? 0;
      if (x.approved) {
        approvals += 1;
        stepApproved = true;
      }
    }
    ownerActions += stepOwnerActions;
    // History at the cursor: the escrows of the step already locked, in order (a re-lock appears once it exists).
    const history = opened.map((x) => Object.freeze({
      escrowId: x.escrowId,
      state: x.state,
      status: stepStatus(x, nowSec),
      trade: x.trade ?? s.trade,
      amount: x.amount ?? null,
      refundedBy: x.state === STATE.REFUNDED ? (x.refundedBy ?? (x.refundByCron ? 'cron' : null)) : null,
      replaces: x.replaces ?? null,
      reactiveTx: x.reactiveTx ?? null,
      reactiveTxChain: x.reactiveTxChain ?? null,
      txs: Object.freeze([...(x.events ?? [])]),
    }));
    return Object.freeze({
      approved: stepApproved,
      ownerActions: stepOwnerActions,
      manualRefunds: stepManualRefunds,
      key: s.key,
      labelKey: s.labelKey,
      // Visitor plan ('Plan your own'): the visitor's own label instead of a copy key.
      label: s.label ?? null,
      trade: e?.trade ?? s.trade,
      share: s.share,
      expected: s.expected,
      amount: e?.amount ?? null,
      deadline: e?.deadline ?? null,
      status,
      state: e?.state ?? null,
      escrowId: e?.escrowId ?? null,
      current: e?.escrowId ?? null,
      escrows: Object.freeze(group.filter(Boolean).map((x) => x.escrowId)),
      history: Object.freeze(history),
      refundByCron: Boolean(e?.refundByCron),
      txs: Object.freeze([...(e?.events ?? [])]),
    });
  });
  return Object.freeze({
    planId: plan.id,
    steps: Object.freeze(steps),
    // The budget, not the sum of the locks: a re-lock spends money already counted (the refund of the escrow it
    // replaces), so it is left out of the total (1.00, not 1.15). Still locked = every lock minus what left.
    vault: Object.freeze({ total: total - relocked, remaining: total - paidToTrades - returnedToOwner }),
    totals: Object.freeze({
      paidToTrades, returnedToOwner, ownerActions, approvals, otherActions: ownerActions, relocked, relocks,
      paidByTrade: Object.freeze({ ...paidByTrade }),
      relockTrades: Object.freeze([...relockTrades].filter(Boolean)),
    }),
  });
}

/**
 * Balance of a plan (final summary): paid to the trades (and per trade), returned to you, re-locked for another
 * trade, approvals and re-locks. Raw token units (BigInt), formatted by logic/token-amount.js.
 * @returns {{ paidToTrades: bigint, paidByTrade: Record<string, bigint>, returnedToYou: bigint, relocked: bigint,
 *   approvals: number, relocks: number, otherActions: number, text: string }|null}
 */
export function planBalance(view) {
  if (!view?.totals) return null;
  const { paidToTrades, paidByTrade, returnedToOwner, relocked, approvals, relocks, otherActions } = view.totals;
  return Object.freeze({
    paidToTrades,
    paidByTrade: paidByTrade ?? Object.freeze({}),
    returnedToYou: returnedToOwner,
    relocked: relocked ?? 0n,
    approvals,
    relocks: relocks ?? 0,
    otherActions,
    text: summary.ownerActions(approvals, otherActions, relocks ?? 0),
  });
}

/**
 * What the homeowner did after the lock, approvals apart from the rest.
 * approvals: steps with a MilestoneVerified (a proof signed by the approver designated at the lock);
 * otherActions: homeowner transactions after the lock other than approvals (extendDeadline, manual refund);
 * refundActions: the manual refunds among them. A refund by the Reactive CRON counts 0.
 * @param {object|Array<object>} input a planView result ({ steps }) or the records of planEscrows
 * @returns {{ approvals: number, otherActions: number, refundActions: number }}
 */
export function planOwnerActions(input) {
  const rows = Array.isArray(input) ? input : (Array.isArray(input?.steps) ? input.steps : []);
  let approvals = 0;
  let otherActions = 0;
  let refundActions = 0;
  for (const r of rows) {
    if (!r) continue;
    if (r.approved) approvals += 1;
    otherActions += Number.isInteger(r.ownerActions) ? r.ownerActions : 0;
    refundActions += Number.isInteger(r.manualRefunds) ? r.manualRefunds : 0;
  }
  return Object.freeze({ approvals, otherActions, refundActions });
}

/** Summary line of the homeowner actions, e.g. P1: '5 approvals · 1 re-lock · nothing else to do' (copy/en.js). */
export function ownerActionsText(approvals, otherActions, relocks = 0) {
  return summary.ownerActions(approvals, otherActions, relocks);
}

/**
 * Lines of the final summary, each a value and an optional detail kept apart (the detail is rendered on its own
 * line, never glued to the value): paid to the trades (detail: what went to a trade of a re-lock), returned to you
 * (detail: the amount re-locked), what you did after the lock.
 * @param {object} totals planView(...).totals
 * @param {{ live?: boolean, decimals?: number|null, symbol?: string|null }} [options] token of config/token.json in Real run
 * @returns {Array<{ key: string, label: string, value: string, detail?: string }>}
 */
export function summaryLines(totals, { live = false, decimals = null, symbol = null } = {}) {
  const tt = totals ?? {};
  const fmt = (v) => formatPlanAmount(v, { live, decimals, symbol });
  const line = (key, label, value, details) => Object.freeze(details.length
    ? { key, label, value, detail: details.join(' · ') }
    : { key, label, value });
  const paidDetails = (tt.relockTrades ?? []).filter((k) => tt.paidByTrade?.[k] !== undefined)
    .map((k) => t('plan.summary.paidTo', { amount: fmt(tt.paidByTrade[k]), trade: t(`plan.trade.${k}`) }));
  const returnedDetails = (tt.relocks ?? 0) > 0 ? [t('plan.summary.relocked', { amount: fmt(tt.relocked) })] : [];
  return Object.freeze([
    line('paid', t('plan.summary.paid'), fmt(tt.paidToTrades), paidDetails),
    line('returned', t('plan.summary.returned'), fmt(tt.returnedToOwner), returnedDetails),
    line('actions', t('plan.summary.actions'), ownerActionsText(tt.approvals ?? 0, tt.otherActions ?? tt.ownerActions ?? 0, tt.relocks ?? 0), []),
  ]);
}

/**
 * Proof links of a step: one per transaction. Real run ('live'): explorer URL built by logic/explorers.js
 * (sepolia.etherscan.io / lasna.reactscan.net); Simulate: the fixture transaction, without any URL.
 */
export function stepProofLinks(step, { live = false } = {}) {
  return (step?.txs ?? []).map((tx) => {
    const link = live ? proofLink({ txHash: tx.txHash, chain: tx.chain }) : null;
    return Object.freeze({ name: tx.name, txHash: tx.txHash, explorer: link?.explorer ?? tx.chain ?? 'sepolia', url: link?.url ?? null, simulated: !live });
  });
}

/**
 * Proof links of a step, one group per escrow of the step (a step re-locked for another trade has two): the
 * transactions of that escrow, plus its Reactive transaction when the recorded run gives it (reactiveTx), on the chain
 * the record gives (reactiveTxChain, logic/reactive-tx.js; Lasna when it does not say).
 * Real run: explorer URLs of logic/explorers.js; Simulate: no URL.
 * @returns {Array<{ escrowId: string|null, trade: string|null, links: Array<object> }>}
 */
export function stepProofGroups(step, { live = false } = {}) {
  const history = Array.isArray(step?.history) && step.history.length > 0
    ? step.history
    : [{ escrowId: step?.escrowId ?? null, trade: step?.trade ?? null, txs: step?.txs ?? [], reactiveTx: null }];
  return history.map((h) => {
    const links = stepProofLinks({ txs: h.txs ?? [] }, { live });
    if (h.reactiveTx) {
      const chain = h.reactiveTxChain ?? 'lasna';
      const link = live ? proofLink({ txHash: h.reactiveTx, chain }) : null;
      links.push(Object.freeze({
        name: 'ReactiveCallback', txHash: h.reactiveTx, explorer: link?.explorer ?? chain, url: link?.url ?? null, simulated: !live,
      }));
    }
    return Object.freeze({ escrowId: h.escrowId ?? null, trade: h.trade ?? null, links: Object.freeze(links) });
  });
}

/**
 * History sentence of a step re-locked for another trade: 'Refunded by the cron → re-locked for the New heating
 * installer → Paid'; null for a step with a single escrow.
 */
export function stepHistoryText(step) {
  const history = step?.history ?? [];
  if (history.length < 2) return null;
  const last = history.at(-1);
  const status = step.status ?? last.status;
  return t('plan.card.history', {
    trade: t(`plan.trade.${last.trade}`),
    status: status ? t(`plan.card.history.status.${status}`) : t('plan.card.history.status.LOCKED'),
  });
}

/**
 * The three hero figures (Real run of P1 only): paid to the trades, returned to the homeowner, what the homeowner
 * did after the lock (value: other actions; approvals apart, text for P1: '5 approvals · 1 re-lock · nothing else to do').
 * null while the plan has no testnet association (live false) or no view.
 */
export function heroStats(view, { live = false } = {}) {
  if (!live || !view || !view.totals) return null;
  const actions = planOwnerActions(view);
  const relocks = view.totals.relocks ?? 0;
  return Object.freeze([
    Object.freeze({ key: 'paid', value: view.totals.paidToTrades }),
    Object.freeze({ key: 'returned', value: view.totals.returnedToOwner }),
    Object.freeze({
      key: 'ownerActions', value: actions.otherActions, approvals: actions.approvals,
      text: ownerActionsText(actions.approvals, actions.otherActions, relocks),
    }),
  ]);
}

/**
 * Compressed timeline of a plan: weeks since the first lock and every event placed on its week (and its exact
 * time, for the cursor). weeks covers the last deadline of the plan and the last event.
 * @returns {{ start: number|null, end: number|null, weeks: number, events: Array<{ week, at, stepKey, type, escrowId }> }}
 */
export function compressedTimeline(plan, escrows) {
  const indexes = stepIndexes(plan, escrows);
  const assigned = (Array.isArray(escrows) ? escrows : []).map((e, i) => ({ step: plan.steps[indexes[i]] ?? null, e: e ?? null }))
    .filter(({ step }) => step !== null);
  // Steps without any record keep their place (planned deadline).
  const records = [...assigned, ...plan.steps.filter((s, i) => !indexes.includes(i)).map((s) => ({ step: s, e: null }))];
  const all = records.flatMap(({ step, e }) => (e?.events ?? []).map((ev) => ({ step, e, ev })));
  const locks = records.map(({ e }) => e?.lockedAt).filter((v) => Number.isFinite(v));
  const start = locks.length ? Math.min(...locks) : (all.length ? Math.min(...all.map((x) => x.ev.timestamp)) : null);
  if (start === null) return Object.freeze({ start: null, end: null, weeks: Math.max(0, ...plan.steps.map((s) => s.deadlineWeeks)), events: Object.freeze([]) });
  const lastEvent = all.length ? Math.max(...all.map((x) => x.ev.timestamp)) : start;
  const lastDeadline = Math.max(start, ...records.map(({ e, step }) => toSec(e?.deadline) ?? start + step.deadlineWeeks * WEEK_SEC));
  const end = Math.max(lastEvent, lastDeadline);
  const events = all
    .sort((a, b) => (a.ev.timestamp - b.ev.timestamp) || (TIMELINE_EVENTS.indexOf(a.ev.name) - TIMELINE_EVENTS.indexOf(b.ev.name)))
    .map(({ step, e, ev }) => Object.freeze({
      week: (ev.timestamp - start) / WEEK_SEC, at: ev.timestamp, stepKey: step.key, type: ev.name, escrowId: e.escrowId,
    }));
  return Object.freeze({ start, end, weeks: Math.ceil((end - start) / WEEK_SEC), events: Object.freeze(events) });
}

/**
 * Time of the compressed cursor: progress 0..1 between the first lock and the end of the plan → seconds.
 * The cursor runs on a time axis, not on event indexes: four weeks of nothing take as long on screen as four weeks.
 */
export function cursorTime(timeline, progress) {
  if (!timeline || timeline.start === null) return null;
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  return Math.round(timeline.start + p * (timeline.end - timeline.start));
}

/** Week of a time on the timeline (0 at the first lock), for the axis labels. */
export function weekOf(timeline, sec) {
  if (!timeline || timeline.start === null || !Number.isFinite(sec)) return 0;
  return Math.max(0, (sec - timeline.start) / WEEK_SEC);
}

/**
 * Amount label of a plan. Simulate: the fixture is in test USDC (logic/demo-data.js). Real run: only the real escrow
 * amount, with the token decimals and symbol of config/token.json (components pass logic/token-amount.js
 * tokenOptions()); without them, the fallback label of copy/en.js.
 */
export function formatPlanAmount(amount, { live = false, decimals = null, symbol = null } = {}) {
  const raw = toBig(amount);
  if (raw === null) return t('common.none');
  if (!live) return formatDemoAmount(raw.toString());
  return amountLabel({ amount: raw, decimals, symbol }) ?? t('field.amount.raw', { amount: raw.toString() });
}

/**
 * Narration of the plan at a time (bottom of the screen): the sentence of the last event reached by the cursor,
 * with the step, its trade and the real amount; before any event, the opening sentence.
 */
export function narrationAt(timeline, view, nowSec, { live = false, decimals = null, symbol = null } = {}) {
  const past = (timeline?.events ?? []).filter((e) => Number.isFinite(nowSec) && e.at <= nowSec);
  if (past.length === 0) return t('plan.story.start');
  const last = past.at(-1);
  const step = view?.steps?.find((s) => s.key === last.stepKey) ?? null;
  if (!step) return t('plan.story.start');
  const params = {
    step: t(step.labelKey),
    trade: t(`plan.trade.${step.trade}`),
    amount: formatPlanAmount(step.amount, { live, decimals, symbol }),
  };
  const key = last.type === 'FundsRefunded' && step.refundByCron ? 'plan.story.FundsRefunded.cron' : `plan.story.${last.type}`;
  return t(key, params);
}

/**
 * Tie rule of the Real run timeline (one escrow, several events in the same block second, e.g. MilestoneVerified and
 * EscrowVerified in one transaction). An event alone in its second sits EXACTLY at (t − start) / (end − start). The
 * k events of one second keep their life-cycle order and are spread by this step: forward from the proportional
 * place (j · step), or backward from it when that place is the end of the run (x = 1). The step is a tenth of a
 * second of the run (at most 1e-4 of the width), so a spread group never reaches the next second for k ≤ 10.
 */
export function realTieStep(spanSec) {
  return Math.min(1e-4, 1 / (10 * Math.max(1, spanSec)));
}

/** Event types of the Real run timeline that close an escrow. */
const CLOSING_EVENTS = new Set(['FundsReleased', 'FallbackClaimed', 'FundsRefunded']);

/**
 * Window of a Real run: from the first lock to the last closing event (FundsReleased,
 * FundsRefunded, FallbackClaimed). Deadlines are ignored: a step paid long before its one-hour deadline does not
 * stretch the run. Without any closing event yet, the end is the last known event.
 * @param {Array<object|null>} stages records of planEscrows (lockedAt, events [{ name, timestamp }])
 * @returns {{ startTs: number, endTs: number, minutes: number }|null} minutes: rounded, at least 1
 */
export function realRunWindow(stages) {
  const records = (Array.isArray(stages) ? stages : []).filter((e) => e && (e.events?.length || Number.isFinite(e.lockedAt)));
  const evs = records.flatMap((e) => (e.events ?? []).filter((ev) => Number.isFinite(ev?.timestamp) && ev.timestamp > 0));
  const locks = [
    ...records.map((e) => e.lockedAt).filter((v) => Number.isFinite(v) && v > 0),
    ...evs.filter((ev) => ev.name === 'FundsLocked').map((ev) => ev.timestamp),
  ];
  if (locks.length === 0) return null;
  const startTs = Math.min(...locks);
  // Inconsistent data (an event dated before the first lock) never moves the end before the start: such events are
  // left out. Without any later event (a lock alone), the window is one second long and announced as 1 min.
  const after = evs.filter((ev) => ev.timestamp >= startTs);
  const closes = after.filter((ev) => CLOSING_EVENTS.has(ev.name)).map((ev) => ev.timestamp);
  const known = closes.length ? closes : after.map((ev) => ev.timestamp);
  const endTs = Math.max(startTs + 1, ...known);
  return Object.freeze({ startTs, endTs, minutes: Math.max(1, Math.round((endTs - startTs) / 60)) });
}

/**
 * Place of a time on the Real run axis: x in [0, 1] = (ts − startTs) / (endTs − startTs). A time after the end of the
 * run (typically a deadline) is offScale with x bounded to 1; the window itself is never changed.
 */
export function timelinePosition(ts, window) {
  if (!window || !Number.isFinite(ts)) return Object.freeze({ x: 0, offScale: false });
  const span = Math.max(1, window.endTs - window.startTs);
  const offScale = ts > window.endTs;
  return Object.freeze({ x: Math.min(1, Math.max(0, (ts - window.startTs) / span)), offScale });
}

/**
 * Real run timeline at the real scale of the run: every event at its true time, every step with its true deadline.
 * start = first FundsLocked; end = the last closing event (realRunWindow: deadlines never stretch the axis). x in
 * [0, 1] is (t − start) / (end − start); within one escrow, events in the same second are spread by a hair so that
 * their x stay distinct and strictly increasing in event order. A deadline after the end sits at x = 1, marked
 * deadlineOffScale. caption: 'Real run: <N> min on testnet, shown as the building schedule' (minutes of the window).
 * @param {{ plan?: object, escrows: Array<object|null> }|Array<object|null>} planLive records of planEscrows (live),
 *   in step order, optionally with the plan (step keys)
 * @returns {{ startedAt, endedAt, durationSec, items: Array<{ escrowId, stage, events, deadline, deadlineX, deadlineOffScale }>, caption }|null}
 */
export function planRealTimeline(planLive) {
  const escrows = Array.isArray(planLive) ? planLive : (planLive?.escrows ?? []);
  const plan = Array.isArray(planLive) ? null : (planLive?.plan ?? null);
  const indexes = plan ? stepIndexes(plan, escrows) : escrows.map((_, i) => i);
  const records = escrows.map((e, i) => ({ e, stage: plan?.steps?.[indexes[i]]?.key ?? null })).filter(({ e }) => e && e.events?.length);
  const locks = records.flatMap(({ e }) => e.events.filter((ev) => ev.name === 'FundsLocked').map((ev) => ev.timestamp))
    .filter((v) => Number.isFinite(v) && v > 0);
  if (locks.length === 0) return null;
  const window = realRunWindow(records.map(({ e }) => ({ events: e.events })));
  const startedAt = window.startTs;
  const endedAt = window.endTs;
  const span = endedAt - startedAt;
  const scale = (sec) => timelinePosition(sec, window).x;
  const tie = realTieStep(span);
  const items = records.map(({ e, stage }) => {
    const sorted = e.events.map((ev, i) => ({ ev, i }))
      .sort((a, b) => (a.ev.timestamp - b.ev.timestamp) || (TIMELINE_EVENTS.indexOf(a.ev.name) - TIMELINE_EVENTS.indexOf(b.ev.name)) || (a.i - b.i));
    // Group the events of the same second (block timestamps are whole seconds), then apply the tie rule.
    const groups = [];
    for (const { ev } of sorted) {
      const last = groups.at(-1);
      if (last && last.at === ev.timestamp) last.evs.push(ev);
      else groups.push({ at: ev.timestamp, evs: [ev] });
    }
    const events = groups.flatMap(({ at, evs }) => {
      const base = scale(at);
      const k = evs.length;
      return evs.map((ev, j) => Object.freeze({
        type: ev.name, at, x: k === 1 ? base : (base < 1 ? base + j * tie : base - (k - 1 - j) * tie),
      }));
    });
    const deadline = toSec(e.deadline);
    const pos = deadline === null ? null : timelinePosition(deadline, window);
    return Object.freeze({
      escrowId: e.escrowId, stage, events: Object.freeze(events), deadline,
      deadlineX: pos === null ? null : pos.x, deadlineOffScale: pos === null ? false : pos.offScale,
    });
  });
  const durationSec = span;
  return Object.freeze({
    startedAt, endedAt, durationSec, items: Object.freeze(items), caption: t('plan.timeline.realCaption', { n: window.minutes }),
  });
}

/** True deadline of a step in Real run, on one line: 'HH:MM · min N' (UTC clock, minute of the run), or '—'. */
export function realDeadlineLabel(deadline, startedAt) {
  const sec = toSec(deadline);
  if (sec === null || !Number.isFinite(startedAt)) return t('common.none');
  const time = new Date(sec * 1000).toISOString().slice(11, 16);
  return t('plan.card.deadlineShort', { time, n: Math.max(0, Math.round((sec - startedAt) / 60)) });
}

/** Minute of the run of a time (0 at the first lock), for the Real run cursor label. */
export function minuteOf(real, sec) {
  if (!real || !Number.isFinite(sec)) return 0;
  return Math.max(0, (sec - real.startedAt) / 60);
}

/**
 * Time of the replay cursor, shown in the row of the replay controls next to 'Step n of m': 'Minute N' in Real run
 * (minute of the run), 'Week N' in Simulate (week of the building schedule); '' when the time is unknown.
 */
export function replayTimeLabel({ real = null, timeline = null, nowSec = null } = {}) {
  if (!Number.isFinite(nowSec)) return '';
  if (real) return t('plan.timeline.nowMinute', { n: Math.floor(minuteOf(real, nowSec)) });
  if (!timeline || timeline.start === null || timeline.start === undefined) return '';
  return t('plan.timeline.now', { n: Math.floor(weekOf(timeline, nowSec)) });
}

/** True when every step of the view is closed (paid or refunded): the final summary is complete. */
export function isSettled(view) {
  return Boolean(view?.steps?.length) && view.steps.every((s) => s.status === STEP_STATUS.PAID || s.status === STEP_STATUS.REFUNDED);
}

/**
 * Fill of the budget vault: ratio in [0, 1] of what is still locked; empty when nothing is locked any more (0 USDC),
 * drawn as a level line rather than an empty frame.
 */
export function vaultLevel(total, remaining) {
  const tot = toBig(total) ?? 0n;
  const rem = toBig(remaining) ?? 0n;
  const ratio = tot > 0n && rem > 0n ? Math.min(1, Number((rem * 10000n) / tot) / 10000) : 0;
  return Object.freeze({ ratio, empty: rem <= 0n });
}

/** Sum of the shares of a plan (1 for a complete budget). */
export function shareTotal(plan) {
  return Number(plan.steps.reduce((sum, s) => sum + s.share, 0).toFixed(9));
}

/**
 * Live source of a plan in Real run: only its own escrows (config/live-scenarios.json escrowIds); without association
 * the source is 'not-run' and never calls fetch. indexStack (data/recorded-registry.js recordedIndexStack): the
 * subgraph stack of the recorded run ('v3' once replayed on the v3 main stack); the subgraph and the snapshot are read
 * under the offset ids, and the events are handed back under the contract ids the record and the screen use.
 */
export function createPlanLiveSource(planId, config, options) {
  const ids = escrowIdsFor(planId, config);
  const { indexStack = null, ...rest } = options ?? {};
  if (ids === null) return createLiveSource({ ...rest, escrowId: null });
  const indexed = ids.map((id) => indexedEscrowId(id, indexStack));
  const source = createLiveSource({ ...rest, escrowId: indexed[0], escrowIds: indexed });
  if (!indexStack) return source;
  const contractId = new Map(indexed.map((x, i) => [String(x), String(ids[i])]));
  const back = (ev) => (contractId.has(String(ev?.escrowId)) ? Object.freeze({ ...ev, escrowId: contractId.get(String(ev.escrowId)) }) : ev);
  return {
    ...source,
    start: (onEvent, ...more) => source.start((ev) => onEvent?.(back(ev)), ...more),
  };
}

// The three columns of a plan screen (audit of 18 Nov, part 7 ter): what the HOMEOWNER sees, the RULE applied by
// Reactive, what each TRADE sees. Everything is read from the plan view at the cursor (logic/plan.js planView) and,
// for the wallet links, from the deployment record passed in (runAddresses): no amount and no address written here.
// Pure module (node --test).
import { t } from '../copy/en.js';
import { runAddresses } from './run-addresses.js';

const big = (v) => {
  try { return v === null || v === undefined ? 0n : BigInt(v); } catch { return 0n; }
};
const stepText = (s) => (s.labelKey ? t(s.labelKey) : (s.label ?? ''));
export const tradeLabel = (trade) => (trade ? t(`plan.trade.${trade}`) : t('plan.yours.trade'));

/** Entries of one step for the trades: one per escrow of its history (a re-locked step has two), else the step. */
function stepEntries(s, n) {
  const history = Array.isArray(s.history) && s.history.length ? s.history : null;
  if (!history) return [{ n, step: stepText(s), stepKey: s.key, trade: s.trade, escrowId: s.escrowId ?? null, amount: s.amount, share: s.share, status: s.status ?? null, refundedBy: null }];
  return history.map((h) => ({
    n, step: stepText(s), stepKey: s.key, trade: h.trade ?? s.trade, escrowId: h.escrowId ?? null, amount: h.amount ?? s.amount,
    share: s.share, status: h.status ?? null, refundedBy: h.refundedBy ?? null,
  }));
}

/** Short state of a trade or of one of its entries: paid, back (refunded), locked (waiting), none (not locked yet). */
export function entryState(status) {
  if (status === 'PAID') return 'paid';
  if (status === 'REFUNDED') return 'back';
  if (status === 'LOCKED' || status === 'APPROVED' || status === 'DEADLINE_PASSED') return 'locked';
  return 'none';
}

/**
 * The trades of a plan at the cursor, in the order of their first step: label, its entries (step number, step,
 * amount, state), what is reserved for it (locked or paid, refunds excluded), what it was paid, and its overall state.
 */
export function tradeLedger(view) {
  const map = new Map();
  (view?.steps ?? []).forEach((s, i) => {
    for (const e of stepEntries(s, i + 1)) {
      if (!e.trade) continue;
      if (!map.has(e.trade)) map.set(e.trade, { trade: e.trade, label: tradeLabel(e.trade), entries: [] });
      map.get(e.trade).entries.push({ ...e, state: entryState(e.status) });
    }
  });
  return [...map.values()].map((x) => {
    const states = x.entries.map((e) => e.state);
    const reserved = x.entries.filter((e) => e.state === 'paid' || e.state === 'locked').reduce((a, e) => a + big(e.amount), 0n);
    const paid = x.entries.filter((e) => e.state === 'paid').reduce((a, e) => a + big(e.amount), 0n);
    const state = states.every((s) => s === 'paid') ? 'paid'
      : states.every((s) => s === 'back') ? 'back'
        : states.some((s) => s === 'locked') ? 'locked'
          : states.every((s) => s === 'none') ? 'none' : 'mixed';
    return Object.freeze({ ...x, entries: Object.freeze(x.entries), steps: new Set(x.entries.map((e) => e.n)).size, reserved, paid, state });
  });
}

/** Trade of the escrow the replay cursor is on ({ escrowId } of logic/replay.js timedSteps), or null. */
export function tradeAtCursor(view, observation) {
  if (!observation || observation.escrowId === null || observation.escrowId === undefined) return null;
  const id = String(observation.escrowId);
  for (const [i, s] of (view?.steps ?? []).entries()) {
    const e = stepEntries(s, i + 1).find((x) => x.escrowId !== null && String(x.escrowId) === id);
    if (e) return e.trade;
  }
  return null;
}

/** Plan step number (1-based) of the escrow the replay cursor is on, or null. */
export function stepAtCursor(view, observation) {
  if (!observation || observation.escrowId === null || observation.escrowId === undefined) return null;
  const id = String(observation.escrowId);
  const i = (view?.steps ?? []).findIndex((s, k) => stepEntries(s, k + 1).some((x) => x.escrowId !== null && String(x.escrowId) === id));
  return i >= 0 ? i + 1 : null;
}

/**
 * The rule of a step, as applied: who approved and what Reactive did (paid on approval, or refunded by its cron
 * after the deadline), or what it waits for. Keys of copy/en.js 'trust.rule.*'.
 */
export function ruleOf(step) {
  const history = Array.isArray(step?.history) ? step.history : [];
  const refunded = history.some((h) => h.status === 'REFUNDED') || step?.status === 'REFUNDED';
  const status = step?.status ?? null;
  if (refunded && status === 'PAID') return 'refundedThenPaid';
  if (refunded) return 'refunded';
  if (status === 'PAID') return 'paid';
  if (status === 'APPROVED') return 'approved';
  if (status === 'DEADLINE_PASSED') return 'late';
  if (status === 'LOCKED') return 'locked';
  return 'none';
}

/**
 * Wallet links of a recorded run by role name (Homeowner, Who approves, each trade under its label): { url, address }.
 * Empty without a record (Simulate, or a scenario never run).
 */
export function walletLinks(deployment, scenarioId) {
  const out = new Map();
  for (const a of runAddresses(deployment, scenarioId)) if (a.group === 'wallet') out.set(a.label, { url: a.url, address: a.address });
  return out;
}

// ——— Kit + trades (P4): the same three columns, from the replay state of logic/p4-replay.js (p4StateAt). ———

/** Short state of a P4 row: paid (task paid or stream settled), streaming, paused, stopped, locked, none. */
export function p4EntryState(status) {
  if (status === 'paid' || status === 'settled') return 'paid';
  if (status === 'streaming' || status === 'accepted') return 'streaming';
  if (status === 'paused') return 'paused';
  if (status === 'stopped') return 'stopped';
  if (status === 'locked' || status === 'approved') return 'locked';
  return 'none';
}

const P4_RULE = Object.freeze({
  task: Object.freeze({ paid: 'paid', locked: 'locked', none: 'none' }),
  stream: Object.freeze({ paid: 'streamSettled', streaming: 'streaming', paused: 'paused', stopped: 'stopped', locked: 'streaming', none: 'none' }),
});

/** The rule of a P4 row (a task escrow or a stream): keys of copy/en.js 'trust.rule.*'. */
export function p4RuleOf(row, { retention = false } = {}) {
  const state = p4EntryState(row?.status);
  const key = P4_RULE[row?.mode === 'stream' ? 'stream' : 'task'][state] ?? 'none';
  return key === 'streamSettled' && retention ? 'streamSettledRetention' : key;
}

/** Stream facts of the record by trade label (retention held and released, pause by Reactive). */
function streamFacts(record) {
  const out = new Map();
  for (const s of Array.isArray(record?.streams) ? record.streams : []) {
    out.set(s.beneficiaryLabel ?? s.role, {
      retention: big(s.retention), retentionBps: Number(s.retentionBps ?? 0), retentionReleased: big(s.retentionReleased),
      pausedByReactive: s.paused?.by === 'reactive',
    });
  }
  return out;
}

/**
 * The trades of P4 at a replay step, in the order of their first row, then the supplier of the materials bought
 * directly: label, mode (task, stream, buy), entries (step, stage, amount or cap, rate, paid, back, state), reserved,
 * paid and overall state. A stream's retention (warranty) is reported once Reactive has released it.
 */
export function p4TradeLedger(at, record) {
  const facts = streamFacts(record);
  const map = new Map();
  for (const r of at?.rows ?? []) {
    if (!map.has(r.trade)) map.set(r.trade, { trade: r.trade, label: r.trade, modes: new Set(), entries: [] });
    const x = map.get(r.trade);
    x.modes.add(r.mode);
    const f = r.mode === 'stream' ? facts.get(r.trade) : null;
    const state = p4EntryState(r.status);
    x.entries.push({
      n: r.step, step: r.stage, escrowId: r.mode === 'task' ? r.ref.replace(/^#/, '') : null, ref: r.ref, mode: r.mode,
      amount: r.amount, rate: r.rate ?? null, paid: big(r.paid), back: big(r.back), state,
      retention: f && f.retention > 0n && state === 'paid' ? { amount: f.retentionReleased || f.retention, bps: f.retentionBps } : null,
    });
  }
  const purchases = at?.purchases ?? [];
  if (purchases.length) {
    map.set('Supplier', {
      trade: 'Supplier', label: 'Supplier', modes: new Set(['buy']),
      entries: purchases.map((p) => ({ n: p.step, step: p.label, escrowId: null, ref: null, mode: 'buy', amount: p.amount, rate: null, paid: big(p.paid ?? p.amount), back: 0n, state: 'paid', retention: null })),
    });
  }
  return [...map.values()].map((x) => {
    const states = x.entries.map((e) => e.state);
    const paid = x.entries.reduce((a, e) => a + e.paid, 0n);
    const reserved = x.entries.reduce((a, e) => a + (e.state === 'none' ? 0n : big(e.amount) - e.back), 0n);
    const state = states.every((s) => s === 'paid') ? 'paid'
      : states.includes('paused') ? 'paused'
        : states.includes('streaming') ? 'streaming'
          : states.includes('locked') ? 'locked'
            : states.includes('stopped') ? 'stopped'
              : states.every((s) => s === 'none') ? 'none' : 'mixed';
    const mode = x.modes.has('buy') ? 'buy' : x.modes.has('stream') ? 'stream' : 'task';
    return Object.freeze({ trade: x.trade, label: x.label, mode, entries: Object.freeze(x.entries), steps: new Set(x.entries.map((e) => e.n)).size, reserved, paid, state });
  });
}

/** Trade of the last replayed P4 event (the supplier for a purchase), or null before the first one. */
export function p4TradeAtCursor(at) {
  const last = at?.last;
  if (!last) return null;
  return last.kind === 'purchase' ? 'Supplier' : (last.trade ?? null);
}

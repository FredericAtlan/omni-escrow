// 'Your projects' as a table (components/ProjectsTable.jsx): one row per project kept in this browser, with its
// escrows, its status, what is left to do and the wallets in play, read from the events kept with the run
// (logic/wallet-history.js). Pure: no request, no storage.
import { runPlanName } from './wallet-history.js';
import { shownEscrowId } from './stacks.js';

export const PROJECT_FILTERS = Object.freeze(['all', 'open', 'paid', 'refunded']);

const has = (events, name) => events.some((e) => e.name === name);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const uniq = (list) => [...new Set(list.filter(Boolean).map((a) => a.toLowerCase()))];

/** State of one escrow of a run: 'paid' | 'refunded' | 'approved' | 'locked' | 'unknown' (nothing read yet). */
function escrowState(events) {
  if (has(events, 'FundsReleased') || has(events, 'FallbackClaimed')) return 'paid';
  if (has(events, 'FundsRefunded')) return 'refunded';
  if (has(events, 'MilestoneVerified')) return 'approved';
  if (has(events, 'FundsLocked')) return 'locked';
  return 'unknown';
}

/** One row of the table from one run. */
export function projectRow(run, nowSec) {
  const escrows = run.escrowIds.map((id) => {
    const events = run.events.filter((e) => e.escrowId === id);
    const lock = events.find((e) => e.name === 'FundsLocked') ?? null;
    const extended = events.filter((e) => e.name === 'DeadlineExtended').map((e) => num(e.args?.newDeadline)).filter((x) => x !== null);
    return {
      id: shownEscrowId(id), state: escrowState(events),
      deadline: extended.length ? Math.max(...extended) : num(lock?.args?.deadline),
      payer: lock?.args?.dao ?? null, trade: lock?.args?.beneficiary ?? null, approver: lock?.args?.signer ?? null,
    };
  });
  const states = escrows.map((e) => e.state);
  let status = 'open';
  if (states.every((s) => s === 'paid')) status = 'paid';
  else if (states.every((s) => s === 'refunded')) status = 'refunded';
  else if (states.every((s) => s === 'paid' || s === 'refunded')) status = 'closed';
  // What is left: the first escrow not closed decides (approve before its deadline, the CRON refund, the payment).
  const open = escrows.find((e) => e.state !== 'paid' && e.state !== 'refunded') ?? null;
  let todo = { key: 'projects.todo.nothing', params: {} };
  if (open?.state === 'unknown') todo = { key: 'projects.todo.reading', params: {} };
  else if (open?.state === 'approved') todo = { key: 'projects.todo.paying', params: { id: open.id } };
  else if (open?.state === 'locked') {
    const late = open.deadline !== null && Number.isFinite(nowSec) && nowSec > open.deadline;
    const at = open.deadline !== null ? new Date(open.deadline * 1000).toISOString().slice(11, 16) : '—';
    todo = late ? { key: 'projects.todo.refunding', params: { id: open.id } } : { key: 'projects.todo.approve', params: { id: open.id, at } };
  }
  return Object.freeze({
    key: run.key, run, name: runPlanName(run) ?? run.scenarioId, n: run.n ?? null, startedAt: run.startedAt ?? null,
    escrows: Object.freeze(escrows), status, todo,
    wallets: Object.freeze({
      payer: uniq([run.account, ...escrows.map((e) => e.payer)])[0] ?? null,
      trades: Object.freeze(uniq(escrows.map((e) => e.trade))),
      approvers: Object.freeze(uniq(escrows.map((e) => e.approver))),
    }),
  });
}

/** Rows of the table, filtered by status ('all', 'open', 'paid', 'refunded') and by a part of the project name. */
export function projectRows(runs, { nowSec, filter = 'all', query = '' } = {}) {
  const q = String(query ?? '').trim().toLowerCase();
  return (Array.isArray(runs) ? runs : []).map((r) => projectRow(r, nowSec))
    .filter((row) => filter === 'all' || row.status === filter || (filter === 'paid' && row.status === 'closed'))
    .filter((row) => !q || row.name.toLowerCase().includes(q));
}

/** Count of rows per filter, for the filter buttons. */
export function projectCounts(runs, nowSec) {
  const rows = (Array.isArray(runs) ? runs : []).map((r) => projectRow(r, nowSec));
  return Object.freeze({
    all: rows.length,
    open: rows.filter((r) => r.status === 'open').length,
    paid: rows.filter((r) => r.status === 'paid' || r.status === 'closed').length,
    refunded: rows.filter((r) => r.status === 'refunded').length,
  });
}

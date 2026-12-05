// 'Your projects' as a table (components/ProjectsTable.jsx): one row per project kept in this browser, with its
// escrows, its status, what is left to do and the wallets in play, read from the events kept with the run
// (logic/wallet-history.js). Pure: no request, no storage.
import { runPlanName } from './wallet-history.js';
import { shownEscrowId } from './stacks.js';
import { readToken } from './token-amount.js';
import { hasCopy, t } from '../copy/en.js';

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

/**
 * Base units (bigint) as a decimal text with the token's decimals, no float and no trailing zero:
 * 15000n with 6 decimals reads '0.015', 30000n '0.03', 2000000n '2'.
 */
export function formatBaseUnits(value, decimals) {
  const v = typeof value === 'bigint' && value >= 0n ? value : 0n;
  const d = Number.isInteger(decimals) ? Math.max(decimals, 0) : 0;
  if (d === 0) return v.toString();
  const digits = v.toString().padStart(d + 1, '0');
  const whole = digits.slice(0, -d);
  const frac = digits.slice(-d).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

const baseUnits = (text) => (typeof text === 'string' && /^\d+$/.test(text.trim()) ? BigInt(text.trim()) : 0n);

/**
 * Signed-plan runs recorded in the live deployment record (liveScenarios.SP1, SP2, ...), as read-only examples for
 * 'Your projects' and for the signed-plan card of the home page:
 * [{ key, name, date, range, steps, paid, refunded, refundedAmount, href }]. Only entries with a tracking address count.
 * steps: number of steps (one main escrow each); refunded: number of escrows refunded; refundedAmount: their sum as a
 * decimal text in tokens ('0.015'), computed on integers with the token's decimals (default: config/token.json).
 */
export function recordedSignedRuns(registry, decimals = readToken()?.decimals ?? 0) {
  const live = registry?.liveScenarios ?? {};
  return Object.freeze(Object.keys(live).filter((k) => /^SP\d+$/.test(k)).sort().flatMap((key) => {
    const run = live[key];
    if (typeof run?.trackingHash !== 'string' || !run.trackingHash.startsWith('#/plan/yours?')) return [];
    const ids = Array.isArray(run.escrowIds) ? run.escrowIds : [];
    const stages = Array.isArray(run.stages) ? run.stages : [];
    const refunded = stages.filter((x) => x.outcome === 'REFUNDED');
    return [Object.freeze({
      key,
      name: String(run.name ?? key),
      date: String(run.date ?? ''),
      range: ids.length ? (ids.length === 1 ? `#${ids[0]}` : `#${ids[0]} to #${ids.at(-1)}`) : '',
      steps: stages.filter((x) => x.kind === 'main').length,
      paid: stages.filter((x) => x.outcome === 'RELEASED').length,
      refunded: refunded.length,
      refundedAmount: formatBaseUnits(refunded.reduce((sum, x) => sum + baseUnits(x.amount), 0n), decimals),
      href: run.trackingHash,
    })];
  }));
}

/**
 * Entry of the 'Check the proofs' menu of the signed-plan card for one recorded run (see recordedSignedRuns):
 * { key, label, where, refunded, href }. label: 'A · Slight delay' (copy key signed.home.run.<key>, else 'Run <name>');
 * where: 'Bathroom, 2 steps · escrows #91 to #96'; refunded: '1 part refunded (0.015)'. Every figure comes from the run.
 */
export function signedRunMenuEntry(run) {
  const labelKey = `signed.home.run.${run.key}`;
  const steps = t(`signed.home.run.steps.${run.steps === 1 ? 'one' : 'many'}`, { n: run.steps });
  const escrows = t(`signed.home.run.escrows.${run.range.includes(' to ') ? 'many' : 'one'}`, { range: run.range });
  const refundedKey = run.refunded === 0 ? 'none' : run.refunded === 1 ? 'one' : 'many';
  return Object.freeze({
    key: run.key,
    label: hasCopy(labelKey) ? t(labelKey) : t('signed.home.run.other', { name: run.name }),
    where: t('signed.home.run.where', { name: run.name, steps, escrows }),
    refunded: t(`signed.home.run.refunded.${refundedKey}`, { n: run.refunded, amount: run.refundedAmount }),
    href: run.href,
  });
}

/** Header of that menu: 'Two cases recorded on Ethereum Sepolia' (one run: 'One case recorded …'). */
export function signedRunMenuHead(count) {
  if (count === 1) return t('signed.home.menu.head.one');
  const word = hasCopy(`signed.home.menu.count.${count}`) ? t(`signed.home.menu.count.${count}`) : String(count);
  return t('signed.home.menu.head.many', { count: word });
}

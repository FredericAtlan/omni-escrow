// Runs played with the visitor's own wallet ('Your wallet' mode), kept in this browser (every tab): coming back to
// a scenario offers to read the proofs of each run, audit it and download it as JSON, then to play again. Each run is
// a record of PUBLIC facts only: the scenario, the escrow ids, the visitor's address, the transactions sent and the
// events read from the subgraph (hashes, times, amounts). No key, no signature, no secret ever goes in here.
// Kept in localStorage for KEEP_DAYS (shared by the tabs of this browser: a tracking link opened in a new tab finds the
// runs too), wrapped in try/catch: blocked storage keeps the runs in memory. Runs of the older per-tab store
// (sessionStorage) are moved over on load.
// Pure helpers (node --test) plus a small store for React (useSyncExternalStore).
import { shownEscrowId } from './stacks.js';
import { runDeployment } from './deployment-registry.js';

import { HISTORY_KEY } from './wallet-runs-count.js';

export { HISTORY_KEY };
export const MAX_RUNS_PER_SCENARIO = 10;
/** Days a run stays in the browser (counted from its start). */
export const KEEP_DAYS = 30;

const TX = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ID = /^\d+$/;
const txOrNull = (h) => (typeof h === 'string' && TX.test(h) ? h.toLowerCase() : null);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v) => (v === null || v === undefined ? null : String(v));
// Tracking address of a plan run ('Plan your own', P1 in 'Your wallet'): #/plan/yours?n=…&s=<id>:<label>…
const TRACK = /^#\/plan\/yours\?[\w%.~=&:+*-]{1,1500}$/;

/** One event of the subgraph (logic/sources/event.js), reduced to what the audit needs. */
function keptEvent(e) {
  if (!e || typeof e.name !== 'string' || !ID.test(String(e.escrowId ?? ''))) return null;
  const a = e.args ?? {};
  return Object.freeze({
    name: e.name, escrowId: String(e.escrowId), txHash: txOrNull(e.txHash), chain: e.chain === 'lasna' ? 'lasna' : 'sepolia',
    // blockTimestamp from the subgraph event; time once read back from storage.
    time: num(e.blockTimestamp ?? e.time),
    args: Object.freeze({
      amount: str(a.amount), dao: ADDRESS.test(a.dao ?? '') ? a.dao : null, beneficiary: ADDRESS.test(a.beneficiary ?? '') ? a.beneficiary : null,
      oldDeadline: str(a.oldDeadline), newDeadline: str(a.newDeadline), refundBy: a.refundBy === 'homeowner' ? 'homeowner' : null,
    }),
  });
}

/** A transaction sent by the visitor (useWalletRun run.txs: { label, hash }). */
function keptTx(x) {
  const hash = txOrNull(x?.hash);
  return hash && typeof x.label === 'string' ? Object.freeze({ label: x.label, hash, chain: x.chain === 'lasna' ? 'lasna' : 'sepolia' }) : null;
}

/** A rejected attempt or a checkpoint of the run (logic/wallet.js walletAttempts, walletCheckpoints, walletCallers). */
function keptAttempt(a) {
  if (!a || typeof a.step !== 'string') return null;
  return Object.freeze({
    step: a.step, contract: a.contract ?? null, function: a.function ?? null, reason: a.reason ?? null, txHash: txOrNull(a.txHash),
    timestamp: num(a.timestamp), ...(a.checkpoint ? { checkpoint: true } : {}), ...(a.caller ? { caller: true } : {}),
  });
}

const has = (events, name) => events.some((e) => e.name === name);

/** How the run ended, from its events: 'fallback', 'paid', 'refunded', 'rejected' (attempt refused, funds held) or 'locked'. */
export function runOutcome(events, attempts = []) {
  if (has(events, 'FallbackClaimed')) return 'fallback';
  if (has(events, 'FundsReleased')) return 'paid';
  if (has(events, 'FundsRefunded')) return 'refunded';
  if (attempts.some((a) => a.reason && !a.checkpoint && !a.caller)) return 'rejected';
  return 'locked';
}

/**
 * Record of one wallet run. escrowIds: the subgraph ids (a dedicated stack's carry its offset), in play order.
 * Returns null without a valid scenario or escrow.
 */
export function runRecord({ scenarioId, stack = null, account = null, escrowIds = [], txs = [], attempts = [], events = [], extra = {}, track = null, now }) {
  const ids = (Array.isArray(escrowIds) ? escrowIds : []).map(String).filter((id) => ID.test(id));
  if (typeof scenarioId !== 'string' || !scenarioId || ids.length === 0) return null;
  const kept = events.map(keptEvent).filter(Boolean).filter((e) => ids.includes(e.escrowId));
  const tries = attempts.map(keptAttempt).filter(Boolean);
  const times = kept.map((e) => e.time).filter((x) => x !== null);
  const at = Number.isFinite(now) ? Math.floor(now) : null;
  return Object.freeze({
    key: `${scenarioId}:${ids.join(',')}`,
    scenarioId, stack: stack ?? null,
    // Contract deployment of the run ('v2' | 'v3'), derived from its subgraph ids (never stored apart from them).
    deployment: runDeployment({ escrowIds: ids }), account: ADDRESS.test(account ?? '') ? account : null,
    // A plan run: its tracking page (labels and escrow ids only), where its proofs are read again.
    track: typeof track === 'string' && TRACK.test(track) ? track : null,
    escrowIds: Object.freeze(ids),
    startedAt: times.length ? Math.min(...times) : at,
    // The last event read so far (null before the subgraph indexes one).
    endedAt: times.length ? Math.max(...times) : null,
    outcome: runOutcome(kept, tries),
    txs: Object.freeze(txs.map(keptTx).filter(Boolean)),
    attempts: Object.freeze(tries),
    events: Object.freeze(kept),
    extra: Object.freeze({
      faucetTx: txOrNull(extra.faucetTx), topUpTx: txOrNull(extra.topUpTx), resyncTx: txOrNull(extra.resyncTx),
    }),
  });
}

/**
 * Adds or updates a run (same key: same scenario and escrows) and numbers it: run 1, 2… per scenario, in play order.
 * At most MAX_RUNS_PER_SCENARIO per scenario (the oldest goes). Returns a new array.
 */
export function upsertRun(runs, record) {
  if (!record) return runs;
  const list = Array.isArray(runs) ? runs : [];
  const old = list.find((r) => r.key === record.key);
  if (old) return list.map((r) => (r === old ? Object.freeze({ ...record, n: old.n, startedAt: old.startedAt ?? record.startedAt }) : r));
  const mine = list.filter((r) => r.scenarioId === record.scenarioId);
  const n = mine.reduce((m, r) => Math.max(m, r.n ?? 0), 0) + 1;
  const drop = mine.length >= MAX_RUNS_PER_SCENARIO ? mine.slice().sort((a, b) => a.n - b.n)[0] : null;
  return [...list.filter((r) => r !== drop), Object.freeze({ ...record, n })];
}

/**
 * True when every escrow of the list was locked by this account (FundsLocked, homeowner = account): a plan locked
 * before its run was kept (another tab, an older version) is then recognised as the visitor's own.
 */
export function lockedBy(events, escrowIds, account) {
  if (!ADDRESS.test(account ?? '')) return false;
  const ids = (Array.isArray(escrowIds) ? escrowIds : []).map(String);
  const me = account.toLowerCase();
  return ids.length > 0 && ids.every((id) => (events ?? []).some((e) => e?.name === 'FundsLocked' && String(e.escrowId) === id
    && String(e.args?.dao ?? '').toLowerCase() === me));
}

/** The run of these escrows (any scenario), or null: a plan's tracking page finds the run its form saved. */
export function runOfEscrows(runs, escrowIds) {
  const key = (Array.isArray(escrowIds) ? escrowIds : []).map(String).join(',');
  return (Array.isArray(runs) ? runs : []).find((r) => r.escrowIds.join(',') === key) ?? null;
}

const CLOSING = new Set(['FundsReleased', 'FundsRefunded']);

/**
 * True while one escrow of the run is not closed yet (no release, no refund read): the run goes on by itself on chain
 * (Reactive's CRON or callback), so coming back to the scenario follows it live.
 */
export function runOpen(record) {
  if (!record || !Array.isArray(record.escrowIds) || record.escrowIds.length === 0) return false;
  return record.escrowIds.some((id) => !record.events.some((e) => e.escrowId === id && CLOSING.has(e.name)));
}

/** The runs of one scenario, the latest first. */
export function runsOf(runs, scenarioId) {
  return (Array.isArray(runs) ? runs : []).filter((r) => r.scenarioId === scenarioId).sort((a, b) => b.n - a.n);
}

const stamp = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString() : null);

/** 'omni-escrow-s2-your-run-2-20261118-2105Z.json': scenario, run number and UTC start (minute). */
export function runFileName(record) {
  const iso = stamp(record?.startedAt);
  const when = iso ? `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 16).replace(':', '')}Z` : 'testnet';
  return `omni-escrow-${String(record?.scenarioId ?? 'run').toLowerCase()}-your-run-${record?.n ?? 1}-${when}.json`;
}

/** 'Run 2 · 18 Nov 21:05 UTC · escrow #233': the line of a run in the list (escrow numbers as on their contract). */
export function runLabel(record) {
  const iso = stamp(record?.startedAt);
  const date = iso ? `${new Date(record.startedAt * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })} ${iso.slice(11, 16)} UTC` : '';
  const ids = (record?.escrowIds ?? []).map((id) => `#${shownEscrowId(id)}`).join(', ');
  return [`Run ${record?.n ?? 1}`, date, ids ? `escrow ${ids}` : ''].filter(Boolean).join(' · ');
}

/** Runs read back from storage: only well-formed records (anything else is dropped). */
export function parseHistory(text) {
  try {
    const list = JSON.parse(text ?? '[]');
    if (!Array.isArray(list)) return [];
    return list.map((r) => {
      const rec = runRecord({ ...r, now: r?.startedAt });
      return rec && Number.isInteger(r.n) && r.n > 0
        ? Object.freeze({ ...rec, n: r.n, startedAt: num(r.startedAt) ?? rec.startedAt, endedAt: num(r.endedAt) ?? rec.endedAt })
        : null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/** Runs of a and b together (same key: the one of a wins), numbered again per scenario only where two collide. */
function mergeRuns(a, b) {
  // Nothing new: the same array (React's useSyncExternalStore needs a stable snapshot).
  let out = a;
  for (const r of b) if (!out.some((x) => x.key === r.key)) out = upsertRun(out, { ...r, n: undefined });
  return out;
}

/**
 * Store of the runs: storage is injectable (tests). legacy: the older per-tab store, moved over once. now: clock in
 * seconds (tests). A blocked storage keeps the runs in memory. refresh() re-reads the storage (another tab saved).
 */
export function createWalletHistory(storage = null, { legacy = null, now = () => Date.now() / 1000 } = {}) {
  const fresh = (list) => list.filter((r) => !Number.isFinite(r.startedAt) || now() - r.startedAt <= KEEP_DAYS * 86400);
  const read = () => {
    try { return fresh(parseHistory(storage?.getItem(HISTORY_KEY))); } catch { return []; }
  };
  const write = () => {
    try { storage?.setItem(HISTORY_KEY, JSON.stringify(runs)); } catch { /* storage blocked: kept in memory */ }
  };
  let runs = read();
  let old = [];
  try { old = fresh(parseHistory(legacy?.getItem(HISTORY_KEY))); } catch { old = []; }
  if (old.length) {
    runs = mergeRuns(runs, old);
    write();
    try { legacy.removeItem(HISTORY_KEY); } catch { /* nothing to clean */ }
  }
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  return {
    getSnapshot: () => runs,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    save(record) {
      // Saved on every update of the run in play: an unchanged record changes nothing (no write, no re-render).
      // Another tab may have saved runs since: they are read first, so none is overwritten.
      const merged = mergeRuns(runs, read());
      if (merged !== runs) { runs = merged; notify(); }
      const known = record ? runs.find((r) => r.key === record.key) : null;
      if (known && JSON.stringify({ ...record, n: known.n, startedAt: known.startedAt }) === JSON.stringify(known)) return;
      const next = upsertRun(runs, record);
      if (next === runs) return;
      runs = next;
      write();
      notify();
    },
    refresh() {
      const next = mergeRuns(runs, read());
      if (next === runs) return;
      runs = next;
      notify();
    },
  };
}

function browserStorage(name) {
  try { return typeof window !== 'undefined' ? window[name] : null; } catch { return null; }
}

/** The store of the app (one per page, shared by the tabs through localStorage). */
export const walletHistory = createWalletHistory(browserStorage('localStorage'), { legacy: browserStorage('sessionStorage') });
// Another tab saved a run: this page shows it too.
try {
  if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === HISTORY_KEY) walletHistory.refresh(); });
} catch { /* no window events */ }

// Scenario → testnet escrow association of Real run (public table config/live-scenarios.json, read by App.jsx and
// passed here as a parameter: this module stays pure and testable under node --test).
// A scenario reads ONLY its own escrow; a scenario without association is 'not-run' ('Not run on testnet yet'),
// never another escrow.
// Real run sentences (story, step labels) never announce an amount that is not the real escrow's: amountLabel
// formats the amount only from the escrow data (amount + token decimals + symbol), otherwise the sentence is
// rendered without amount. No decimals or symbol is assumed here.
import { hasCopy, t } from '../copy/en.js';
import { reactiveTxOf } from './reactive-tx.js';

const DECIMAL = /^(0|[1-9][0-9]*)$/;
const SYMBOL = /^[A-Za-z0-9.$_-]{1,16}$/;
const MAX_DECIMALS = 36;

/**
 * Amount label of a real escrow: base units divided by 10^decimals, English grouping, then 'test' and the token symbol:
 * every escrow is on a testnet, so the money is test money on every screen (examples in tests/cockpit-live-amount.test.mjs).
 * @param {{ amount?: string|number|bigint, decimals?: number|string, symbol?: string }|null} escrow
 * @returns {string|null} null when the amount, the decimals or the symbol is missing or malformed.
 */
export function amountLabel(escrow) {
  if (!escrow || typeof escrow !== 'object') return null;
  const { amount, decimals, symbol } = escrow;
  let raw;
  if (typeof amount === 'bigint' && amount >= 0n) raw = amount;
  else if (typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0) raw = BigInt(amount);
  else if (typeof amount === 'string' && DECIMAL.test(amount.trim())) raw = BigInt(amount.trim());
  else return null;
  const d = typeof decimals === 'string' && /^\d+$/.test(decimals) ? Number(decimals) : decimals;
  if (!Number.isInteger(d) || d < 0 || d > MAX_DECIMALS) return null;
  if (typeof symbol !== 'string' || !SYMBOL.test(symbol)) return null;
  const unit = 10n ** BigInt(d);
  const whole = (raw / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = d === 0 ? '' : (raw % unit).toString().padStart(d, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''} test ${symbol}`;
}

/**
 * A scenario sentence in Real run (story or step label key). A key with an amount has a live variant
 * 'live.<key>' ({amount} from amountLabel) and 'live.<key>.noAmount'; any other key is returned as is.
 */
export function liveSentence(key, escrow) {
  const liveKey = `live.${key}`;
  if (!hasCopy(liveKey)) return t(key);
  const amount = amountLabel(escrow);
  return amount ? t(liveKey, { amount }) : t(`${liveKey}.noAmount`);
}

/**
 * Sentence of a scenario for the selected mode: Simulate keeps the fixture copy; Real run ('live') and Your wallet
 * ('wallet') read a real escrow and use liveSentence.
 */
export function scenarioSentence(key, { mode, escrow = null } = {}) {
  return mode === 'live' || mode === 'wallet' ? liveSentence(key, escrow) : t(key);
}
const HEX = /^0x[0-9a-fA-F]+$/;

/**
 * Escrow id → decimal string. Accepts "1", 1, 1n and the hex form "0x1" (if the subgraph emits it).
 * Throws a TypeError on anything else (negative, fractional, empty, malformed).
 */
export function normalizeEscrowId(id) {
  if (typeof id === 'bigint') {
    if (id < 0n) throw new TypeError(`invalid escrowId: ${id}`);
    return id.toString(10);
  }
  if (typeof id === 'number') {
    if (!Number.isSafeInteger(id) || id < 0) throw new TypeError(`invalid escrowId: ${id}`);
    return String(id);
  }
  if (typeof id === 'string') {
    const s = id.trim();
    if (DECIMAL.test(s)) return s;
    if (/^[0-9]+$/.test(s)) return BigInt(s).toString(10); // leading zeros
    if (HEX.test(s)) return BigInt(s).toString(10);
  }
  throw new TypeError(`invalid escrowId: ${String(id)}`);
}

/** Same as normalizeEscrowId, null instead of an exception. */
export function tryNormalizeEscrowId(id) {
  try {
    return id === null || id === undefined ? null : normalizeEscrowId(id);
  }
  catch {
    return null;
  }
}

/**
 * Escrow(s) of a scenario in Real run. A value of config/live-scenarios.json is either one escrow id (number or
 * string) or { "escrows": [ids…], "until": unix seconds? } written by scripts/live-scenarios.sh:
 * - escrows: every escrow of the scenario in play order (E2 plays its chapter 2, E2b, on its own escrow);
 * - until: end of the played scenario; later events (the CRON refund of an escrow left LOCKED, at its deadline) are
 *   outside the scenario and are not read.
 * @param {string} scenarioId
 * @param {Record<string, number|string|{escrows:Array<number|string>, until?:number}>} mapping
 * @returns {{ status: 'mapped', escrowId: string, escrowIds: string[], until: number|null } | { status: 'not-run' }}
 */
export function resolveLiveEscrow(scenarioId, mapping) {
  const notRun = Object.freeze({ status: 'not-run' });
  if (!mapping || typeof mapping !== 'object' || typeof scenarioId !== 'string') return notRun;
  if (!Object.prototype.hasOwnProperty.call(mapping, scenarioId)) return notRun;
  const value = mapping[scenarioId];
  const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  const raw = isObject ? value.escrows : [value];
  if (!Array.isArray(raw) || raw.length === 0) return notRun;
  const escrowIds = raw.map(tryNormalizeEscrowId);
  if (escrowIds.some((id) => id === null) || new Set(escrowIds).size !== escrowIds.length) return notRun;
  let until = null;
  if (isObject && value.until !== undefined && value.until !== null) {
    if (!Number.isSafeInteger(value.until) || value.until <= 0) return notRun;
    until = value.until;
  }
  return Object.freeze({ status: 'mapped', escrowId: escrowIds[0], escrowIds: Object.freeze(escrowIds), until });
}

/**
 * Testnet escrows of a scenario or a plan, as a list of decimal ids, or null when it was not run on testnet.
 * Accepts the plan form { "escrowIds": [ids…] } (an empty list = no association) and every existing form of
 * resolveLiveEscrow (one id, or { escrows, until }), returned as a list (one element for a single escrow).
 * null means: show 'Not run on testnet yet' and read nothing (never another escrow).
 * @param {string} scenarioId
 * @param {object} config parsed config/live-scenarios.json
 * @returns {string[]|null}
 */
export function escrowIdsFor(scenarioId, config) {
  if (!config || typeof config !== 'object' || typeof scenarioId !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(config, scenarioId)) return null;
  const value = config[scenarioId];
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && 'escrowIds' in value) {
    if (!Array.isArray(value.escrowIds) || value.escrowIds.length === 0) return null;
    const ids = value.escrowIds.map(tryNormalizeEscrowId);
    if (ids.some((id) => id === null) || new Set(ids).size !== ids.length) return null;
    return Object.freeze(ids);
  }
  const resolved = resolveLiveEscrow(scenarioId, config);
  return resolved.status === 'mapped' ? Object.freeze([...resolved.escrowIds]) : null;
}

/** Trade copy key of a recorded trade label ('New heating installer' → 'new-heating-installer'). */
export function tradeKeyOf(label) {
  if (typeof label !== 'string') return null;
  const key = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return key || null;
}

/**
 * Stage facts of a recorded plan run, keyed by escrow id: the run of deployments/testnet.json liveScenarios whose
 * escrowIds are exactly `escrowIds` (same ids, same order). Each entry: { stage, trade (copy key), replaces,
 * refundedBy, reactiveTx } read as recorded; a missing field stays null (nothing is invented). null when no recorded
 * run matches.
 * @param {object} deployment parsed deployments/testnet.json
 * @param {string[]} escrowIds escrows of the plan (escrowIdsFor)
 */
export function liveRunStages(deployment, escrowIds) {
  const runs = deployment?.liveScenarios;
  const ids = Array.isArray(escrowIds) ? escrowIds.map(tryNormalizeEscrowId) : [];
  if (!runs || typeof runs !== 'object' || ids.length === 0 || ids.includes(null)) return null;
  const found = Object.entries(runs).find(([, r]) => Array.isArray(r?.escrowIds) && Array.isArray(r?.stages)
    && r.escrowIds.length === ids.length && r.escrowIds.every((id, i) => tryNormalizeEscrowId(id) === ids[i]));
  if (!found) return null;
  const [runKey, run] = found;
  const out = {};
  for (const s of run.stages) {
    const id = tryNormalizeEscrowId(s?.escrowId);
    if (id === null) continue;
    const str = (v) => (typeof v === 'string' && v ? v : null);
    out[id] = Object.freeze({
      stage: str(s.stage),
      trade: tradeKeyOf(s.trade),
      replaces: s.replaces === undefined || s.replaces === null ? null : tryNormalizeEscrowId(s.replaces),
      refundedBy: str(s.refundedBy),
      reactiveTx: str(s.reactiveTx),
      // Chain of that transaction for this run (logic/reactive-tx.js): its proof link goes to the right explorer.
      reactiveTxChain: reactiveTxOf(runKey, s)?.chain ?? null,
    });
  }
  return Object.freeze(out);
}

/**
 * True when the scenario or plan `id` was run on testnet: config/live-scenarios.json associates escrows (or runs)
 * with it. Single source of the 'Simulated' badges and of the proof line of the home page.
 */
export function hasLiveRun(id, liveScenarios) {
  return escrowIdsFor(id, liveScenarios) !== null;
}

/**
 * Events of the scenario's escrows only (exact comparison of normalised ids: escrow 1 never captures 10 or 12), and,
 * with `until`, only those at or before that time (seconds). Pure.
 */
export function filterEventsByEscrows(events, escrowIds, { until = null } = {}) {
  const wanted = new Set((Array.isArray(escrowIds) ? escrowIds : [escrowIds]).map(tryNormalizeEscrowId).filter((id) => id !== null));
  if (wanted.size === 0 || !Array.isArray(events)) return [];
  return events.filter((ev) => ev && wanted.has(tryNormalizeEscrowId(ev.escrowId))
    && (until === null || (Number.isFinite(ev.blockTimestamp) && ev.blockTimestamp <= until)));
}

/**
 * Real times of the associated escrows, read from the live typed events: lock, verification and closing times and
 * the deadline (Escrow.deadline of the subgraph, carried by FundsLocked; DeadlineExtended moves it). One record per
 * escrow of `escrowIds`, in that order; null fields when not indexed. Pure.
 * @returns {Array<{ escrowId: string, lockedAt: number|null, verifiedAt: number|null, closedAt: number|null, deadline: number|null }>}
 */
export function liveEscrowTimes(events, escrowIds) {
  const ids = (Array.isArray(escrowIds) ? escrowIds : [escrowIds]).map(tryNormalizeEscrowId).filter((id) => id !== null);
  const sec = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const byId = new Map(ids.map((id) => [id, { escrowId: id, lockedAt: null, verifiedAt: null, closedAt: null, deadline: null }]));
  const list = filterEventsByEscrows(events, ids).slice().sort((a, b) => (sec(a.blockTimestamp) ?? 0) - (sec(b.blockTimestamp) ?? 0));
  for (const ev of list) {
    const r = byId.get(tryNormalizeEscrowId(ev.escrowId));
    const at = sec(ev.blockTimestamp);
    if (ev.name === 'FundsLocked') {
      r.lockedAt = r.lockedAt ?? at;
      r.deadline = sec(ev.args?.deadline) ?? r.deadline;
    } else if (ev.name === 'DeadlineExtended') r.deadline = sec(ev.args?.newDeadline) ?? r.deadline;
    else if (ev.name === 'MilestoneVerified' || ev.name === 'EscrowVerified') r.verifiedAt = r.verifiedAt ?? at;
    else if (ev.name === 'FundsReleased' || ev.name === 'FundsRefunded' || ev.name === 'FallbackClaimed') r.closedAt = r.closedAt ?? at;
  }
  return ids.map((id) => Object.freeze({ ...byId.get(id) }));
}

/** Events of one escrow only (exact comparison of normalised ids: escrow 1 never captures 10 or 12). Pure. */
export function filterEventsByEscrow(events, escrowId) {
  const wanted = tryNormalizeEscrowId(escrowId);
  if (wanted === null || !Array.isArray(events)) return [];
  return events.filter((ev) => ev && tryNormalizeEscrowId(ev.escrowId) === wanted);
}

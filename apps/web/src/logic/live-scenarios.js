// Scenario → testnet escrow association of Real run (public table config/live-scenarios.json, read by App.jsx and
// passed here as a parameter: this module stays pure and testable under node --test).
// A scenario reads ONLY its own escrow; a scenario without association is 'not-run' ('Not run on testnet yet'),
// never another escrow.
// Real run sentences (story, step labels) never announce an amount that is not the real escrow's: amountLabel
// formats the amount only from the escrow data (amount + token decimals + symbol), otherwise the sentence is
// rendered without amount. No decimals or symbol is assumed here.
import { hasCopy, t } from '../copy/en.js';

const DECIMAL = /^(0|[1-9][0-9]*)$/;
const SYMBOL = /^[A-Za-z0-9.$_-]{1,16}$/;
const MAX_DECIMALS = 36;

/**
 * Amount label of a real escrow: base units divided by 10^decimals, English grouping, then the token symbol
 * (examples in tests/cockpit-live-amount.test.mjs).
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
  return `${whole}${frac ? `.${frac}` : ''} ${symbol}`;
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
 * Events of the scenario's escrows only (exact comparison of normalised ids: escrow 1 never captures 10 or 12), and,
 * with `until`, only those at or before that time (seconds). Pure.
 */
export function filterEventsByEscrows(events, escrowIds, { until = null } = {}) {
  const wanted = new Set((Array.isArray(escrowIds) ? escrowIds : [escrowIds]).map(tryNormalizeEscrowId).filter((id) => id !== null));
  if (wanted.size === 0 || !Array.isArray(events)) return [];
  return events.filter((ev) => ev && wanted.has(tryNormalizeEscrowId(ev.escrowId))
    && (until === null || (Number.isFinite(ev.blockTimestamp) && ev.blockTimestamp <= until)));
}

/** Events of one escrow only (exact comparison of normalised ids: escrow 1 never captures 10 or 12). Pure. */
export function filterEventsByEscrow(events, escrowId) {
  const wanted = tryNormalizeEscrowId(escrowId);
  if (wanted === null || !Array.isArray(events)) return [];
  return events.filter((ev) => ev && tryNormalizeEscrowId(ev.escrowId) === wanted);
}

// Subgraph lag: the chain answers a few blocks before the index. Two rules keep the screen honest and the Studio
// quota safe (3,000 queries a day, x-ratelimit-limit of the subgraph):
// - a step is ticked as soon as a direct read of the chain (escrowState through the visitor's wallet) shows it, with
//   no transaction hash: 'Confirmed on-chain, details still indexing' until the subgraph brings the event;
// - the subgraph is read faster only during an active wait of ONE run (the visitor's run in play, nothing to click,
//   Reactive or the index still to come); everywhere else it keeps the steady pace, pauses while the tab is hidden
//   (logic/sources/live-source.js) and stops once the run is settled.
// Pure module (node --test): no React, no fetch.
import { STATE } from './escrow-states.js';
import { makeEvent } from './sources/event.js';

/** Steady pace of the subgraph reads (same as live-source DEFAULT_INTERVAL_MS): 360 queries an hour, one tab. */
export const STEADY_REREAD_MS = 10_000;
/** Faster pace, only during an active wait of one run: 1,200 queries an hour while it lasts. */
export const FAST_REREAD_MS = 3_000;
/** Daily query quota of the Studio subgraph (x-ratelimit-limit). */
export const STUDIO_DAILY_QUOTA = 3_000;

/** Interval of the next subgraph read: the faster pace during an active wait, else the steady one. */
export function rereadIntervalMs({ activeWait = false } = {}) {
  return activeWait ? FAST_REREAD_MS : STEADY_REREAD_MS;
}

/**
 * Active wait of the visitor's run: their escrow is locked, the run is the one in play (not a run read again from the
 * list), the wallet asks nothing of them, and the chain or the index still has something to bring (the run is not
 * closed on chain yet, or it is but the subgraph has not indexed the close).
 */
export function isActiveWait({ inWallet, reviewing, locked, needsYou, closed, indexing }) {
  if (!inWallet || reviewing || !locked || needsYou) return false;
  return !closed || Boolean(indexing);
}

/** Queries a day of one visible tab reading every `intervalMs` for `minutes` (the quota arithmetic of the runbook). */
export function queriesFor(intervalMs, minutes) {
  if (!(intervalMs > 0) || !(minutes > 0)) return 0;
  return Math.ceil((minutes * 60_000) / intervalMs);
}

const CLOSE_EVENT = Object.freeze({ [STATE.RELEASED]: 'FundsReleased', [STATE.REFUNDED]: 'FundsRefunded' });

/**
 * Events the chain already shows for the followed escrow but the subgraph has not indexed yet. `onchain`: escrowState
 * code read through the wallet (logic/escrow-states.js STATE), `verified`: ProofVerifier.isVerified. Each event has no
 * transaction hash and carries `chainOnly: true`; its time is the read time (`nowS`), after every indexed event.
 * `skip`: event names never synthesised (a step whose caller only the visitor's receipt can settle, S5).
 * @returns {object[]} typed events (logic/sources/event.js), empty when the index has caught up or nothing is known
 */
export function chainOnlyEvents(events, { escrowId, onchain, verified = false, nowS, skip = [] }) {
  if (escrowId === null || escrowId === undefined || !Number.isInteger(onchain) || onchain <= 0) return [];
  const id = String(escrowId);
  const indexed = new Set((events ?? []).filter((e) => String(e.escrowId) === id).map((e) => e.name));
  const wanted = ['FundsLocked'];
  if (verified || onchain === STATE.VERIFIED) wanted.push('MilestoneVerified');
  if (CLOSE_EVENT[onchain]) wanted.push(CLOSE_EVENT[onchain]);
  const latest = Math.max(0, ...(events ?? []).map((e) => Number(e.blockTimestamp) || 0));
  const at = Math.max(Number(nowS) || 0, latest + 1);
  return wanted
    .filter((name) => !indexed.has(name) && !skip.includes(name))
    .map((name) => Object.freeze({ ...makeEvent({ name, escrowId: id, txHash: null, blockTimestamp: at }), chainOnly: true }));
}

/** True when at least one observation was read on the chain only (its event not indexed yet). */
export function hasChainOnly(observations) {
  return Object.values(observations ?? {}).some((o) => Boolean(o?.chainOnly));
}

const CLOSING = new Set(['FundsReleased', 'FundsRefunded', 'FallbackClaimed']);

/**
 * True when every escrow of `ids` has a closing event among the indexed `events` (released, refunded, or claimed by
 * the fallback): the run is settled and the subgraph has nothing more to bring, so its reads stop.
 */
export function escrowsSettled(events, ids) {
  const list = (ids ?? []).map(String);
  if (list.length === 0) return false;
  const closed = new Set((events ?? []).filter((e) => CLOSING.has(e.name) && !e.chainOnly).map((e) => String(e.escrowId)));
  return list.every((id) => closed.has(id));
}

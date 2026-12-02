// Live source: read-only access to the subgraph. The URL is passed by the caller (App.jsx reads it from the Vite
// environment variable VITE_SUBGRAPH_URL; no value in the code). fetch and scheduler are injectable.
// No transaction, no signature: the cockpit only reads.
import { t } from '../../copy/en.js';
import { observeSteps } from '../comparison.js';
import { filterEventsByEscrows, normalizeEscrowId, resolveLiveEscrow, tryNormalizeEscrowId } from '../live-scenarios.js';
import { cockpitQuery } from '../queries.js';
import { isSnapshotAvailable, snapshotResponse, SNAPSHOT_QUERY_KEY } from '../subgraph-snapshot.js';
import { compareEvents, makeEvent } from './event.js';

/** Typed Live events → normalised events of the step comparison (logic/comparison.js), in chain order. */
export function toObservedEvents(typedEvents) {
  return [...typedEvents].sort(compareEvents).map((e) => Object.freeze({
    name: e.name,
    contract: e.contract,
    escrowId: String(e.escrowId),
    txHash: e.txHash,
    timestamp: e.blockTimestamp,
    args: { ...e.args },
    chain: e.chain,
    // Read on the chain only (logic/subgraph-lag.js): no hash yet, 'details still indexing'.
    ...(e.chainOnly ? { chainOnly: true } : {}),
  }));
}

/**
 * Actual column of a scenario in Real run: observations of its steps from the subgraph events only (never from a
 * fixture). `indexed`: a later successful read confirmed the current state (rejected attempts and waits).
 * `attempts` (Your wallet only): the visitor's reverted transactions, read from their receipts (logic/wallet.js
 * walletAttempts, plus the S4 checkpoints walletCheckpoints); Real run passes none, so its rejected steps stay
 * 'Not indexed'. `held` (Your wallet, S4): wait steps observed only at the engine's checkpoint. `callerSteps` (Your
 * wallet, S5): transition steps whose caller (the visitor) is settled from the visitor's receipt (walletCallers).
 * @returns {{ ran: true, observations: Record<string, object|null>, indexed: boolean }}
 */
export function liveObservations(scenario, typedEvents, { indexed = false, attempts = [], held = [], callerSteps = [] } = {}) {
  return {
    ran: true,
    observations: observeSteps(scenario.steps, toObservedEvents(typedEvents), { confirmed: indexed, attempts, held, callerSteps }),
    indexed,
  };
}

/**
 * Polling interval. The Studio subgraph allows 3,000 queries a day (x-ratelimit-limit): at 10 s, one visible tab
 * makes 360 queries an hour, and a hidden tab none (see `visibility` in createLiveSource).
 */
export const DEFAULT_INTERVAL_MS = 10_000;
/** HTTP status of the subgraph when its daily query quota is spent. */
export const HTTP_TOO_MANY_REQUESTS = 429;
export const MISSING_SUBGRAPH_URL = 'MISSING_SUBGRAPH_URL';

export class LiveSourceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'LiveSourceError';
    this.code = code;
    Object.assign(this, details);
  }
}

function present(value) {
  return value !== null && value !== undefined && value !== '';
}

/**
 * One Escrow entity of the subgraph → typed events (same type as Simulate).
 * The subgraph keeps one hash per step: lockTxHash, proofTxHash, verifyTxHash, releaseTxHash, refundTxHash,
 * plus the deadlineExtensions and callbackSkips logs. A fallback claim (releasePath FALLBACK) emits FundsReleased then
 * FallbackClaimed in the same transaction, like claimFallback.
 */
export function escrowToEvents(escrow) {
  if (!escrow || !present(escrow.id)) return [];
  const rawId = escrow.escrowId ?? escrow.id;
  const escrowId = tryNormalizeEscrowId(rawId) ?? String(rawId);
  const events = [];
  if (present(escrow.lockTxHash)) {
    events.push(makeEvent({
      name: 'FundsLocked', escrowId, txHash: escrow.lockTxHash, blockTimestamp: escrow.lockedAt,
      args: {
        dao: escrow.dao ?? null, beneficiary: escrow.beneficiary ?? null, amount: escrow.amount ?? null,
        ...(present(escrow.signer) ? { signer: escrow.signer } : {}),
        // Deadline of the Escrow entity (set by EscrowTermsSet in the lock transaction), only when indexed.
        ...(present(escrow.deadline) ? { deadline: escrow.deadline } : {}),
      },
    }));
  }
  for (const ext of escrow.deadlineExtensions ?? []) {
    events.push(makeEvent({
      name: 'DeadlineExtended', escrowId, txHash: ext.txHash, blockTimestamp: ext.timestamp,
      args: { oldDeadline: ext.oldDeadline, newDeadline: ext.newDeadline },
    }));
  }
  if (present(escrow.proofTxHash)) {
    events.push(makeEvent({
      name: 'MilestoneVerified', escrowId, txHash: escrow.proofTxHash, blockTimestamp: escrow.verifiedAt ?? escrow.lockedAt,
      args: { proofHash: escrow.proofHash ?? null },
    }));
  }
  // verifyTxHash = transaction of EscrowVerified, or else the one of MilestoneVerified (already emitted above).
  if (present(escrow.verifyTxHash) && escrow.verifyTxHash !== escrow.proofTxHash) {
    events.push(makeEvent({
      name: 'EscrowVerified', escrowId, txHash: escrow.verifyTxHash, blockTimestamp: escrow.verifiedAt,
      args: { proofHash: escrow.proofHash ?? null, verifiedAt: escrow.verifiedAt ?? null },
    }));
  }
  if (present(escrow.releaseTxHash)) {
    const args = { beneficiary: escrow.beneficiary ?? null, amount: escrow.releasedAmount ?? escrow.amount ?? null, proofHash: escrow.proofHash ?? null };
    events.push(makeEvent({ name: 'FundsReleased', escrowId, txHash: escrow.releaseTxHash, blockTimestamp: escrow.closedAt, args }));
    if (escrow.releasePath === 'FALLBACK') {
      events.push(makeEvent({ name: 'FallbackClaimed', escrowId, txHash: escrow.releaseTxHash, blockTimestamp: escrow.closedAt, args }));
    }
  }
  if (present(escrow.refundTxHash)) {
    events.push(makeEvent({
      name: 'FundsRefunded', escrowId, txHash: escrow.refundTxHash, blockTimestamp: escrow.closedAt,
      args: { dao: escrow.dao ?? null, amount: escrow.amount ?? null },
    }));
  }
  // A callback the escrow skipped without reverting (late, or on an escrow already closed): action = selector.
  for (const skip of escrow.callbackSkips ?? []) {
    events.push(makeEvent({
      name: 'CallbackSkipped', escrowId, txHash: skip.txHash, blockTimestamp: skip.timestamp,
      args: { action: skip.action ?? null, state: skip.stateCode ?? null },
    }));
  }
  return events;
}

/**
 * GraphQL response → sorted typed events.
 * follow 'latest': only the most recently updated escrow (first of the response); 'all': every escrow.
 */
export function normalizeResponse(payload, { follow = 'latest' } = {}) {
  if (!payload || typeof payload !== 'object') throw new LiveSourceError('BAD_RESPONSE', t('live.error.badResponse'));
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    throw new LiveSourceError('GRAPHQL_ERROR', payload.errors.map((e) => e.message).join(' ; '));
  }
  const escrows = payload.data?.escrows;
  if (!Array.isArray(escrows)) throw new LiveSourceError('BAD_RESPONSE', t('live.error.noEscrows'));
  const chosen = follow === 'all' ? escrows : escrows.slice(0, 1);
  return chosen.flatMap(escrowToEvents).sort(compareEvents);
}

/**
 * One read of the subgraph → { data, origin }. origin 'subgraph': the subgraph's own answer. When the read fails
 * (network error, HTTP status not OK, GraphQL errors or a response without escrows) and a recorded snapshot is given
 * (logic/subgraph-snapshot.js), its response for the same escrows is served instead, with origin 'recorded'. Without
 * a snapshot the LiveSourceError is thrown, as before ('Live unavailable').
 */
export async function fetchWithSnapshot({ url, fetchImpl, query, snapshot = null, escrowIds = null }) {
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query }),
    });
    if (!res || !res.ok) {
      const status = res ? res.status : t('common.unknown');
      const message = status === HTTP_TOO_MANY_REQUESTS ? t('live.error.quota') : t('live.error.http', { status });
      throw new LiveSourceError('HTTP_ERROR', message, { status });
    }
    const payload = await res.json();
    // Same checks as normalizeResponse: GraphQL errors and malformed responses are failures of the read.
    normalizeResponse(payload, { follow: 'all' });
    return { data: payload.data, origin: 'subgraph' };
  } catch (err) {
    const recorded = isSnapshotAvailable(snapshot) ? snapshotResponse(snapshot, SNAPSHOT_QUERY_KEY, { escrowIds }) : null;
    if (recorded) return { data: recorded, origin: 'recorded' };
    throw err;
  }
}

/** The page's document when there is one (browser), else null: Node tests and SSR never pause. */
function defaultVisibility() {
  return typeof document === 'undefined' ? null : document;
}

function isHidden(visibility) {
  return Boolean(visibility && visibility.hidden);
}

/** Result of a Live source whose scenario has no testnet escrow: nothing is read. */
export const NOT_RUN_RESULT = Object.freeze({ status: 'not-run', events: Object.freeze([]) });

/**
 * Live source: { start(onEvent, onError, onPoll?) → Promise, stop() }.
 * Without URL: onError(LiveSourceError 'MISSING_SUBGRAPH_URL'), no fetch call.
 * onPoll({ at }) is called after each successful read (a later read confirms that the state did not change).
 * escrowId (decimal string, logic/live-scenarios.js): only the events of that escrow are delivered, whatever the
 * subgraph returns. escrowId null: the scenario was not run on testnet — start() resolves to NOT_RUN_RESULT and
 * fetch is never called. escrowId undefined: former behaviour (`follow`, latest escrows of the subgraph).
 * escrowIds (scenario with several escrows, E2) replaces escrowId when given; until (seconds) drops the events after
 * the end of the played scenario (logic/live-scenarios.js).
 * visibility (default: the page's document, null outside a browser): while `visibility.hidden`, polling is suspended
 * (no fetch, no timer); it resumes on 'visibilitychange'. The listener is added by start() and removed by stop().
 * HTTP 429 (daily quota of the subgraph spent): LiveSourceError 'HTTP_ERROR', status 429, message live.error.quota.
 * intervalMs: a number, or a function read before each scheduling (logic/subgraph-lag.js rereadIntervalMs: faster
 * only during an active wait); reschedule() applies a new pace at once instead of after the pending timer.
 * snapshotWithoutUrl (a recorded run, closed): with no URL configured, the recorded snapshot is served (origin
 * 'recorded') instead of the MISSING_SUBGRAPH_URL error, when the snapshot holds the followed escrows.
 */
export function createLiveSource({
  url, fetch: fetchFn, intervalMs = DEFAULT_INTERVAL_MS, schedule, clock = () => Date.now(), follow = 'latest', first, escrowId, escrowIds, until = null,
  visibility = defaultVisibility(), snapshot = null, snapshotWithoutUrl = false,
}) {
  const seen = new Set();
  let running = false;
  // 'subgraph' while the subgraph answers; 'recorded' after a failed read served from the recorded snapshot.
  let origin = null;
  let cancel = null;
  // Paused while the page is hidden: no read, no timer; the next read happens when the page is visible again.
  let paused = false;
  let inFlight = false;
  let handlers = null;
  let onVisibility = null;
  const notRun = escrowId === null;
  const target = escrowId === undefined || escrowId === null ? null : normalizeEscrowId(escrowId);
  const targets = target === null ? null
    : Array.isArray(escrowIds) && escrowIds.length > 0 ? escrowIds.map(normalizeEscrowId) : [target];
  const query = cockpitQuery(first, { escrowId: target, escrowIds: targets });
  // No URL, a recorded run: every read fails at once and is served from the snapshot (fetchWithSnapshot).
  const offline = !present(url) && snapshotWithoutUrl && target !== null && isSnapshotAvailable(snapshot)
    && Boolean(snapshotResponse(snapshot, SNAPSHOT_QUERY_KEY, { escrowIds: targets }));
  const readFetch = offline
    ? async () => { throw new LiveSourceError(MISSING_SUBGRAPH_URL, t('live.unavailable.missingUrl')); }
    : fetchFn;

  if (notRun) {
    return {
      query: null,
      status: 'not-run',
      escrowId: null,
      async start() {
        return NOT_RUN_RESULT;
      },
      stop() {},
      isRunning() {
        return false;
      },
      isPaused() {
        return false;
      },
    };
  }

  async function poll(onEvent, onError, onPoll) {
    cancel = null;
    if (!running) return;
    if (isHidden(visibility)) {
      paused = true;
      return;
    }
    inFlight = true;
    try {
      const read = await fetchWithSnapshot({ url, fetchImpl: readFetch, query, snapshot: target === null ? null : snapshot, escrowIds: targets });
      origin = read.origin;
      const payload = { data: read.data };
      const events = target === null
        ? normalizeResponse(payload, { follow })
        : filterEventsByEscrows(normalizeResponse(payload, { follow: 'all' }), targets, { until });
      for (const ev of events) {
        if (!running) return;
        if (seen.has(ev.id)) continue;
        seen.add(ev.id);
        onEvent(ev, clock());
      }
      if (running && onPoll) onPoll({ at: clock(), origin });
    } catch (err) {
      if (onError) onError(err instanceof LiveSourceError ? err : new LiveSourceError('NETWORK_ERROR', err?.message ?? String(err)));
    } finally {
      inFlight = false;
    }
    scheduleNext();
  }

  function currentInterval() {
    return typeof intervalMs === 'function' ? intervalMs() : intervalMs;
  }

  function scheduleNext() {
    if (!running || paused || !handlers || typeof schedule !== 'function') return;
    if (cancel) cancel();
    cancel = schedule(() => poll(...handlers), currentInterval());
  }

  function listenVisibility() {
    if (!visibility || typeof visibility.addEventListener !== 'function') return;
    onVisibility = () => {
      if (!running) return;
      if (isHidden(visibility)) {
        paused = true;
        if (cancel) cancel();
        cancel = null;
      } else if (paused) {
        paused = false;
        // A read still in flight schedules the next one itself when it ends.
        if (!inFlight && handlers) poll(...handlers);
      }
    };
    visibility.addEventListener('visibilitychange', onVisibility);
  }

  function unlistenVisibility() {
    if (onVisibility && visibility && typeof visibility.removeEventListener === 'function') {
      visibility.removeEventListener('visibilitychange', onVisibility);
    }
    onVisibility = null;
  }

  return {
    query,
    status: 'mapped',
    escrowId: target,
    async start(onEvent, onError, onPoll) {
      if (!present(url) && !offline) {
        const err = new LiveSourceError(MISSING_SUBGRAPH_URL, t('live.unavailable.missingUrl'));
        if (onError) onError(err);
        return err;
      }
      if (typeof readFetch !== 'function') {
        const err = new LiveSourceError('MISSING_FETCH', t('live.error.noFetch'));
        if (onError) onError(err);
        return err;
      }
      if (running) return null;
      running = true;
      paused = false;
      handlers = [onEvent, onError, onPoll];
      listenVisibility();
      await poll(onEvent, onError, onPoll);
      return null;
    },
    /** Applies the current pace now: the pending timer is replaced (a read in flight schedules the next one itself). */
    reschedule() {
      if (!inFlight) scheduleNext();
    },
    stop() {
      running = false;
      paused = false;
      handlers = null;
      unlistenVisibility();
      if (cancel) cancel();
      cancel = null;
    },
    isRunning() {
      return running;
    },
    /** Origin of the last successful read: 'subgraph', 'recorded' (snapshot after a failure) or null before any. */
    origin() {
      return origin;
    },
    /** True while polling is suspended because the page is hidden. */
    isPaused() {
      return running && paused;
    },
  };
}

/**
 * Live source of one scenario: resolves its testnet escrow in `mapping` (config/live-scenarios.json, passed by the
 * caller) and creates the source filtered on that escrow; a scenario without association gets a not-run source
 * (no fetch call).
 */
export function createScenarioLiveSource(scenarioId, mapping, options) {
  const resolved = resolveLiveEscrow(scenarioId, mapping);
  return resolved.status === 'mapped'
    ? createLiveSource({ ...options, escrowId: resolved.escrowId, escrowIds: resolved.escrowIds, until: resolved.until })
    : createLiveSource({ ...options, escrowId: null });
}

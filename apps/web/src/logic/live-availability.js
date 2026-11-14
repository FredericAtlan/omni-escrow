// Live availability: VITE_SUBGRAPH_URL missing, network or HTTP error, or GraphQL error.
// Output: a status and a reason, never a fallback to simulated data. The URL is read by the caller from
// import.meta.env.VITE_SUBGRAPH_URL (App.jsx), with no default value in the code.
import { t } from '../copy/en.js';

export const LIVE_REASONS = Object.freeze(['no_url', 'network', 'graphql']);
const GRAPHQL_CODES = new Set(['GRAPHQL_ERROR', 'BAD_RESPONSE']);

/** Subgraph URL from an environment object ({ VITE_SUBGRAPH_URL }), '' when absent. */
export function liveUrlFrom(env) {
  const raw = env && typeof env.VITE_SUBGRAPH_URL === 'string' ? env.VITE_SUBGRAPH_URL.trim() : '';
  return raw;
}

/**
 * @param {{ VITE_SUBGRAPH_URL?: string }} env
 * @param {null | { ok: true } | { error: { code?: string, status?: number } }} fetchResult last Live read, if any
 * @returns {{ available: boolean, reason: 'no_url'|'network'|'graphql'|null }}
 */
export function getLiveAvailability(env, fetchResult = null) {
  if (liveUrlFrom(env) === '') return Object.freeze({ available: false, reason: 'no_url' });
  if (fetchResult && fetchResult.error) {
    const reason = GRAPHQL_CODES.has(fetchResult.error.code) ? 'graphql' : 'network';
    return Object.freeze({ available: false, reason });
  }
  return Object.freeze({ available: true, reason: null });
}

/**
 * Texts of the Live unavailable panel, from the copy keys only; never a raw error code.
 * @returns {{ title: string, body: string, detail: string|null, offer: string }}
 */
export function unavailableCopy(availability, error = null) {
  if (availability.reason === 'no_url') {
    return { title: t('live.unavailable.title'), body: t('live.unavailable.missingUrl'), detail: null, offer: t('live.unavailable.offer') };
  }
  let detail;
  if (availability.reason === 'graphql') detail = t('live.error.badResponse');
  else if (error && error.status === 429) detail = t('live.error.quota');
  else if (error && Number.isInteger(error.status)) detail = t('live.error.http', { status: error.status });
  else detail = t('live.unavailable.networkError');
  return { title: t('live.unavailable.title'), body: t('live.unavailable.unreachable'), detail, offer: t('live.unavailable.offer') };
}

/** Empty Live run: the Actual column before any Live read ('Not run yet'), never filled from a fixture. */
export function emptyLiveRun() {
  return Object.freeze({ ran: false, observations: Object.freeze({}), indexed: false });
}

/**
 * Status 'not run on testnet' of a scenario without testnet escrow (config/live-scenarios.json): distinct from
 * 'Live is unavailable' (URL missing, subgraph in error). Nothing is read for it.
 */
export const NOT_RUN_ON_TESTNET = 'not_run_on_testnet';

/**
 * Live status of a scenario from its escrow resolution (logic/live-scenarios.js resolveLiveEscrow) and the
 * availability: 'not_run_on_testnet' wins (no read is ever attempted), then the availability reason.
 * @returns {{ available: boolean, reason: 'not_run_on_testnet'|'no_url'|'network'|'graphql'|null, label: string|null }}
 */
export function scenarioLiveAvailability(resolution, availability) {
  if (!resolution || resolution.status !== 'mapped') {
    return Object.freeze({ available: false, reason: NOT_RUN_ON_TESTNET, label: t('live.notRunOnTestnet') });
  }
  return Object.freeze({ available: Boolean(availability?.available), reason: availability?.reason ?? null, label: null });
}

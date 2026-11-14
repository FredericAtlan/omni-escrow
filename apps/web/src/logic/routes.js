// Routes of the cockpit: home (scenario picker), /scenario/{id} with id in S1..S5, E1..E6 and an
// optional mode (/scenario/S1/wallet: Simulate 'simulate', Real run 'real-run', Your wallet 'wallet'), and the tour.
// Kept in the URL hash so the browser Back button returns to the picker. Pure module.
import { scenarioById } from './scenarios.js';

export const HOME = Object.freeze({ screen: 'home' });
export const TOUR = Object.freeze({ screen: 'tour' });

/** Mode of the screen (logic/scenario-view.js) ↔ path segment. */
const MODE_TO_SEGMENT = Object.freeze({ simulate: 'simulate', live: 'real-run', wallet: 'wallet' });
const SEGMENT_TO_MODE = Object.freeze(Object.fromEntries(Object.entries(MODE_TO_SEGMENT).map(([m, seg]) => [seg, m])));

/** Route of a scenario, with its mode when given. */
export function scenarioRoute(id, mode) {
  return Object.freeze({ screen: 'scenario', id, ...(MODE_TO_SEGMENT[mode] ? { mode } : {}) });
}

/**
 * 'Try it with your wallet' (#/try, kept as an entry link): scenario S1 in mode 'Your wallet'. App.jsx rewrites the
 * address to #/scenario/S1/wallet.
 */
export const TRY = scenarioRoute('S1', 'wallet');

/** Route of a location hash ('#/scenario/E6', '#/scenario/S1/wallet', '#/tour', '' → home). Unknown ids → home. */
export function parseRoute(hash) {
  const path = String(hash ?? '').replace(/^#/, '');
  if (path === '/tour') return TOUR;
  if (path === '/try') return TRY;
  const m = /^\/scenario\/([A-Za-z0-9]+)(?:\/([a-z-]+))?$/.exec(path);
  if (m && scenarioById(m[1].toUpperCase()) && (m[2] === undefined || SEGMENT_TO_MODE[m[2]])) {
    return scenarioRoute(m[1].toUpperCase(), SEGMENT_TO_MODE[m[2]]);
  }
  return HOME;
}

/** Location hash of a route. */
export function routeHash(route) {
  if (route.screen === 'tour') return '#/tour';
  if (route.screen === 'scenario') return `#/scenario/${route.id}${route.mode ? `/${MODE_TO_SEGMENT[route.mode]}` : ''}`;
  return '#/';
}

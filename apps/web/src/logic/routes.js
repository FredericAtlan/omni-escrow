// Routes of the cockpit: home (scenario picker), /scenario/{id} with id in S1..S5, E1..E6 and an
// optional mode (/scenario/S1/wallet: Simulate 'simulate', Real run 'real-run', Your wallet 'wallet'), and the tour.
// Kept in the URL hash so the browser Back button returns to the picker. Pure module.
import { planFromHash } from './plan-builder.js';
import { presetById } from './plan-preset.js';
import { planById, scenarioById } from './scenarios.js';
import { streamPlanById } from './stream-plan.js';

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
 * Route of a plan (kind 'plan', e.g. P1 'Pool project'): same address scheme as a scenario (#/scenario/P1,
 * #/scenario/P1/real-run), its own screen. Plans play in Simulate and Real run only.
 */
export function planRoute(id, mode) {
  return Object.freeze({ screen: 'plan', id, ...(mode === 'simulate' || mode === 'live' ? { mode } : {}) });
}

/**
 * 'Try it with your wallet' (#/try, kept as an entry link): scenario S1 in mode 'Your wallet'. App.jsx rewrites the
 * address to #/scenario/S1/wallet.
 */
export const TRY = scenarioRoute('S1', 'wallet');

/** 'Plan your own' form (#/plan/new, mode 'Your wallet'). */
export const PLAN_NEW = Object.freeze({ screen: 'planNew' });

/**
 * 'Plan your own' form pre-filled with the plan of a catalog scenario (#/plan/new?preset=P1): 'Your wallet'
 * of P1 and 'Test with your wallet' on the home page. Unknown preset → the empty form.
 */
export function planNewRoute(preset) {
  return presetById(preset) ? Object.freeze({ screen: 'planNew', preset: String(preset) }) : PLAN_NEW;
}

/** Tracking route of a visitor plan (#/plan/yours?…, logic/plan-builder.js planToHash), or null. */
export function yourPlanRoute(hash) {
  const plan = planFromHash(hash);
  return plan ? Object.freeze({ screen: 'planYours', plan, hash: `#${String(hash).replace(/^#/, '')}` }) : null;
}

/** Route of a location hash ('#/scenario/E6', '#/scenario/S1/wallet', '#/tour', '' → home). Unknown ids → home. */
export function parseRoute(hash) {
  const path = String(hash ?? '').replace(/^#/, '');
  if (path === '/tour') return TOUR;
  if (path === '/plan/new') return PLAN_NEW;
  if (path.startsWith('/plan/new?')) return planNewRoute(new URLSearchParams(path.slice('/plan/new?'.length)).get('preset'));
  if (path.startsWith('/plan/yours?')) return yourPlanRoute(path) ?? HOME;
  if (path === '/try') return TRY;
  const m = /^\/scenario\/([A-Za-z0-9]+)(?:\/([a-z-]+))?$/.exec(path);
  if (m && scenarioById(m[1].toUpperCase()) && (m[2] === undefined || SEGMENT_TO_MODE[m[2]])) {
    return scenarioRoute(m[1].toUpperCase(), SEGMENT_TO_MODE[m[2]]);
  }
  if (m && planById(m[1].toUpperCase()) && (m[2] === undefined || m[2] === 'simulate' || m[2] === 'real-run')) {
    return planRoute(m[1].toUpperCase(), SEGMENT_TO_MODE[m[2]]);
  }
  // Stream plans (P4): Simulate only, no real-run address.
  if (m && streamPlanById(m[1].toUpperCase()) && (m[2] === undefined || m[2] === 'simulate')) {
    return streamPlanRoute(m[1].toUpperCase());
  }
  return HOME;
}

/** Route of a stream plan (P4): always Simulate. */
export function streamPlanRoute(id) {
  return Object.freeze({ screen: 'streamPlan', id, mode: 'simulate' });
}

/** Location hash of a route. */
export function routeHash(route) {
  if (route.screen === 'tour') return '#/tour';
  if (route.screen === 'planNew') return route.preset ? `#/plan/new?preset=${route.preset}` : '#/plan/new';
  if (route.screen === 'planYours') return route.hash;
  if (route.screen === 'streamPlan') return `#/scenario/${route.id}/simulate`;
  if (route.screen === 'plan') return `#/scenario/${route.id}${route.mode ? `/${MODE_TO_SEGMENT[route.mode]}` : ''}`;
  if (route.screen === 'scenario') return `#/scenario/${route.id}${route.mode ? `/${MODE_TO_SEGMENT[route.mode]}` : ''}`;
  return '#/';
}

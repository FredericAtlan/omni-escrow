// Routes of the cockpit: home (scenario picker), /scenario/{id} with id in S1..S5, E1..E6 and an
// optional mode (/scenario/S1/wallet: Simulate 'simulate', Real run 'real-run', Your wallet 'wallet'), and the tour.
// The plans P1 and P4 add a step to their Real run address (?step=3), named by the 3D page.
// Kept in the URL hash so the browser Back button returns to the picker. Pure module.
import { planFromHash } from './plan-builder.js';
import { agreementFromSignHash } from './signed-plan-link.js';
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
 * Extras of a recorded run's address, Real run only: the step named by the 3D page (?step=3, 0 to 20) and the audit
 * window opened on arrival (?audit=1: 'Real run' buttons of the home page and the 3D page).
 */
const stepOf = (mode, step) => {
  const n = Number(step);
  return mode === 'live' && step !== undefined && step !== null && step !== '' && Number.isInteger(n) && n >= 0 && n <= 20 ? { step: n } : {};
};
const auditOf = (mode, audit) => (mode === 'live' && audit ? { audit: true } : {});

/**
 * Route of a plan (kind 'plan', e.g. P1 'Pool project'): same address scheme as a scenario (#/scenario/P1,
 * #/scenario/P1/real-run), its own screen. Plans play in Simulate and Real run only. In Real run the address may
 * name the step the 3D page was on (?step=3): the replay cursor then opens on that step.
 */
export function planRoute(id, mode, step, audit = false) {
  return Object.freeze({ screen: 'plan', id, ...(mode === 'simulate' || mode === 'live' ? { mode } : {}), ...stepOf(mode, step), ...auditOf(mode, audit) });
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

/**
 * 'Quick test (one wallet)': the older one-wallet form (#/plan/quick), opened on the form even when projects exist.
 */
export const PLAN_QUICK = Object.freeze({ screen: 'planNew', quick: true });

/** Signed plan, a new draft (#/plan/sign): the homeowner writes the plan the three parties will sign. */
export const PLAN_SIGN = Object.freeze({ screen: 'planSign' });

/** Signed plan, new flow (#/plan/flow, #/plan/flow?d=…): same agreement as #/plan/sign, on the one-step-at-a-time screen. */
export const PLAN_FLOW = Object.freeze({ screen: 'planFlow' });
export function planFlowRoute(d) {
  if (d === undefined || d === null) return PLAN_FLOW;
  const agreement = agreementFromSignHash(`#/plan/sign?d=${d}`);
  return agreement ? Object.freeze({ screen: 'planFlow', d: String(d), agreement }) : null;
}

/**
 * Signed plan received by link (#/plan/sign?d=…, logic/signed-plan-link.js): the review of the agreement. A d that
 * does not decode gives null (parseRoute then opens the home page).
 */
export function planSignRoute(d) {
  if (d === undefined || d === null) return PLAN_SIGN;
  const agreement = agreementFromSignHash(`#/plan/sign?d=${d}`);
  return agreement ? Object.freeze({ screen: 'planSign', d: String(d), agreement }) : null;
}

/** The tracking hash without its agreement (the a parameter): what the history keeps, never a signature. */
export function trackingBase(hash) {
  return String(hash ?? '').replace(/&a=[^&]*/g, '');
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
  if (path === '/plan/quick') return PLAN_QUICK;
  if (path === '/plan/flow') return PLAN_FLOW;
  if (path.startsWith('/plan/flow?d=')) return planFlowRoute(path.slice('/plan/flow?d='.length)) ?? HOME;
  if (path === '/plan/sign') return PLAN_SIGN;
  if (path.startsWith('/plan/sign?d=')) return planSignRoute(path.slice('/plan/sign?d='.length)) ?? HOME;
  if (path.startsWith('/plan/new?')) return planNewRoute(new URLSearchParams(path.slice('/plan/new?'.length)).get('preset'));
  if (path.startsWith('/plan/yours?')) return yourPlanRoute(path) ?? HOME;
  if (path === '/try') return TRY;
  const m = /^\/scenario\/([A-Za-z0-9]+)(?:\/([a-z-]+))?(?:\?([a-z0-9=&]+))?$/.exec(path);
  // The query of a plan's Real run: step=<0..99> and/or audit=1, nothing else; anywhere else the address is unknown.
  const extras = m?.[3] === undefined ? {} : parseExtras(m[3]);
  const extrasOk = (seg) => m?.[3] === undefined || (extras !== null && seg === 'real-run');
  if (m && m[3] === undefined && scenarioById(m[1].toUpperCase()) && (m[2] === undefined || SEGMENT_TO_MODE[m[2]])) {
    return scenarioRoute(m[1].toUpperCase(), SEGMENT_TO_MODE[m[2]]);
  }
  if (m && planById(m[1].toUpperCase()) && (m[2] === undefined || m[2] === 'simulate' || m[2] === 'real-run') && extrasOk(m[2])) {
    return planRoute(m[1].toUpperCase(), SEGMENT_TO_MODE[m[2]], extras?.step, extras?.audit);
  }
  // Stream plans (P4): Simulate, and Real run once its run is recorded (App.jsx keeps the address true to the screen).
  if (m && streamPlanById(m[1].toUpperCase()) && (m[2] === undefined || m[2] === 'simulate' || m[2] === 'real-run') && extrasOk(m[2])) {
    return streamPlanRoute(m[1].toUpperCase(), SEGMENT_TO_MODE[m[2]], extras?.step, extras?.audit);
  }
  return HOME;
}

/** step=<n> and audit=1 of a Real run address, or null for anything else (unknown key, repeated key, bad value). */
function parseExtras(query) {
  const out = {};
  for (const part of query.split('&')) {
    const [k, v, ...rest] = part.split('=');
    if (rest.length || k in out) return null;
    if (k === 'step' && /^\d{1,2}$/.test(v ?? '')) out.step = v;
    else if (k === 'audit' && v === '1') out.audit = true;
    else return null;
  }
  return out;
}

/**
 * Route of a stream plan (P4): Simulate by default; Real run ('live', #/scenario/P4/real-run) shows its recorded run,
 * optionally on a step (?step=0 the deposit, 1 to 8 the steps).
 */
export function streamPlanRoute(id, mode = 'simulate', step, audit = false) {
  const m = mode === 'live' ? 'live' : 'simulate';
  return Object.freeze({ screen: 'streamPlan', id, mode: m, ...stepOf(m, step), ...auditOf(m, audit) });
}

/**
 * Route of a stream plan as its screen shows it (App.jsx): Real run when its run is recorded (shown 'real', logic/
 * p4-real-run.js p4Mode), Simulate otherwise, the step kept. The address must say what the screen shows. Other routes
 * come back as they are.
 */
export function truthfulStreamRoute(route, shown) {
  if (route?.screen !== 'streamPlan') return route;
  const want = shown === 'real' ? 'live' : 'simulate';
  return route.mode === want ? route : streamPlanRoute(route.id, want, route.step, route.audit);
}

/** Location hash of a route. */
export function routeHash(route) {
  if (route.screen === 'tour') return '#/tour';
  if (route.screen === 'planNew' && route.quick) return '#/plan/quick';
  if (route.screen === 'planFlow') return route.d ? `#/plan/flow?d=${route.d}` : '#/plan/flow';
  if (route.screen === 'planSign') return route.d ? `#/plan/sign?d=${route.d}` : '#/plan/sign';
  if (route.screen === 'planNew') return route.preset ? `#/plan/new?preset=${route.preset}` : '#/plan/new';
  if (route.screen === 'planYours') return route.hash;
  const q = [Number.isInteger(route.step) && `step=${route.step}`, route.audit && 'audit=1'].filter(Boolean).join('&');
  const step = q ? `?${q}` : '';
  if (route.screen === 'streamPlan') return `#/scenario/${route.id}/${MODE_TO_SEGMENT[route.mode] ?? 'simulate'}${step}`;
  if (route.screen === 'plan') return `#/scenario/${route.id}${route.mode ? `/${MODE_TO_SEGMENT[route.mode]}` : ''}${step}`;
  if (route.screen === 'scenario') return `#/scenario/${route.id}${route.mode ? `/${MODE_TO_SEGMENT[route.mode]}` : ''}`;
  return '#/';
}

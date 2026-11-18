// Cockpit addresses opened from the 3D page (same scheme as logic/routes.js routeHash, checked equal by
// tests/pool3d-plan-panel.test.mjs and tests/nav-bridges.test.mjs). routes.js is not imported here: it pulls the
// cockpit's copy into the 3D bundle. Pure strings, no DOM.

export const COCKPIT_HASH = Object.freeze({ P1: '#/scenario/P1/real-run', P4: '#/scenario/P4/real-run' });
export const COCKPIT_SIMULATE_HASH = Object.freeze({ P1: '#/scenario/P1/simulate', P4: '#/scenario/P4/simulate' });
// 'Your wallet' exists for the pool project only (the 'Plan your own' form pre-filled with its plan); P4 has none.
export const WALLET_HASH = '#/plan/new?preset=P1';

const stepOk = (step) => step !== null && step !== undefined && step !== '' && Number.isInteger(Number(step)) && Number(step) >= 0 && Number(step) <= 20;

/** Cockpit address of a scenario seen in 3D: its Real run, on the step (0 to 20) when given; its Simulate when not real. */
export function cockpitRunHash(scenarioId, { real = true, step = null, audit = false } = {}) {
  const id = COCKPIT_HASH[scenarioId] ? scenarioId : 'P1';
  if (!real) return COCKPIT_SIMULATE_HASH[id];
  const q = [stepOk(step) && `step=${Number(step)}`, audit && 'audit=1'].filter(Boolean).join('&');
  return `${COCKPIT_HASH[id]}${q ? `?${q}` : ''}`;
}

/** 'Audit the real run' of the 3D page: the cockpit's audit window of the same run, opened on the step shown. */
export function auditHref(scenarioId, step = null) {
  return `./index.html${cockpitRunHash(scenarioId, { step, audit: true })}`;
}

/** Name of the tab the 3D page opens the cockpit's audit in (main.js): the audit then offers 'Back to the 3D'. */
export const FROM_3D_TAB = 'omni-audit-from-3d';

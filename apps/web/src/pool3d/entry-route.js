// Entry routing of the 3D page, pure and DOM-free (no three, no blueprint), so the home page can read it without
// pulling the 3D code into its bundle. opening.js re-exports everything here.
// Screens: entry (the card "How do you build it?"), plan (the plan view, without 3D) and scene (the 3D replay).

export const SCREENS = Object.freeze(['entry', 'plan', 'scene']);
export const ACTIONS = Object.freeze(['choose', 'start', 'planView', 'changeScenario']);

const TRANSITIONS = Object.freeze({
  entry: Object.freeze({ choose: 'plan' }),
  plan: Object.freeze({ start: 'scene', changeScenario: 'entry' }),
  scene: Object.freeze({ planView: 'plan', changeScenario: 'entry' }),
});

/**
 * Next screen. An action that does not apply to the current screen leaves it unchanged; 'start' needs WebGL (pass
 * { webgl: false } to refuse it).
 */
export function nextScreen(state, action, { webgl = true } = {}) {
  if (!SCREENS.includes(state)) throw new Error(`unknown screen ${state}`);
  if (action === 'start' && !webgl) return state;
  return TRANSITIONS[state][action] ?? state;
}

/** Scenarios a URL may open directly. */
export const URL_SCENARIOS = Object.freeze(['P1', 'P4']);

/**
 * First screen from the URL. pool-3d.html → entry; ?scenario=P1|P4 → the plan view of that scenario, without the
 * entry card; &view=3d → the scene (the plan view when WebGL is absent). An unknown scenario gives the entry.
 * @returns {{ screen: 'entry'|'plan'|'scene', scenarioId: string|null }}
 */
export function initialRoute(search = '', { webgl = true } = {}) {
  const params = new URLSearchParams(search);
  const id = String(params.get('scenario') ?? '').toUpperCase();
  if (!URL_SCENARIOS.includes(id)) return Object.freeze({ screen: 'entry', scenarioId: null });
  const want3d = String(params.get('view') ?? '').toLowerCase() === '3d';
  return Object.freeze({ screen: want3d ? nextScreen('plan', 'start', { webgl }) : 'plan', scenarioId: id });
}

const ENTRY_SCREEN = Object.freeze({ entry: 'choice', plan: 'plan', scene: '3d' });

/**
 * Same routing, in the words of the home page: (search) → { scenario: 'P1'|'P4'|null, screen: 'choice'|'plan'|'3d' }.
 * '?scenario=P1&view=3d' → { scenario: 'P1', screen: '3d' }: the replay of P1 opens without the choice card nor an
 * intermediate plan view. Unknown or absent parameter → { scenario: null, screen: 'choice' }.
 */
export function resolveEntry(search = '', { webgl = true } = {}) {
  const route = initialRoute(search, { webgl });
  return Object.freeze({ scenario: route.scenarioId, screen: ENTRY_SCREEN[route.screen] });
}

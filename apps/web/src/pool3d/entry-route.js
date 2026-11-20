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

/**
 * Same routing, in the words of the journey (journey.js):
 * (search, { webgl, reducedMotion }) → { scenario: 'P1'|'P4'|null, screen: 'choice'|'planning'|'animation'|'flat-fallback', auto }.
 * 'The plan' of the home page (?scenario=P1|P4) → 'planning' (3D seen from above, the Plan panel open);
 * 'Replay in 3D' (?scenario=…&view=3d) → 'planning' too (20/11: the plan first, then Play). Without WebGL or under reduced motion a scenario opens the flat
 * fallback. ?auto (no scenario) plays the real run of P1. Unknown or absent parameter → { scenario: null, screen: 'choice' }.
 */
export function resolveEntry(search = '', { webgl = true, reducedMotion = false } = {}) {
  const params = new URLSearchParams(search);
  const route = initialRoute(search, { webgl });
  const auto = params.has('auto');
  let scenario = route.scenarioId;
  let screen;
  if (!scenario && auto) scenario = 'P1';
  if (!scenario) screen = 'choice';
  else if (webgl !== true || reducedMotion === true) screen = 'flat-fallback';
  // Decision of 20/11: the 3D always opens on the plan (planning); Play starts the animation. Only ?auto plays at once.
  else screen = auto && !route.scenarioId ? 'animation' : 'planning';
  return Object.freeze({ scenario, screen, auto });
}

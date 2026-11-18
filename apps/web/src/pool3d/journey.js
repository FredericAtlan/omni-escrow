// Journey of the 3D page, pure and DOM-free (node --test). Screens:
//   choice        the card "How do you build it?"
//   planning      the 3D scene seen from above (the grey plan on the lawn) with the right "Plan" panel open
//   animation     the 3D replay or simulation (paused or playing), the panel read-only and following the step
//   flat-fallback the flat SVG plan view, only without WebGL or under prefers-reduced-motion
// choose → planning --start--> animation ⇄ pause/resume --backToPlanning--> planning; changeScenario → choice.
// With WebGL and without reduced motion the flat view is never a screen of the journey.

export const JOURNEY_SCREENS = Object.freeze(['choice', 'planning', 'animation', 'flat-fallback']);
export const JOURNEY_ACTIONS = Object.freeze(['choose', 'start', 'pause', 'resume', 'backToPlanning', 'changeScenario']);
const SCENARIOS = Object.freeze(['P1', 'P4']);

const make = (screen, scenario, paused, flat) => Object.freeze({ screen, scenario, paused, flat });

/** True when the 3D cannot or should not play: the flat plan view is the fallback. */
export function isFlat({ webgl = true, reducedMotion = false } = {}) {
  return webgl !== true || reducedMotion === true;
}

/**
 * First state. entry: the result of resolveEntry (entry-route.js) or nothing (the choice card).
 * @returns {{ screen: 'choice'|'planning'|'animation'|'flat-fallback', scenario: 'P1'|'P4'|null, paused: boolean, flat: boolean }}
 */
export function initialJourney({ webgl = true, reducedMotion = false, entry = null } = {}) {
  const flat = isFlat({ webgl, reducedMotion });
  const scenario = SCENARIOS.includes(entry?.scenario) ? entry.scenario : null;
  if (!scenario) return make('choice', null, false, flat);
  if (flat) return make('flat-fallback', scenario, false, flat);
  return make(entry.screen === 'animation' ? 'animation' : 'planning', scenario, false, flat);
}

/** Next state; an action that does not apply leaves the state unchanged. */
export function step(state, action) {
  const type = action?.type;
  const { screen, scenario, paused, flat } = state;
  switch (type) {
    case 'choose':
      if (!SCENARIOS.includes(action.scenario)) return state;
      if (screen !== 'choice' && screen !== 'planning' && screen !== 'flat-fallback') return state;
      return make(flat ? 'flat-fallback' : 'planning', action.scenario, false, flat);
    case 'start':
      return screen === 'planning' ? make('animation', scenario, false, flat) : state;
    case 'pause':
      return screen === 'animation' && !paused ? make('animation', scenario, true, flat) : state;
    case 'resume':
      return screen === 'animation' && paused ? make('animation', scenario, false, flat) : state;
    case 'backToPlanning':
      return screen === 'animation' ? make('planning', scenario, false, flat) : state;
    case 'changeScenario':
      return screen === 'choice' ? state : make('choice', null, false, flat);
    default:
      return state;
  }
}

/** Screen of the older three-screen machine (entry-route.js) that main.js drives for a journey screen. */
export function legacyScreen(journeyScreen) {
  return { choice: 'entry', planning: 'plan', animation: 'scene', 'flat-fallback': 'plan' }[journeyScreen];
}

/** body[data-screen] of the page: the 3D is visible in planning and in the animation, the flat view otherwise. */
export function bodyScreen(journeyScreen) {
  return { choice: 'entry', planning: 'scene', animation: 'scene', 'flat-fallback': 'plan' }[journeyScreen];
}

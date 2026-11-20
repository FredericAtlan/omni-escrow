// Screens of the 3D page: entry (the card "How do you build it?" with the two scenarios ranked by degree of freedom),
// plan (the plan view, full screen, without 3D) and scene (the 3D replay with the plan in a medallion). The machine is
// pure: entry --choose--> plan --start--> scene --planView--> plan, and changeScenario brings back the entry from plan
// and from scene. Without WebGL the start button is disabled and the plan view stays the whole page; under
// prefers-reduced-motion the plan view stays reachable and the camera jumps instead of flying.
// createSceneChrome drives the medallion (the same SVG plan, small, titled 'Plan · <step>', folded on phones) and the
// camera descent from straight above the plan to the garden. No three import here.
import { CHANGE_SCENARIO, choices, OPENING_TITLE, SIMULATED } from './scenarios-3d.js';
import { renderPlanSvg } from './blueprint.js';
import { damp } from './quality.js';
import { nextScreen } from './entry-route.js';

// The routing (screens, transitions, URL entry) lives in entry-route.js, pure, so the home page can read it too.
export { ACTIONS, initialRoute, nextScreen, resolveEntry, SCREENS, URL_SCENARIOS } from './entry-route.js';

/** Camera pose of the descent start: straight above the plan. */
export const TOP_VIEW = Object.freeze({ pos: Object.freeze([0, 52, 0.01]), target: Object.freeze([0, 0, 0]) });

/** The 3D start button is enabled only with WebGL. */
export function startEnabled({ webgl } = {}) {
  return webgl === true;
}

/** The plan view is always reachable: without WebGL, under reduced motion, from the entry and from the scene. */
export function planViewReachable({ webgl = true } = {}) {
  // Reduced motion changes only how the camera moves in the scene, never which screens exist.
  return nextScreen('entry', 'choose', { webgl }) === 'plan' && nextScreen('scene', 'planView', { webgl }) === 'plan';
}

/** Title of the medallion: 'Plan · <step>'. */
export function medallionTitle(step) {
  return `Plan · ${step}`;
}

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** HTML of the entry card: the two choices, least freedom first. */
export function entryCardHtml() {
  return `<h2>${escapeHtml(OPENING_TITLE)}</h2><p class="lead">Pick how the pool gets built. The choices go from a fixed plan, paid step by step, to the most freedom.</p>`
    + choices().map((c) => `<button type="button" class="choice" data-id="${escapeHtml(c.id)}"><span class="choice-pay">${escapeHtml(c.payLabel)}</span>`
      + `<b>${escapeHtml(c.choiceLabel)}</b><span class="choice-line">${escapeHtml(c.payLine)}</span>`
      + `<small>${c.simulated ? `<span class="sim">${escapeHtml(SIMULATED)}</span> · ` : ''}${c.freedomRank === 1 ? 'Least freedom · one escrow per step' : 'Most freedom · seven trades, some paid continuously'}</small></button>`).join('');
}

export { CHANGE_SCENARIO };

/**
 * Medallion and camera descent of the scene.
 * @param {{ medallion: HTMLElement, medalToggle: HTMLElement, camera: object, controls: object,
 *   home: { pos: object, target: object }, phone: boolean, reduced: boolean }} o
 */
export function createSceneChrome({ medallion, medalToggle, camera, controls, home, phone, reduced }) {
  const view = medallion.querySelector('.medal-view');
  const title = medallion.querySelector('.medal-title');
  let lastKey = '';
  const setMedal = (open) => {
    medallion.classList.toggle('folded', !open);
    medalToggle.setAttribute('aria-expanded', String(open));
    medalToggle.textContent = open ? 'Plan ▴' : 'Plan ▾';
  };
  medalToggle.onclick = () => setMedal(medallion.classList.contains('folded'));
  setMedal(!phone);

  /** Redraws the medallion: groups of the step in progress in colour, the others grey. */
  function setPlan(groups, step) {
    const key = `${groups.join(',')}|${step}`;
    if (key === lastKey) return;
    lastKey = key;
    title.textContent = medallionTitle(step);
    view.innerHTML = renderPlanSvg({ variant: 'medallion', lit: groups, title: medallionTitle(step) });
  }

  const flight = { active: false, pos: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } };
  /** Puts the camera straight above the plan and brings it down to the garden, damped, without a cut. */
  function descend({ ownFlight = true } = {}) {
    medallion.hidden = false;
    camera.position.set(...TOP_VIEW.pos);
    controls.target.set(...TOP_VIEW.target);
    // The replay of the real run flies the camera down itself (its first shot goes to the home view).
    if (!ownFlight) { flight.active = false; return; }
    flight.pos = { x: home.pos.x, y: home.pos.y, z: home.pos.z };
    flight.target = { x: home.target.x, y: home.target.y, z: home.target.z };
    if (reduced) {
      camera.position.set(flight.pos.x, flight.pos.y, flight.pos.z);
      controls.target.set(flight.target.x, flight.target.y, flight.target.z);
      flight.active = false;
      controls.enabled = true;
      return;
    }
    flight.active = true;
    controls.enabled = false;
  }
  function hide() { medallion.hidden = true; flight.active = false; }
  /** Planning in 3D: the camera straight above the plan on the lawn (looking down), still, the controls free. */
  function overhead() {
    flight.active = false;
    camera.position.set(...TOP_VIEW.pos);
    controls.target.set(...TOP_VIEW.target);
    camera.lookAt(...TOP_VIEW.target);
    controls.enabled = true;
  }
  /** Back from the plan view to a scene left mid-way: the medallion again, the camera where it was. */
  function show() { medallion.hidden = false; }

  /** Per-frame camera flight (damped on every axis; lambda tuned for about two seconds). */
  function update(dt) {
    if (!flight.active) return false;
    for (const k of ['x', 'y', 'z']) {
      camera.position[k] = damp(camera.position[k], flight.pos[k], 1.8, dt);
      controls.target[k] = damp(controls.target[k], flight.target[k], 1.8, dt);
    }
    camera.lookAt(controls.target.x, controls.target.y, controls.target.z);
    const left = Math.hypot(camera.position.x - flight.pos.x, camera.position.y - flight.pos.y, camera.position.z - flight.pos.z);
    if (left < 0.05) { flight.active = false; controls.enabled = true; }
    return true;
  }

  return {
    setPlan, descend, hide, show, update, overhead,
    flying: () => flight.active,
    medalOpen: () => !medallion.hidden && !medallion.classList.contains('folded'),
  };
}

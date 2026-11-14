// Home page helpers ('Launchpad'): pure logic, no JSX nor DOM, importable by node --test. Derived from the
// scenario catalog (logic/scenarios.js) and the public scenario → testnet escrow table (config/live-scenarios.json):
// nothing is counted or labelled by hand. The home page has no filter row: three sections told by outcome (it does what
// it promises / someone cheats / the network fails) and, on each card, what can be done with that scenario.
import { resolveLiveEscrow } from './live-scenarios.js';
import { STEP_TYPES } from './scenarios.js';

/** True when the scenario has testnet escrows in the live table (card button 'See the real run'). */
export function isPlayed(scenario, liveScenarios) {
  return Boolean(liveScenarios) && resolveLiveEscrow(scenario.id, liveScenarios).status === 'mapped';
}

/**
 * Home sections, told by what the visitor sees happen (outcome before mechanism). Every scenario of the catalog sits in
 * exactly one section (tests/cockpit-picker.test.mjs); the ids S1…E6 stay those of the catalog and of the docs.
 */
export const SCENARIO_GROUPS = Object.freeze([
  Object.freeze({ id: 'promise', ids: Object.freeze(['S1', 'S2', 'S4', 'S5', 'E3']) }),
  Object.freeze({ id: 'cheat', ids: Object.freeze(['S3', 'E6', 'E2']) }),
  Object.freeze({ id: 'failure', ids: Object.freeze(['E1', 'E4', 'E5']) }),
]);

/** The scenarios of each section, in the section's order: [{ id, list }]. Unknown ids are skipped. */
export function groupScenarios(scenarios) {
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  return SCENARIO_GROUPS.map((g) => ({ id: g.id, list: g.ids.map((id) => byId.get(id)).filter(Boolean) }));
}

/** 'S1 · S2 · S4' : the ids of a section, in its order (null for none). */
export function idList(list) {
  return list.length ? list.map((s) => s.id).join(' · ') : null;
}

/** 'S1–S5' from the first and last id of a list (catalog order), the single id for one, null for none. */
export function idRange(list) {
  if (!list.length) return null;
  const first = list[0].id;
  const last = list[list.length - 1].id;
  return first === last ? first : `${first}–${last}`;
}

/**
 * Mini trail of the expected steps of a card: one mark per step, typed from the catalog. tone = the state colour
 * after the step (LOCKED, VERIFIED, RELEASED, REFUNDED), 'rejected' for a reverted call, 'wait' for a wait or a note.
 */
export function stepTrail(scenario) {
  return scenario.steps.map((s) => {
    if (s.type === STEP_TYPES.REJECTED) return Object.freeze({ id: s.id, kind: 'rejected', tone: 'rejected' });
    if (s.type === STEP_TYPES.WAIT) return Object.freeze({ id: s.id, kind: 'wait', tone: 'wait' });
    if (s.type === STEP_TYPES.SKIPPED) return Object.freeze({ id: s.id, kind: 'skipped', tone: 'wait' });
    const fallback = s.event === 'FallbackClaimed';
    return Object.freeze({ id: s.id, kind: 'transition', tone: fallback ? 'FALLBACK' : (s.state ?? 'wait') });
  });
}

/**
 * The promise split for the hero title: the lead (up to the first comma, kept) and the highlighted end. No comma →
 * the whole sentence is highlighted.
 */
export function splitPromise(sentence) {
  const cut = sentence.indexOf(', ');
  if (cut < 0) return { lead: '', highlight: sentence };
  return { lead: sentence.slice(0, cut + 1), highlight: sentence.slice(cut + 2) };
}

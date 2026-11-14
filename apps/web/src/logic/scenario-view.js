// State of the scenario screen: reading level (1 story, 2 steps, 3 proof of one step),
// mode and selected step. Three modes (copy mode.*): 'simulate' (Simulate: local typed fixture), 'live' (Real run:
// our own run on testnet, read in the subgraph) and 'wallet' (Your wallet: the visitor plays the scenario with their
// own wallet, logic/wallet-scripts.js; the Actual column follows their escrow). The mode is a property of the run, the
// level a property of the reading: they are independent, and switching one keeps the other, except that 'Your
// wallet' opens the steps panel (level 2) so the visitor's transactions are seen against the expected steps.
// A scenario opens with the steps panel shown (level 2) on a computer and hidden (level 1) on a phone, where the
// panel goes under the graph (openingLevel); the tour starts it at level 1 and keeps the level
// from one chapter to the next. Switching scenario returns to the opening level.
// No timer here: the timer only exists in the tour state (logic/tour.js).
// A Live failure never switches the mode on its own: only the user's 'useSimulate' does.

import { t } from '../copy/en.js';
import { proofLink } from './explorers.js';
import { isVertical } from './layout.js';

export const LEVELS = Object.freeze({ STORY: 1, STEPS: 2, PROOF: 3 });

/**
 * View model of the step rows (rows of logic/comparison.js buildRows):
 * { stepId, expected, actual, proof, notRun?, notRunLabel? }.
 * - expected: expected state of the step (scenario) and its fixture observation, identical in Simulate and Real run;
 * - actual: the Live observation of the step (subgraph, filtered on the scenario escrow) or null — never a copy of
 *   Expected, never simulated data. buildRows only fills actualObs from a Live run, so Simulate before any Live read
 *   gives null; after 'Continue in Simulate' the Live cells already received are kept;
 * - proof: explorer link of the step transaction in Real run (logic/explorers.js proofLink), null in Simulate
 *   (simulated hashes never get a link) and when the step was not observed;
 * - notRun: the scenario has no testnet escrow; notRunLabel = 'Not run on testnet yet'.
 * The rows are recomputed only when the comparison rows change (memoised by the screen), never per frame.
 */
export function stepViewRows(rows, { mode }) {
  const live = mode === 'live';
  return rows.map((row) => {
    const notRun = Boolean(row.notRunOnTestnet);
    const actual = notRun ? null : row.actualObs ?? null;
    return Object.freeze({
      stepId: row.stepId,
      expected: Object.freeze({ ...row.expected, observation: row.expectedObs ?? null }),
      actual,
      proof: live && actual ? proofLink(actual) : null,
      ...(notRun ? { notRun: true, notRunLabel: t('live.notRunOnTestnet') } : {}),
    });
  });
}
export const VIEW_MODES = Object.freeze(['simulate', 'live', 'wallet']);

/**
 * Opening level of a scenario screen for a viewport width: steps panel shown on a computer, hidden on a phone (same
 * threshold as the vertical chain of the graph, logic/layout.js isVertical). Unknown width → computer.
 */
export function openingLevel(viewportWidth) {
  return isVertical(viewportWidth) ? LEVELS.STORY : LEVELS.STEPS;
}

/** Mode of the pure helpers (comparison, captions, proof links): Your wallet reads the chain like Real run. */
export function dataModeOf(mode) {
  return mode === 'simulate' ? 'simulate' : 'live';
}

export function initialView(scenarioId = null, mode = 'simulate', { level = LEVELS.STEPS } = {}) {
  const chosen = VIEW_MODES.includes(mode) ? mode : 'simulate';
  return Object.freeze({
    scenarioId,
    level: level === LEVELS.STEPS ? LEVELS.STEPS : LEVELS.STORY,
    mode: chosen,
    selectedStep: null,
    liveIssue: null,
  });
}

const next = (state, patch) => Object.freeze({ ...state, ...patch });

export function viewReducer(state, action) {
  if (!action || typeof action.type !== 'string') return state;
  switch (action.type) {
    case 'open':
      // Scenario change: back to level 1, the mode is kept.
      if (action.scenarioId === state.scenarioId) return state;
      return next(state, { scenarioId: action.scenarioId, level: LEVELS.STEPS, selectedStep: null, liveIssue: null });
    case 'setMode':
      if (!VIEW_MODES.includes(action.mode) || action.mode === state.mode) return state;
      return next(state, {
        mode: action.mode,
        // A Real run failure stays shown when coming back from Simulate; Your wallet reads another escrow.
        liveIssue: action.mode === 'live' && state.mode === 'simulate' ? state.liveIssue : null,
        ...(action.mode === 'wallet' && state.level === LEVELS.STORY ? { level: LEVELS.STEPS } : {}),
      });
    case 'setLevel': {
      if (![LEVELS.STORY, LEVELS.STEPS].includes(action.level) || action.level === state.level) return state;
      return next(state, { level: action.level, selectedStep: null });
    }
    case 'toggleSteps':
      return next(state, { level: state.level === LEVELS.STORY ? LEVELS.STEPS : LEVELS.STORY, selectedStep: null });
    case 'selectStep':
      // One proof panel at a time: opening a proof closes the previous one.
      if (typeof action.stepId !== 'string') return state;
      return next(state, { level: LEVELS.PROOF, selectedStep: action.stepId });
    case 'closeProof':
      if (state.level !== LEVELS.PROOF) return state;
      return next(state, { level: LEVELS.STEPS, selectedStep: null });
    case 'diverged':
      // The only automatic opening: a diverged row opens level 2 (never level 3).
      return state.level === LEVELS.STORY ? next(state, { level: LEVELS.STEPS }) : state;
    case 'liveUnavailable':
      // Outside the tour the mode stays Live and the screen shows the Live unavailable state.
      return next(state, { liveIssue: action.reason ?? 'network' });
    case 'liveRecovered':
      return state.liveIssue === null ? state : next(state, { liveIssue: null });
    case 'useSimulate':
      // User action 'Continue in Simulate': switches the mode, keeps the level and the Actual cells already received.
      return next(state, { mode: 'simulate', liveIssue: null });
    default:
      return state;
  }
}

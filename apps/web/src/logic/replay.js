// Replay controls shared by every scenario (S1–S5, E1–E6) and by the pool plan (P1), in Simulate and in Real run:
// Play / Pause, previous / next step, a cursor to move forward or back. Pure module (node --test): the screens keep
// the cursor in a useReducer and derive the graph, the Steps and Proof levels and the narration from stateAtCursor.
// The replay never creates data: its steps are the steps already produced by the sources (sim-source / live-source).

/** Escrow state reached after an event (codes of the frozen ABI: 1 LOCKED, 4 VERIFIED, 2 RELEASED, 3 REFUNDED). */
export const EVENT_STATE = Object.freeze({
  FundsLocked: 'LOCKED',
  DeadlineExtended: 'LOCKED',
  MilestoneVerified: 'VERIFIED',
  EscrowVerified: 'VERIFIED',
  FundsReleased: 'RELEASED',
  FallbackClaimed: 'RELEASED',
  FundsRefunded: 'REFUNDED',
});

function clampIndex(index, count) {
  if (count <= 0) return 0;
  const n = Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.min(count - 1, Math.max(0, n));
}

/** Initial cursor of a replay of `stepCount` steps: first step, paused. */
export function createReplay(stepCount) {
  const count = Number.isInteger(stepCount) && stepCount > 0 ? stepCount : 0;
  return Object.freeze({ index: 0, playing: false, count });
}

/**
 * Cursor reducer. Actions: play, pause, toggle, next, prev, seek { index }, tick, and resize { count } (the number of
 * steps known so far, Real run). The index stays in [0, count-1]; 'tick' advances only while playing; playing stops
 * at the last step. Play from the last step starts again from the first one.
 */
export function replayReducer(state, action) {
  if (!state || !action) return state;
  const { count } = state;
  const last = Math.max(0, count - 1);
  switch (action.type) {
    case 'play': {
      if (count === 0) return state;
      const index = state.index >= last ? 0 : state.index;
      return Object.freeze({ ...state, index, playing: last > 0 });
    }
    case 'pause':
      return state.playing ? Object.freeze({ ...state, playing: false }) : state;
    case 'toggle':
      return replayReducer(state, { type: state.playing ? 'pause' : 'play' });
    case 'next':
      return Object.freeze({ ...state, index: clampIndex(state.index + 1, count), playing: false });
    case 'prev':
      return Object.freeze({ ...state, index: clampIndex(state.index - 1, count), playing: false });
    case 'seek':
      return Object.freeze({ ...state, index: clampIndex(action.index, count), playing: false });
    case 'tick': {
      if (!state.playing) return state;
      const index = clampIndex(state.index + 1, count);
      return Object.freeze({ ...state, index, playing: index < last });
    }
    case 'resize': {
      const n = Number.isInteger(action.count) && action.count > 0 ? action.count : 0;
      if (n === count) return state;
      return Object.freeze({ ...state, count: n, index: clampIndex(state.index, n), playing: state.playing && n > 1 });
    }
    default:
      return state;
  }
}

/**
 * State visible at the cursor: the steps up to the cursor, the current one, and the state of each escrow reached by
 * the observed events of those steps. steps: [{ id, observation? }] (observation: { event, escrowId?, … } or null).
 * This is the only input of the graph, the Steps and Proof levels and the narration.
 */
export function stateAtCursor(steps, index) {
  const list = Array.isArray(steps) ? steps : [];
  if (list.length === 0) return Object.freeze({ visibleSteps: Object.freeze([]), currentStep: null, escrowStates: Object.freeze({}) });
  const at = clampIndex(index, list.length);
  const visibleSteps = Object.freeze(list.slice(0, at + 1));
  const escrowStates = {};
  for (const s of visibleSteps) {
    const o = s?.observation;
    const state = o ? EVENT_STATE[o.event ?? o.name] : undefined;
    if (!state) continue;
    const key = String(o.escrowId ?? s.escrowId ?? 'escrow');
    escrowStates[key] = state;
  }
  return Object.freeze({ visibleSteps, currentStep: list[at], escrowStates: Object.freeze(escrowStates) });
}

/** Observations of the steps visible at the cursor only (the others are not reached yet). */
export function observationsAtCursor(steps, observations, index) {
  const out = {};
  const { visibleSteps } = stateAtCursor(steps.map((s) => ({ id: s.id, observation: observations?.[s.id] ?? null })), index);
  for (const s of visibleSteps) if (observations && Object.prototype.hasOwnProperty.call(observations, s.id)) out[s.id] = observations[s.id];
  return out;
}

/**
 * Replay steps of a plan (P1): one step per event of its timeline (logic/plan.js compressedTimeline, Simulate or Real
 * run), in time order. Each step carries its time (`at`, seconds), so the cursor of a plan is a time on its axis.
 */
export function timedSteps(events) {
  return Object.freeze((Array.isArray(events) ? events : []).map((e, i) => Object.freeze({
    id: `${e.escrowId}-${e.type}-${i}`,
    at: e.at,
    observation: Object.freeze({ event: e.type, escrowId: e.escrowId }),
  })));
}

/** Share (0..1) of an axis { start, end } reached at `sec`; 0 without an axis. */
export function axisProgress(axis, sec) {
  if (!axis || !Number.isFinite(axis.start) || !Number.isFinite(axis.end) || !Number.isFinite(sec)) return 0;
  const span = axis.end - axis.start;
  if (span <= 0) return 1;
  return Math.min(1, Math.max(0, (sec - axis.start) / span));
}

const FORM_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isFormTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (FORM_TAGS.has(tag)) return true;
  if (target.isContentEditable === true) return true;
  const editable = typeof target.getAttribute === 'function' ? target.getAttribute('contenteditable') : target.contentEditable;
  return editable === '' || editable === 'true' || editable === true;
}

// Space activates a focused button or link natively: the replay leaves it alone there, so the keyboard does what the
// mouse does (Space on "Next" moves one step, it does not also toggle the playback).
const ACTIVATING_TAGS = new Set(['BUTTON', 'A']);

function isActivatingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (ACTIVATING_TAGS.has(tag)) return true;
  const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : target.role;
  return String(role ?? '').trim().toLowerCase() === 'button';
}

/**
 * Keyboard → replay action: space = Play / Pause, → = next step, ← = previous step; none inside a form field, and no
 * space on a button, a link or a role=button element (Space activates it natively).
 */
export function keyToReplayAction({ key, target } = {}) {
  if (isFormTarget(target)) return null;
  if (key === ' ' || key === 'Spacebar') return isActivatingTarget(target) ? null : { type: 'toggle' };
  if (key === 'ArrowRight') return { type: 'next' };
  if (key === 'ArrowLeft') return { type: 'prev' };
  return null;
}

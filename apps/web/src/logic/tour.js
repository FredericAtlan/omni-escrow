// Tour 'Play the demo': a playlist of two catalog scenarios, S1 then S2, played back to
// back on the scenario screen (components/ScenarioScreen.jsx) as two chapters, one click, no keyboard. The tour is
// not a new scenario: each chapter is the catalog scenario itself (same levels, same graph, same Expected / Actual
// column), played with the timings of logic/demo-script.js.
// The timer exists only here (tour only, top right, muted). The automatic switch to Simulate when
// Live is late or unavailable is allowed only here, and it is always announced by a banner and the
// 'Simulated data' pill. Pure module (node --test): clock and scheduler are injected.
import { PHASE_SCENARIO, REFUND_STEPS, stepStartOffsets, SUCCESS_STEPS, totalDurationMs } from './demo-script.js';

/** Maximal wait of a Live step in the tour before the automatic switch to Simulate (ms). */
export const TOUR_STEP_TIMEOUT_MS = 15000;

/** The two chapters of the tour: catalog scenario, chapter title key and timed script of demo-script.js. */
export const TOUR_CHAPTERS = Object.freeze([
  Object.freeze({ phase: 'success', scenarioId: PHASE_SCENARIO.success, titleKey: 'chapter.tour.success', script: SUCCESS_STEPS }),
  // The refund chapter says the honest delay of the cron (copy 'cron.delay'), shown next to the chapter title.
  Object.freeze({ phase: 'refund', scenarioId: PHASE_SCENARIO.refund, titleKey: 'chapter.tour.refund', noteKey: 'cron.delay', script: REFUND_STEPS }),
]);

export const TOUR_SEQUENCE = Object.freeze(TOUR_CHAPTERS.map((c) => c.scenarioId));

/**
 * Simulate schedule of one chapter: time (ms after the start of the chapter) at which each catalog step is revealed,
 * and end of the chapter. Each script step (demo-script.js) anchors the first catalog step with the same event, in
 * order, at its time in the script; a catalog step with no script counterpart (S2 wait step) is placed evenly
 * between its anchored neighbours. The chapter ends after the display duration of its last script step.
 * @returns {{ at: number[], endMs: number }}
 */
export function chapterTimeline(scenario, script) {
  if (!scenario || !Array.isArray(scenario.steps) || scenario.steps.length === 0) throw new TypeError('scenario required');
  if (!Array.isArray(script) || script.length === 0) throw new TypeError('script required');
  const steps = scenario.steps;
  const starts = stepStartOffsets(script, 0);
  const endMs = totalDurationMs(script);
  const at = steps.map(() => null);
  let from = 0;
  script.forEach((s, k) => {
    const i = steps.findIndex((step, j) => j >= from && step.event === s.event);
    if (i < 0) throw new TypeError(`${scenario.id}: no step for ${s.event}`);
    at[i] = starts[k];
    from = i + 1;
  });
  for (let i = 0; i < at.length; i += 1) {
    if (at[i] !== null) continue;
    let j = i;
    while (j < at.length && at[j] === null) j += 1;
    const a = i === 0 ? 0 : at[i - 1];
    const b = j < at.length ? at[j] : endMs;
    const gap = j - i;
    for (let k = 0; k < gap; k += 1) at[i + k] = Math.round(a + ((b - a) * (k + 1)) / (gap + 1));
    i = j - 1;
  }
  return Object.freeze({ at: Object.freeze(at), endMs });
}

/**
 * Simulate schedule after a switch from Live in the middle of a chapter: the steps before `from` (already played)
 * are shown at once, the pending one after what is left of its display time (the wait already spent on it counts:
 * the tour does not get longer), the next ones keep their gaps. Returns the delays (ms after the switch).
 */
export function resumeSchedule(at, from, waitedMs = 0) {
  if (!Array.isArray(at) || at.length === 0) return [];
  const start = Math.max(0, Math.min(Math.floor(Number(from) || 0), at.length - 1));
  const gap = start === 0 ? at[0] : at[start] - at[start - 1];
  const first = Math.max(0, gap - Math.max(0, Number(waitedMs) || 0));
  return at.map((ms, i) => (i < start ? 0 : first + ms - at[start]));
}

/** Hold after a Live chapter is complete (ms): the last step stays on screen for its script duration. */
export function liveHoldMs(script) {
  return Array.isArray(script) && script.length > 0 ? script[script.length - 1].durationMs : 0;
}

/**
 * Live step watchdog of the tour: progress(settled, stepId) (re)arms it whenever a new step settles; with no new
 * step for timeoutMs, onTimeout({ stepId, reason: 'timeout' }) fires once. waitedMs(): time spent on the pending
 * step. schedule(fn, ms) returns a cancel function.
 */
export function createLiveWatchdog({ schedule, clock, timeoutMs = TOUR_STEP_TIMEOUT_MS, onTimeout }) {
  if (typeof schedule !== 'function' || typeof clock !== 'function') throw new TypeError('schedule and clock required');
  if (!(timeoutMs > 0)) throw new TypeError('timeoutMs > 0 required');
  let cancel = null;
  let settled = -1;
  let armedAt = null;
  function stop() {
    if (cancel) cancel();
    cancel = null;
    settled = -1;
  }
  return {
    progress(count, stepId = null) {
      if (cancel && count === settled) return false;
      stop();
      settled = count;
      armedAt = clock();
      cancel = schedule(() => {
        cancel = null;
        if (onTimeout) onTimeout({ stepId, reason: 'timeout' });
      }, timeoutMs);
      return true;
    },
    stop,
    armed: () => cancel !== null,
    waitedMs: () => (armedAt === null ? 0 : Math.max(0, clock() - armedAt)),
  };
}

export function initialTourState() {
  return Object.freeze({ active: false });
}

const next = (state, patch) => Object.freeze({ ...state, ...patch });

/** Banner key of an automatic switch: late subgraph (timeout) or Live unavailable / switched. */
export function switchBannerKey(reason) {
  return reason === 'timeout' ? 'live.late.autoSwitched' : 'live.switched';
}

/**
 * Actions: start { now, mode: 'live'|'simulate', liveAvailable } | chapterDone { now }
 *        | liveUnavailable { reason, stepId? } | end { now }.
 * Once switched to Simulate, the rest of the tour stays in Simulate (the second chapter starts in Simulate).
 */
export function tourReducer(state, action) {
  if (!action || typeof action.type !== 'string') return state;
  switch (action.type) {
    case 'start': {
      const now = Number.isFinite(action.now) ? action.now : 0;
      const wantsLive = action.mode === 'live';
      const live = wantsLive && action.liveAvailable === true;
      return Object.freeze({
        active: true,
        done: false,
        sequence: TOUR_SEQUENCE,
        index: 0,
        scenarioId: TOUR_SEQUENCE[0],
        mode: live ? 'live' : 'simulate',
        // Live asked but unavailable from the start (no VITE_SUBGRAPH_URL): switched, and said so.
        switched: wantsLive && !live ? Object.freeze({ reason: 'no_url', stepId: null, bannerKey: switchBannerKey('no_url') }) : null,
        timer: Object.freeze({ startedAt: now, endedAt: null }),
      });
    }
    case 'liveUnavailable': {
      if (!state.active || state.done || state.mode !== 'live') return state;
      const reason = action.reason ?? 'network';
      return next(state, {
        mode: 'simulate',
        switched: Object.freeze({ reason, stepId: action.stepId ?? null, bannerKey: switchBannerKey(reason) }),
      });
    }
    case 'chapterDone':
      // End of the chapter being played: next chapter, or end of the tour after the last one.
      if (!state.active || state.done) return state;
      return state.index + 1 < state.sequence.length
        ? next(state, { index: state.index + 1, scenarioId: state.sequence[state.index + 1] })
        : tourReducer(state, { type: 'end', now: action.now });
    case 'end': {
      if (!state.active || state.done) return state;
      const endedAt = Number.isFinite(action.now) ? Math.max(state.timer.startedAt, action.now) : state.timer.startedAt;
      return next(state, { done: true, timer: Object.freeze({ ...state.timer, endedAt }) });
    }
    default:
      return state;
  }
}

/** Chapter of the tour being played (TOUR_CHAPTERS entry), null when no tour is active. */
export function currentChapter(state) {
  return state && state.active ? TOUR_CHAPTERS[state.index] ?? null : null;
}

/** True when the tour shows its timer (only while a tour is active). */
export function hasTimer(state) {
  return Boolean(state && state.active && state.timer);
}

/** Elapsed time of the tour timer (ms) at `now`; frozen at the end of the tour. */
export function timerElapsedMs(timer, now) {
  if (!timer) return 0;
  const until = timer.endedAt ?? now;
  return Number.isFinite(until) ? Math.max(0, until - timer.startedAt) : 0;
}

/** Timer text 'mm:ss' (no words, legacy.chrono.label shape without the budget). */
export function formatTimer(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

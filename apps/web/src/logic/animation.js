// Pure time-based animations: the requestAnimationFrame loop of the cockpit sends 'tick' actions
// and only causes a re-render when the set of active edges changes.
// Durations derived from the timed script (logic/demo-script.js): no duration constant scattered elsewhere.
import { shortestStepMs } from './demo-script.js';

/** Share of the shortest script step spent animating one edge. */
export const EDGE_SHARE_OF_STEP = 0.15;

/** Default duration of an edge animation (ms): 15 % of the shortest step (12 s → 1,800 ms). */
export const DEFAULT_DURATION = Math.round(shortestStepMs() * EDGE_SHARE_OF_STEP);

/** Step of the fixture replay (ms): one edge animation plus its reading pause. */
export const REPLAY_STEP_MS = Math.round(DEFAULT_DURATION * (7 / 6));

/** Bounded progress [0,1]: 0 at the start (and before), 1 at the end (and after), monotonic in now. */
export function progress(now, startedAt, duration) {
  if (!Number.isFinite(now) || !Number.isFinite(startedAt)) return 0;
  if (!(duration > 0)) return now >= startedAt ? 1 : 0;
  const p = (now - startedAt) / duration;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return p;
}

/** True when the animation runs at time now (started, not finished). */
export function isRunning(animation, now) {
  return now >= animation.startedAt && now < animation.startedAt + animation.duration;
}

/** Removes finished animations; returns the same reference when none expires. */
export function prune(animations, now) {
  let kept = null;
  for (let i = 0; i < animations.length; i += 1) {
    const a = animations[i];
    const done = now >= a.startedAt + a.duration;
    if (done && kept === null) kept = animations.slice(0, i);
    else if (!done && kept !== null) kept.push(a);
  }
  return kept === null ? animations : kept;
}

/** Ids of the edges animated at time now (one edge per entry), sorted. */
export function runningEdgeIds(animations, now) {
  const ids = new Set();
  for (const a of animations) if (isRunning(a, now)) ids.add(a.edgeId);
  return [...ids].sort();
}

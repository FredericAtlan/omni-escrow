// Quality and camera helpers of the 3D page: pure logic (no three, no DOM), importable by node --test.
// The governor watches a sliding window of frame times; when the average frame rate stays under the threshold
// (40 frames per second), it steps the quality down one level (high → medium → low). It never steps back up while the
// page stays open, so the picture does not flicker between two levels. damp() is a critically damped approach of a
// target (exponential, frame-rate independent): it converges without overshoot.

export const LEVELS = Object.freeze(['high', 'medium', 'low']);

/** Settings of each level, read by the scene (pixel ratio cap, shadow map size, particle share, shadows on). */
export const LEVEL_SETTINGS = Object.freeze({
  high: Object.freeze({ pixelRatio: 2, shadowMap: 2048, particles: 1, shadows: true }),
  // A slow machine loses shadows and particles first; the picture itself stays sharp (texts on phones and bubbles).
  medium: Object.freeze({ pixelRatio: 2, shadowMap: 1024, particles: 0.6, shadows: true }),
  low: Object.freeze({ pixelRatio: 1.5, shadowMap: 512, particles: 0.3, shadows: false }),
});

/**
 * @param {{ threshold?: number, window?: number, initial?: 'high'|'medium'|'low', onChange?: (level: string) => void }} [o]
 * @returns {{ sample(dtMs: number): string, level(): string, fps(): number|null }}
 */
export function createQualityGovernor({ threshold = 40, window = 60, initial = 'high', onChange = null } = {}) {
  let index = Math.max(0, LEVELS.indexOf(initial));
  const size = Math.max(1, Math.floor(window));
  const buffer = [];
  let sum = 0;
  let lastFps = null;
  return Object.freeze({
    sample(dtMs) {
      if (!(typeof dtMs === 'number' && Number.isFinite(dtMs) && dtMs > 0)) return LEVELS[index];
      // A tab in the background gives one huge frame: clamp it so it does not count as many slow frames.
      const dt = Math.min(dtMs, 250);
      buffer.push(dt);
      sum += dt;
      if (buffer.length > size) sum -= buffer.shift();
      if (buffer.length === size) {
        lastFps = 1000 / (sum / size);
        if (lastFps < threshold && index < LEVELS.length - 1) {
          index += 1;
          buffer.length = 0;
          sum = 0;
          onChange?.(LEVELS[index]);
        }
      }
      return LEVELS[index];
    },
    level() {
      return LEVELS[index];
    },
    fps() {
      return lastFps;
    },
  });
}

/**
 * Critically damped step from current toward target: target + (current - target) · e^(-lambda · dt). Never passes the
 * target, whatever dt.
 */
export function damp(current, target, lambda, dt) {
  if (!(lambda > 0) || !(dt > 0)) return current;
  return target + (current - target) * Math.exp(-lambda * dt);
}

/** damp() on each component of an {x, y, z} point, written into `out`. */
export function damp3(out, target, lambda, dt) {
  out.x = damp(out.x, target.x, lambda, dt);
  out.y = damp(out.y, target.y, lambda, dt);
  out.z = damp(out.z, target.z, lambda, dt);
  return out;
}

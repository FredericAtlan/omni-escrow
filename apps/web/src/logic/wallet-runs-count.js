// How many 'Your wallet' runs of a scenario are kept in this tab (logic/wallet-history.js), read without importing it:
// the 3D page shows the count on its 'Try it yourself' door and must not bundle the stack records (no address there).
export const HISTORY_KEY = 'omni-escrow.wallet-runs.v1';

/** Runs of `scenarioId` in the stored history text (0 when absent, malformed or storage blocked). */
export function countRuns(text, scenarioId) {
  try {
    const list = JSON.parse(text ?? '[]');
    return Array.isArray(list) ? list.filter((r) => r && r.scenarioId === scenarioId && Array.isArray(r.escrowIds) && r.escrowIds.length > 0).length : 0;
  } catch {
    return 0;
  }
}

/** Same count, read from this browser's storage (logic/wallet-history.js keeps the runs in localStorage). */
export function keptRunsOf(scenarioId) {
  try {
    return typeof window !== 'undefined' ? countRuns(window.localStorage.getItem(HISTORY_KEY), scenarioId) : 0;
  } catch {
    return 0;
  }
}

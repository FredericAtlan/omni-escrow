// Result of a scenario once it is over, in any mode, shown explicitly over the graph (components/ResultBanner.jsx).
// Over: Simulate played to its end; Real run with every step settled; Your wallet once the visitor's run is over
// (escrow closed on chain, or the scenario's own end reached before it closes, S3 and S4).
// Tone of the expected result, per scenario (its end state): paid = green, refunded = orange, funds kept safe in the
// escrow = amber, paid by fallback = pink. A step that diverges from the expected one, or a lost race (E2), is red.
// Pure module (node --test).
import { COMPARISON } from './comparison.js';

export const VERDICT_TONES = Object.freeze({ RELEASED: 'released', REFUNDED: 'refunded', LOCKED: 'held', FALLBACK: 'fallback' });
const ICONS = Object.freeze({ released: 'check', refunded: 'undo', held: 'shield', fallback: 'lifebuoy', diverged: 'cross' });

/** Tone of a scenario's expected result: its end state, or 'fallback' when the catalog ends it by the fallback path. */
export function expectedTone(scenario) {
  if (scenario.endFallback) return VERDICT_TONES.FALLBACK;
  return VERDICT_TONES[scenario.endState] ?? VERDICT_TONES.RELEASED;
}

/**
 * Verdict of a scenario, or null while it is not over.
 * @param {object} scenario catalog entry
 * @param {{ mode: 'simulate'|'live'|'wallet', rows: Array, simDone?: boolean, liveDone?: boolean,
 *   walletOver?: boolean, walletFailed?: boolean }} state
 * @returns {null | { kind: 'expected'|'diverged', tone: string, icon: string, stepId: string|null }}
 */
export function scenarioVerdict(scenario, { mode, rows = [], simDone = false, liveDone = false, walletOver = false, walletFailed = false }) {
  const over = mode === 'simulate' ? simDone : mode === 'live' ? liveDone : walletOver;
  if (!over) return null;
  const diverged = rows.find((r) => r.status === COMPARISON.DIVERGED) ?? null;
  if (diverged || walletFailed) {
    return Object.freeze({ kind: 'diverged', tone: 'diverged', icon: ICONS.diverged, stepId: diverged?.stepId ?? null });
  }
  const tone = expectedTone(scenario);
  return Object.freeze({ kind: 'expected', tone, icon: ICONS[tone], stepId: null });
}

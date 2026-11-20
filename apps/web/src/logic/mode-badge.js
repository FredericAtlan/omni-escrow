// Badge of the data mode (LIVE / REPLAY / SIMULATED), next to the mode control: pure logic, importable by node --test.
// 'Your wallet' watches the visitor's own escrow on chain as it happens (LIVE); 'Real run' replays our recorded run
// (REPLAY); 'Simulate' plays local typed data (SIMULATED). Colours come from the :root tokens only (styles.css).

const BADGE = Object.freeze({
  wallet: Object.freeze({ kind: 'live', labelKey: 'mode.badge.live', hintKey: 'mode.badge.live.hint' }),
  live: Object.freeze({ kind: 'replay', labelKey: 'mode.badge.replay', hintKey: 'mode.badge.replay.hint' }),
  simulate: Object.freeze({ kind: 'sim', labelKey: 'mode.badge.sim', hintKey: 'mode.badge.sim.hint' }),
});

/** Badge of a mode ('simulate' | 'live' | 'wallet'), or null for an unknown mode. */
export function modeBadge(mode) {
  return BADGE[mode] ?? null;
}

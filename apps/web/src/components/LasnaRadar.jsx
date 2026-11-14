import { memo } from 'react';

/**
 * Radar / CRON ring of the Reactive Lasna contract ("Obsidian Telemetry", graph-obsidian.css): the outer dashed ring
 * and the sweep turn slowly (CSS transform animation, composited, no JavaScript frame loop): the contract watches
 * Sepolia for MilestoneVerified and runs its CRON. Faster and lit while the node is active. Stopped under
 * prefers-reduced-motion. Decorative: the subscription and the CRON are written in the node rows.
 */
function LasnaRadar({ active, size = 40 }) {
  return (
    <svg className={`lasna-radar${active ? ' is-active' : ''}`} viewBox="0 0 50 50" width={size} height={size} aria-hidden="true">
      <circle className="radar-disc" cx="25" cy="25" r="21" />
      <g className="radar-spin">
        <circle className="radar-ring" cx="25" cy="25" r="21" />
        <path className="radar-sweep" d="M 25 25 L 25 6 A 19 19 0 0 1 38.4 11.6 Z" />
      </g>
      <circle className="radar-inner" cx="25" cy="25" r="12" />
      <path className="radar-hand" d="M 25 18 L 25 25 L 30.5 28" />
      <circle className="radar-core" cx="25" cy="25" r="2.5" />
    </svg>
  );
}

export default memo(LasnaRadar);

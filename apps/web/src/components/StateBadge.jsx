import { memo } from 'react';
import Icon from './Icon.jsx';
import { cssVar, fullLabel, stateStyle } from '../theme/state-style.js';

/**
 * State badge: colour (--oe-tone from theme/state-style.js) + icon + label, never colour alone.
 * compact: icon and ABI term only ('LOCKED'), the full label in the tooltip and the accessible name.
 */
function StateBadge({ code, fallback = false, compact = false, className = '' }) {
  const style = stateStyle(code, { fallback });
  const label = fullLabel(style);
  return (
    <span
      className={`state-badge${compact ? ' is-compact' : ''} ${className}`.trim()}
      style={{ '--oe-tone': cssVar(style.colorVar) }}
      title={label}
      aria-label={label}
    >
      <Icon name={style.icon} size={12} />
      {compact ? style.onchain : style.label}
    </span>
  );
}

export default memo(StateBadge);

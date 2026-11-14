import { memo } from 'react';
import { STATE } from '../logic/escrow-states.js';

/**
 * Vault mechanism of the DAOEscrow node ("Obsidian Telemetry", graph-obsidian.css): a bezel ring in the colour of
 * the ABI state (--oe-tone set by EscrowNode from theme/state-style.js), a dial ring, and a padlock whose shackle
 * lifts open at RELEASED only. LOCKED and VERIFIED keep it shut; REFUNDED keeps it shut and changes colour, with a
 * return arrow. No state (no tracked escrow): closed, neutral. Decorative: the state is also written in the badge
 * of the node (icon + label), never colour alone. Colours only through currentColor and CSS classes.
 */
function glyph(state) {
  if (state === STATE.VERIFIED) return <path className="vault-glyph-line" d="M 28 41 L 32 45 L 40 36" />;
  if (state === STATE.REFUNDED) return <path className="vault-glyph-line" d="M 40 40 L 28 40 M 28 40 L 32.5 35.5 M 28 40 L 32.5 44.5" />;
  return (
    <>
      <circle className="vault-glyph-fill" cx="34" cy="39" r="3" />
      <path className="vault-glyph-line" d="M 34 41 L 34 46" />
    </>
  );
}

function VaultLock({ state, size = 48 }) {
  const open = state === STATE.RELEASED;
  return (
    <svg
      className={`vault-lock${open ? ' is-open' : ''}`}
      viewBox="0 0 68 76"
      width={Math.round((size * 68) / 76)}
      height={size}
      aria-hidden="true"
    >
      <circle className="vault-bezel" cx="34" cy="42" r="30" />
      <circle className="vault-dial" cx="34" cy="42" r="24" />
      <path className="vault-shackle" d="M 24 31 L 24 17 A 10 10 0 0 1 44 17 L 44 31" />
      <rect className="vault-body" x="20" y="30" width="28" height="22" rx="5" />
      {glyph(state)}
    </svg>
  );
}

export default memo(VaultLock);

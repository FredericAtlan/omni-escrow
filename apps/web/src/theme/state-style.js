// Presentation table of the cockpit (design tokens): pure module, no JSX nor DOM, importable by
// node --test. For each escrow state, the fallback and each animated event: English label (copy/en.js), on-chain
// term, icon (id of a pictogram of components/Icon.jsx) and CSS colour variable (tokens of styles.css).
// State codes come from logic/escrow-states.js and event names from logic/graph-model.js (checked against the
// frozen ABI): nothing is redefined here.
import { t } from '../copy/en.js';
import { STATE, stateLabel } from '../logic/escrow-states.js';
import { ANIMATED_EVENTS, EDGES } from '../logic/graph-model.js';

const entry = (o) => Object.freeze(o);

/** Style per ABI state code (1 LOCKED, 4 VERIFIED, 2 RELEASED, 3 REFUNDED). Labels from logic/escrow-states.js. */
export const STATE_STYLE = Object.freeze({
  [STATE.LOCKED]: entry({ key: 'LOCKED', label: stateLabel(STATE.LOCKED), onchain: 'LOCKED', icon: 'lock', colorVar: '--oe-state-locked' }),
  [STATE.VERIFIED]: entry({ key: 'VERIFIED', label: stateLabel(STATE.VERIFIED), onchain: 'VERIFIED', icon: 'check', colorVar: '--oe-state-verified' }),
  [STATE.RELEASED]: entry({ key: 'RELEASED', label: stateLabel(STATE.RELEASED), onchain: 'RELEASED', icon: 'unlock', colorVar: '--oe-state-released' }),
  [STATE.REFUNDED]: entry({ key: 'REFUNDED', label: stateLabel(STATE.REFUNDED), onchain: 'REFUNDED', icon: 'undo', colorVar: '--oe-state-refunded' }),
});

/** Fallback: not a state code (the escrow is RELEASED) but the FallbackClaimed event, shown apart. */
export const FALLBACK_STYLE = entry({
  key: 'FALLBACK', label: t('state.fallback.label'), onchain: 'FallbackClaimed', icon: 'lifebuoy', colorVar: '--oe-state-fallback',
});

/** Neutral style of an unknown code (no exception). */
export const UNKNOWN_STYLE = entry({ key: 'UNKNOWN', label: t('state.unknown'), onchain: '—', icon: 'help', colorVar: '--oe-text-muted' });

/**
 * 'Attempt rejected' step: --oe-danger for the icon and the border only
 * (never text on --oe-danger), with the cross icon added to the design icon set.
 */
export const REJECTED_STYLE = entry({
  key: 'REJECTED', label: t('step.attemptRejected'), onchain: '—', icon: 'cross', colorVar: '--oe-danger',
});

/**
 * Style of a state code. opts.fallback: the escrow was released by claimFallback (FallbackClaimed); only changes
 * the style of a RELEASED escrow. Unknown code → UNKNOWN_STYLE.
 */
export function stateStyle(code, opts = {}) {
  const style = STATE_STYLE[code];
  if (!style) return UNKNOWN_STYLE;
  if (opts && opts.fallback && code === STATE.RELEASED) return FALLBACK_STYLE;
  return style;
}

/** Presentation of the animated events (names identical to the frozen ABI). */
const EVENT_PRESENTATION = Object.freeze({
  FundsLocked: entry({ label: t('event.FundsLocked.label'), icon: 'lock', colorVar: '--oe-state-locked' }),
  DeadlineExtended: entry({ label: t('event.DeadlineExtended.label'), icon: 'clock', colorVar: '--oe-state-locked' }),
  MilestoneVerified: entry({ label: t('event.MilestoneVerified.label'), icon: 'shield', colorVar: '--oe-state-verified' }),
  EscrowVerified: entry({ label: t('event.EscrowVerified.label'), icon: 'check', colorVar: '--oe-state-verified' }),
  FundsReleased: entry({ label: t('event.FundsReleased.label'), icon: 'unlock', colorVar: '--oe-state-released' }),
  FallbackClaimed: entry({ label: t('event.FallbackClaimed.label'), icon: 'lifebuoy', colorVar: '--oe-state-fallback' }),
  FundsRefunded: entry({ label: t('event.FundsRefunded.label'), icon: 'undo', colorVar: '--oe-state-refunded' }),
});

const UNKNOWN_EVENT = entry({ label: t('event.unknown'), icon: 'help', colorVar: '--oe-text-muted' });

/** Style per animated event: exactly the keys of ANIMATED_EVENTS (logic/graph-model.js). */
export const EVENT_STYLE = Object.freeze(Object.fromEntries(
  ANIMATED_EVENTS.map((name) => [name, EVENT_PRESENTATION[name] ?? UNKNOWN_EVENT]),
));

/** Style of an event (neutral when unknown). */
export function eventStyle(name) {
  return Object.prototype.hasOwnProperty.call(EVENT_STYLE, name) ? EVENT_STYLE[name] : UNKNOWN_EVENT;
}

/** Colour of each graph edge: the event it carries; the reactive callback takes the accent. */
const EDGE_COLOR = Object.freeze({
  'dao-verifier': EVENT_PRESENTATION.FundsLocked.colorVar,
  'verifier-reactive': EVENT_PRESENTATION.MilestoneVerified.colorVar,
  'reactive-escrow': '--oe-accent',
  'escrow-beneficiary': EVENT_PRESENTATION.FundsReleased.colorVar,
  'escrow-dao': EVENT_PRESENTATION.FundsRefunded.colorVar,
});

export const EDGE_STYLE = Object.freeze(Object.fromEntries(
  EDGES.map((e) => [e.id, entry({ colorVar: EDGE_COLOR[e.id] ?? '--oe-text-muted' })]),
));

/** CSS reference of a design token variable: '--oe-x' → 'var(--oe-x)'. */
export function cssVar(colorVar) {
  if (typeof colorVar !== 'string' || !colorVar.startsWith('--oe-')) throw new TypeError(`charter variable expected: ${colorVar}`);
  return `var(${colorVar})`;
}

/**
 * Full label 'Label (ON-CHAIN TERM)'. Copy labels already carry the on-chain term ('Locked (LOCKED)'): it is
 * then returned as is, never doubled.
 */
export function fullLabel(style) {
  if (!style.onchain || style.onchain === '—' || style.label.includes(`(${style.onchain})`)) return style.label;
  return `${style.label} (${style.onchain})`;
}

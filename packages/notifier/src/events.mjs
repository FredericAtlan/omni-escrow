// Notifiable events and the recipient rule for each event.
// Pure module (no Node or SDK dependency): importable by the cockpit.
// On-chain names are validated against the frozen ABI (packages/contracts/abi/DAOEscrow.json),
// passed as a parameter to validateAgainstAbi: this module copies no signature.

/** Internal notification type, computed from the subgraph: it is not an on-chain event. */
export const DEADLINE_SOON = 'DeadlineSoon';

/**
 * Recipient rule for each event:
 *  - 'args.beneficiary': beneficiary carried by the event;
 *  - 'args.dao':         DAO carried by the event;
 *  - 'escrow.parties':   beneficiary and DAO read from the escrow entity (subgraph or fixture).
 */
export const RECIPIENT_RULES = Object.freeze({
  FundsReleased: 'args.beneficiary',
  FallbackClaimed: 'args.beneficiary',
  FundsRefunded: 'args.dao',
  EscrowVerified: 'escrow.parties',
  DeadlineExtended: 'escrow.parties',
  [DEADLINE_SOON]: 'escrow.parties',
});

/** Notifiable on-chain event names (all except the internal DeadlineSoon type). */
export const ONCHAIN_NOTIFIABLE = Object.freeze(Object.keys(RECIPIENT_RULES).filter((n) => n !== DEADLINE_SOON));

export function isNotifiable(name) {
  return Object.prototype.hasOwnProperty.call(RECIPIENT_RULES, name);
}

/** Event names of a raw ABI (JSON array such as packages/contracts/abi/DAOEscrow.json). */
export function abiEventNames(abi) {
  if (!Array.isArray(abi)) throw new TypeError('ABI: a raw JSON array is expected');
  return abi.filter((item) => item && item.type === 'event').map((item) => item.name);
}

/** Notifiable events missing from the ABI (empty = compliant). */
export function validateAgainstAbi(abi) {
  const names = new Set(abiEventNames(abi));
  return ONCHAIN_NOTIFIABLE.filter((name) => !names.has(name));
}

/** 0x address normalized to lowercase, or null if the value is not an address. */
export function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(v) ? v : null;
}

/** Recipients of an event: addresses normalized to lowercase and deduplicated. */
export function recipientsFor(event, escrow) {
  const rule = RECIPIENT_RULES[event?.name];
  if (!rule) throw new TypeError(`event not notifiable: ${event?.name}`);
  const args = event.args ?? {};
  let raw;
  if (rule === 'args.beneficiary') raw = [args.beneficiary ?? escrow?.beneficiary];
  else if (rule === 'args.dao') raw = [args.dao ?? escrow?.dao];
  else raw = [escrow?.beneficiary, escrow?.dao];
  const out = [];
  for (const value of raw) {
    const address = normalizeAddress(value);
    if (address && !out.includes(address)) out.push(address);
  }
  return out;
}

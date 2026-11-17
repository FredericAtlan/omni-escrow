// What each graph node and edge shows, from the facts of the tracked escrow (pure, no JSX).
// Facts are gathered by the reducer from the typed events (logic/sources/event.js): amount, addresses, proof hash
// and the transaction hash of each event. In Simulate no hash exists: the transaction row says 'simulated'.
import { formatDemoAmount } from './demo-data.js';
import { shortHex, txUrl } from './explorers.js';
import { t } from '../copy/en.js';

/** Events whose transaction each node shows (the last one received wins). */
const NODE_TX_EVENTS = Object.freeze({
  dao: Object.freeze(['FundsLocked', 'FundsRefunded']),
  verifier: Object.freeze(['MilestoneVerified']),
  reactive: Object.freeze(['EscrowVerified']),
  escrow: Object.freeze(['FundsLocked', 'EscrowVerified', 'FundsReleased', 'FallbackClaimed', 'FundsRefunded']),
  beneficiary: Object.freeze(['FundsReleased', 'FallbackClaimed']),
});

const EMPTY_FACTS = Object.freeze({
  amount: null, dao: null, beneficiary: null, signer: null, proofHash: null, newDeadline: null, events: Object.freeze([]), tx: Object.freeze({}),
});

/** Facts of an escrow after one more event. */
export function mergeFacts(previous, event) {
  const base = previous ?? EMPTY_FACTS;
  const a = event.args ?? {};
  const pick = (key) => (a[key] !== undefined && a[key] !== null && a[key] !== '' ? a[key] : base[key]);
  return {
    amount: pick('amount'),
    dao: pick('dao'),
    beneficiary: pick('beneficiary'),
    signer: pick('signer'),
    proofHash: pick('proofHash'),
    newDeadline: pick('newDeadline'),
    events: [...base.events.filter((n) => n !== event.name), event.name],
    tx: { ...base.tx, [event.name]: { hash: event.txHash ?? null, chain: event.chain ?? 'sepolia' } },
  };
}

/** '50,000 USDC' from base units, or null when unknown or malformed. */
export function amountLabel(amount) {
  if (amount === null || amount === undefined || amount === '') return null;
  try {
    return formatDemoAmount(String(amount));
  } catch {
    return null;
  }
}

function row(key, value, extra = {}) {
  return value ? Object.freeze({ key, value, href: null, muted: false, tone: null, ...extra }) : null;
}

/** Transaction row of a node: last of its events received, explorer link when a real hash exists. */
function txRow(facts, kind) {
  const names = NODE_TX_EVENTS[kind] ?? [];
  const last = [...facts.events].reverse().find((n) => names.includes(n));
  if (!last) return null;
  const tx = facts.tx[last];
  if (!tx.hash) return row('tx', 'simulated', { muted: true });
  return row('tx', shortHex(tx.hash), { href: txUrl(tx.chain, tx.hash) });
}

/**
 * Rows of one node: [{ key, value, href, muted, tone }]. Idle (no facts): what the node does, in a few words, so
 * no node is ever an empty box.
 */
export function nodeRows(kind, facts) {
  const has = (name) => Boolean(facts && facts.events.includes(name));
  const amount = facts ? amountLabel(facts.amount) : null;
  const released = has('FundsReleased') || has('FallbackClaimed');
  const refunded = has('FundsRefunded');
  const tx = facts ? txRow(facts, kind) : null;
  let rows;
  switch (kind) {
    case 'dao':
      rows = [
        row('addr', facts?.dao ? shortHex(facts.dao) : t('node.fact.dao.idle')),
        refunded
          ? row('back', amount ? `+${amount}` : 'refunded', { tone: 'refunded' })
          : row('sent', has('FundsLocked') ? `−${amount ?? 'funds'}` : '—', { tone: has('FundsLocked') ? 'locked' : null }),
        tx ?? row('call', 'lock()'),
      ];
      break;
    case 'verifier':
      rows = [
        row('check', 'EIP-712 sig'),
        row('proof', facts?.proofHash ? shortHex(facts.proofHash) : 'awaiting', { tone: facts?.proofHash ? 'verified' : null }),
        tx ?? row('emits', 'MilestoneVerified'),
      ];
      break;
    case 'reactive':
      rows = [
        row('sub', 'MilestoneVerified'),
        row('cron', 'refundExpired()'),
        released ? row('call', 'releaseFunds()', { tone: 'released' })
          : refunded ? row('call', 'refundExpired()', { tone: 'refunded' })
            : tx ?? row('call', 'idle'),
      ];
      break;
    case 'escrow':
      rows = [row('holds', amount ?? '—'), tx ?? row('tx', '—', { muted: true })];
      break;
    case 'beneficiary':
      rows = [
        row('addr', facts?.beneficiary ? shortHex(facts.beneficiary) : t('node.fact.beneficiary.idle')),
        row('got', released ? `+${amount ?? 'funds'}` : '—', { tone: released ? 'released' : null }),
        tx,
      ];
      break;
    default:
      rows = [];
  }
  return Object.freeze(rows.filter(Boolean));
}

/** Rows compared by value: the reducer keeps node references while nothing visible changes. */
export function sameRows(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((r, i) => r.key === b[i].key && r.value === b[i].value && r.href === b[i].href && r.tone === b[i].tone && r.muted === b[i].muted);
}

/**
 * Value carried by an edge once its event is received ('lock\n50,000 USDC', two lines), or null before: the resting edge
 * keeps its plain label (graph-model.js EDGES).
 */
export function edgeValue(edgeId, facts) {
  if (!facts) return null;
  const has = (name) => facts.events.includes(name);
  const amount = amountLabel(facts.amount) ?? 'funds';
  switch (edgeId) {
    case 'dao-verifier':
      return has('FundsLocked') ? `lock\n${amount}` : null;
    case 'verifier-reactive':
      return has('MilestoneVerified') ? `proof ✓\n${facts.proofHash ? shortHex(facts.proofHash) : 'verified'}` : null;
    case 'reactive-escrow':
      return has('EscrowVerified') || has('FundsReleased') ? 'callback\nreleaseFunds()' : null;
    case 'escrow-beneficiary':
      return has('FundsReleased') || has('FallbackClaimed') ? `release\n${amount}` : null;
    case 'escrow-dao':
      return has('FundsRefunded') ? `refund\n${amount}` : null;
    default:
      return null;
  }
}

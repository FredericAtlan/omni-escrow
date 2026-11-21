// Money balance of a recorded real run (P1R, P4R): where every unit of the test token went, for the 'Audit this run'
// window. Locked = paid to the trades + back to the homeowner + credited (a payment the token refused, kept for its
// recipient) + still locked; the gap is what is left over and must be 0.
//
// Two sources, never a value written here:
//   - the deployment record (deployments/testnet.json, liveScenarios.<run>): amounts and outcomes, checked on chain when
//     recorded; streams carry what was paid and refunded, so a closed stream that does not add up shows a gap;
//   - the recorded subgraph snapshot (config/subgraph-snapshot.json, indexed Sepolia events): each escrow of the run it
//     holds is matched against the record (amount, outcome). An escrow it does not hold is counted as not cross-checked.
// The full recount from the chain alone is scripts/onchain-ledger.mjs (no subgraph, no key): its command is returned.
// Pure module (node --test).
import { RUN_KEYS } from './reactive-decisions.js';
import { offsetOf, registryVersion, subgraphStack } from '../../../../packages/subgraph/shared/stacks.mjs';

const micro = (v) => {
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return Number.isSafeInteger(v) && v >= 0 ? v : null;
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
// Width of one stack's id range in the subgraph (packages/subgraph/shared/stacks.mjs: offsets one million apart).
const STACK_SPAN = 1_000_000;

/** Escrows of the snapshot by id (the snapshot keeps the subgraph responses as recorded). */
export function indexedEscrows(snapshot) {
  const out = new Map();
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if (k === 'escrows' && Array.isArray(v)) {
        for (const e of v) if (e && micro(e.escrowId) !== null) out.set(micro(e.escrowId), e);
      } else walk(v);
    }
  };
  walk(snapshot?.responses);
  return out;
}

/**
 * Escrows of the snapshot that belong to the main stack of a deployment, keyed by their contract id: the v3 main stack
 * is indexed under its offset (3,000,000), the v2 one under the bare ids (below every offset). Never another stack's
 * escrow under the same number. deployment: the run's own registry (its "version").
 */
export function runIndexedEscrows(snapshot, deployment) {
  const offset = offsetOf(subgraphStack(null, registryVersion(deployment) ?? 'v2'));
  const out = new Map();
  for (const [id, e] of indexedEscrows(snapshot)) {
    if (id >= offset && id < offset + STACK_SPAN) out.set(id - offset, e);
  }
  return out;
}

/** One escrow of the record as money lines: what it locked and where it went. */
function escrowLines(stage) {
  const amount = micro(stage?.amount);
  const id = micro(stage?.escrowId);
  if (amount === null || id === null) return null;
  const credited = micro(stage.credited) ?? 0;
  const outcome = stage.outcome;
  return {
    kind: 'escrow', id, outcome, locked: amount, credited,
    paid: outcome === 'RELEASED' ? amount - credited : 0,
    refunded: outcome === 'REFUNDED' ? amount : 0,
    held: outcome === 'RELEASED' || outcome === 'REFUNDED' ? 0 : amount,
  };
}

/** One stream of the record: its cap is locked, then paid by the second, the rest refunded when it stops. */
function streamLines(stream) {
  const cap = micro(stream?.cap);
  const paid = micro(stream?.paidToArtisan);
  const refunded = micro(stream?.refundedToPayer) ?? 0;
  const credited = micro(stream?.credited) ?? 0;
  if (cap === null || paid === null) return null;
  const closed = (stream.events ?? []).some((e) => e?.kind === 'stopped')
    || (stream.callbacks ?? []).some((c) => c?.kind === 'settleRetention');
  return {
    kind: 'stream', id: micro(stream.streamId), outcome: closed ? 'CLOSED' : 'OPEN', locked: cap, credited, paid, refunded,
    // A closed stream holds nothing: what does not add up is a gap, not money still locked.
    held: closed ? 0 : Math.max(0, cap - paid - refunded - credited),
  };
}

/**
 * Balance of the recorded run of a scenario, or null when none is recorded.
 * @param {object} deployment deployments/testnet.json
 * @param {'P1'|'P4'} scenarioId
 * @param {object|null} snapshot config/subgraph-snapshot.json (null: nothing is cross-checked)
 * @returns {null | { runKey, budget, locked, paid, refunded, credited, held, gap, relocked, bought,
 *   crossCheck: { matched: number, of: number, mismatches: { id: number, field: string, record: string, indexed: string }[] },
 *   command: string }} amounts in micro units of the test token
 */
export function runBalance(deployment, scenarioId, snapshot = null) {
  const runKey = RUN_KEYS[scenarioId];
  const run = runKey ? deployment?.liveScenarios?.[runKey] : null;
  if (!run) return null;
  const escrows = (run.stages ?? []).filter((s) => s?.mode !== 'stream').map(escrowLines).filter(Boolean);
  const streams = (run.streams ?? []).map(streamLines).filter(Boolean);
  const lines = [...escrows, ...streams];
  const total = (k) => sum(lines.map((l) => l[k]));
  const locked = total('locked');
  const paid = total('paid');
  const refunded = total('refunded');
  const credited = total('credited');
  const held = total('held');
  const budget = micro(run.budget);
  const bought = sum((run.purchases ?? []).map((p) => micro(p?.amount) ?? 0));
  // Money refunded then locked again (a replacement trade): it is counted twice in 'locked', once per lock.
  const firstLocks = budget === null ? locked : budget - bought;
  const relocked = Math.max(0, Math.min(refunded, locked - firstLocks));

  // The snapshot holds subgraph ids: a run of the v3 main stack carries the v3 offset (deployment = its own registry).
  const indexed = runIndexedEscrows(snapshot, deployment);
  const mismatches = [];
  let matched = 0;
  let of = 0;
  for (const e of escrows) {
    const row = indexed.get(e.id);
    if (!row) continue;
    of += 1;
    const before = mismatches.length;
    if (micro(row.amount) !== e.locked) mismatches.push({ id: e.id, field: 'amount', record: String(e.locked), indexed: String(row.amount) });
    if (row.status !== e.outcome) mismatches.push({ id: e.id, field: 'outcome', record: String(e.outcome), indexed: String(row.status) });
    if (mismatches.length === before) matched += 1;
  }
  return Object.freeze({
    runKey, budget, locked, paid, refunded, credited, held,
    gap: locked - paid - refunded - credited - held,
    relocked, bought,
    escrowCount: escrows.length,
    streamCount: streams.length,
    crossCheck: Object.freeze({ matched, of, mismatches: Object.freeze(mismatches) }),
    command: `node scripts/onchain-ledger.mjs --run ${runKey}`,
  });
}

/**
 * Text of a balance for the audit window: the table rows (credited only when non-zero), the verdict, the notes
 * (money locked again, materials bought directly, cross-check) and the mismatches. Amounts with two decimals, or three
 * when a figure needs them (a stream stopped mid-way: 0.066).
 */
export function balanceView(balance, { amount, t }) {
  if (!balance) return null;
  const figures = [balance.locked, balance.paid, balance.refunded, balance.credited, balance.held, Math.abs(balance.gap), balance.budget ?? 0, balance.bought];
  const places = figures.every((m) => m % 10000 === 0) ? 2 : 3;
  const fmt = (m) => amount(m, places);
  const rows = [
    { key: 'locked', label: t('audit.balanceLocked'), value: fmt(balance.locked) },
    { key: 'paid', label: t('audit.balancePaid'), value: fmt(balance.paid) },
    { key: 'refunded', label: t('audit.balanceRefunded'), value: fmt(balance.refunded) },
    ...(balance.credited > 0 ? [{ key: 'credited', label: t('audit.balanceCredited'), value: fmt(balance.credited) }] : []),
    { key: 'held', label: t('audit.balanceHeld'), value: fmt(balance.held) },
    { key: 'gap', label: t('audit.balanceGap'), value: `${balance.gap < 0 ? '−' : ''}${fmt(Math.abs(balance.gap))}` },
  ];
  const notes = [];
  if (balance.relocked > 0 && balance.budget !== null) {
    const escrowed = fmt(balance.budget - balance.bought);
    notes.push(balance.bought > 0
      ? t('audit.balanceRelockedPart', { locked: fmt(balance.locked), escrowed, relocked: fmt(balance.relocked) })
      : t('audit.balanceRelocked', { locked: fmt(balance.locked), budget: escrowed, relocked: fmt(balance.relocked) }));
  }
  if (balance.bought > 0 && balance.budget !== null) notes.push(t('audit.balanceBought', { budget: fmt(balance.budget), bought: fmt(balance.bought) }));
  if (balance.crossCheck.of > 0) notes.push(t('audit.balanceIndexed', balance.crossCheck));
  return Object.freeze({
    rows: Object.freeze(rows),
    ok: balance.gap === 0,
    verdict: balance.gap === 0 ? t('audit.balanceOk') : t('audit.balanceKo', { gap: fmt(Math.abs(balance.gap)) }),
    notes: Object.freeze(notes),
    mismatches: Object.freeze(balance.crossCheck.mismatches.map((m) => t('audit.balanceMismatch', m))),
    recount: t('audit.balanceRecount'),
    command: balance.command,
  });
}

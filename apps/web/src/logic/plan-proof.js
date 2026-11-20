// Steps and Proof levels of a plan in Real run (P1 'Pool project'): pure logic, importable by node --test.
// Expected = the outcome of each step in the catalog (logic/scenarios.js PLAN_P1 expected), Actual = the state of its
// own testnet escrow (logic/plan.js planEscrows over the live source). Proof rows: the real transactions of each
// escrow, each link built by logic/explorers.js only; a row without a known hash has no URL and no hash is made up.
import { STATE, stateName } from './escrow-states.js';
import { isTxHash, proofLink } from './explorers.js';
import { decisionOfEvent, reactiveDecisionsFor } from './reactive-decisions.js';
import { stepIndexes } from './plan.js';
import { t } from '../copy/en.js';

/** Proof kind of each timeline event (names of the frozen ABI). EscrowVerified shares the approval transaction. */
const EVENT_KIND = Object.freeze({
  FundsLocked: 'lock',
  MilestoneVerified: 'proof',
  FundsReleased: 'release',
  FallbackClaimed: 'release',
  FundsRefunded: 'refund',
});
const KIND_ORDER = Object.freeze(['lock', 'proof', 'release', 'refund', 'reactive']);

const stepLabel = (s) => s.label ?? t(s.labelKey);

/**
 * Steps level: one row per step, Expected / Actual and whether they match.
 * @param {object} plan catalog entry (kind 'plan')
 * @param {Array<object|null>} liveEscrows records of planEscrows (Real run), aligned with plan.steps
 * @returns {{ rows: Array<{ step, label, expected, actual, matched }>, matched: number, total: number, text: string }}
 */
export function planStepsRows(plan, liveEscrows) {
  // One row per escrow: a step re-locked for another trade has two rows (the refunded escrow, then the new one, whose
  // expected outcome is to be paid). A step without any escrow keeps its single row.
  const list = Array.isArray(liveEscrows) ? liveEscrows : [];
  const indexes = stepIndexes(plan, list);
  const rows = [];
  plan.steps.forEach((s, i) => {
    const mine = list.filter((e, j) => indexes[j] === i);
    (mine.length ? mine : [null]).forEach((e) => {
      const actual = e && e.state !== null ? stateName(e.state) : null;
      const expected = e?.replaces ? 'RELEASED' : (s.expected ?? null);
      rows.push(Object.freeze({
        step: i + 1, key: s.key, label: stepLabel(s), expected, actual, escrowId: e?.escrowId ?? null,
        trade: e?.trade ?? s.trade ?? null, matched: expected !== null && actual === expected,
      }));
    });
  });
  const matched = rows.filter((r) => r.matched).length;
  return Object.freeze({
    rows: Object.freeze(rows), matched, total: rows.length, text: t('plan.steps.matched', { n: matched, m: rows.length }),
  });
}

/** Event of the 'paid' proof of an escrow, by preference: the approval, then the payment itself. */
const PAID_EVENTS = Object.freeze(['MilestoneVerified', 'FundsReleased', 'FallbackClaimed']);

/**
 * Proof links of a step card, one per escrow of the step, in the order of the step (the replaced escrow first, the one
 * that counts last). A refunded escrow links to its refund transaction (FundsRefunded on Sepolia), any other one to
 * the approval of its trade (MilestoneVerified; the payment when no approval is known). Real run ('live'): href built
 * by logic/explorers.js only; Simulate: the fixture transaction, href null, simulated true. A transaction not known
 * (yet) gives txHash and href null; no hash is made up.
 * @param {object} stage a step of planView
 * @param {{ mode?: 'live'|'sim' }} [options]
 * An escrow still open (locked or approved, not closed yet) is of kind 'proof': its approval, else its lock.
 * In Simulate the label ends with the 'Simulated' marker of copy/en.js.
 * @returns {Array<{ kind: 'refund'|'paid'|'proof', escrowId: number, txHash: string|null, href: string|null, simulated: boolean, label: string }>}
 */
export function stageProofLinks(stage, { mode = 'sim' } = {}) {
  const live = mode === 'live';
  const history = Array.isArray(stage?.history) && stage.history.length > 0
    ? stage.history
    : [{ escrowId: stage?.escrowId ?? null, state: stage?.state ?? null, txs: stage?.txs ?? [] }];
  return Object.freeze(history.filter((h) => h && h.escrowId !== null && h.escrowId !== undefined).map((h) => {
    const txs = Array.isArray(h.txs) ? h.txs : [];
    const kind = h.state === STATE.REFUNDED ? 'refund' : (h.state === STATE.RELEASED ? 'paid' : 'proof');
    const wanted = kind === 'refund' ? ['FundsRefunded'] : (kind === 'paid' ? PAID_EVENTS : ['MilestoneVerified', 'FundsLocked']);
    const tx = wanted.map((n) => txs.find((x) => x.name === n)).find(Boolean);
    const txHash = tx && isTxHash(tx.txHash) ? tx.txHash : null;
    const href = live && txHash ? (proofLink({ txHash, chain: tx.chain ?? 'sepolia' })?.url ?? null) : null;
    const escrowId = Number(h.escrowId);
    const base = t(PROOF_LABEL[kind], { id: escrowId });
    return Object.freeze({
      kind, escrowId, txHash, href, simulated: !live,
      label: live ? base : t('plan.card.proofSimulated', { label: base, marker: t('proof.simulated') }),
    });
  }));
}

/** Copy key of the Proof link label, per kind. */
const PROOF_LABEL = Object.freeze({ refund: 'plan.card.proofRefund', paid: 'plan.card.proofPaid', proof: 'plan.card.proofOpen' });

/** Text shown instead of a link when the hash of a row is unknown, per chain. */
const NOTE_KEY = Object.freeze({ lasna: 'plan.proof.lasnaOnly', sepolia: 'plan.proof.noHash' });

/**
 * Proof level: the transactions of each escrow of the plan (lock, approval, release or refund on Sepolia) and the
 * Reactive decision on Lasna for every closed escrow. The Lasna hash comes from the subgraph when it carries one,
 * otherwise from the deployment record (logic/reactive-decisions.js). url only from logic/explorers.js; a row
 * without a known hash has url null and a note saying where the transaction lives.
 * @param {object} plan catalog entry (kind 'plan')
 * @param {Array<object|null>} liveEscrows records of planEscrows (Real run), aligned with plan.steps
 * @param {{ reactive?: Map<number, { hash: string, event: string|null }> }} [options] Lasna decisions by escrowId
 * @returns {Array<{ escrowId, step, stepLabel, label, kind, hash, chain, event, decision, url, note }>} decision:
 *   what the reactive contract decided ('pay', 'refund', 'ignore', 'retry', 'unlist'; reactive rows only, else null)
 */
export function planProofRows(plan, liveEscrows, { reactive = reactiveDecisionsFor(plan.id) } = {}) {
  const out = [];
  const list = Array.isArray(liveEscrows) ? liveEscrows : [];
  const indexes = stepIndexes(plan, list);
  list.forEach((e, j) => {
    const i = indexes[j];
    const s = plan.steps[i];
    if (!s || !e || e.escrowId === null) return;
    const rows = [];
    let lasnaEvent = null;
    for (const ev of e.events ?? []) {
      const chain = ev.chain === 'lasna' ? 'lasna' : 'sepolia';
      if (chain === 'lasna') {
        lasnaEvent = lasnaEvent ?? ev;
        continue;
      }
      const kind = EVENT_KIND[ev.name];
      if (!kind || rows.some((r) => r.kind === kind)) continue;
      rows.push({ kind, hash: isTxHash(ev.txHash) ? ev.txHash : null, chain, event: null });
    }
    const closed = rows.some((r) => r.kind === 'release' || r.kind === 'refund');
    const recorded = reactive?.get?.(Number(e.escrowId)) ?? null;
    if (closed || lasnaEvent || recorded) {
      const fromSubgraph = lasnaEvent && isTxHash(lasnaEvent.txHash) ? lasnaEvent.txHash : null;
      // Recorded run stage (deployments/testnet.json stages[].reactiveTx), carried by the record when present.
      const fromStage = isTxHash(e.reactiveTx) ? e.reactiveTx : null;
      const event = recorded?.event ?? (lasnaEvent && decisionOfEvent(lasnaEvent.name) ? lasnaEvent.name : null);
      rows.push({
        kind: 'reactive', hash: fromSubgraph ?? recorded?.hash ?? fromStage ?? null, chain: 'lasna', event,
        decision: decisionOfEvent(event, e.state === null || e.state === undefined ? null : stateName(e.state)),
      });
    }
    rows.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    for (const r of rows) {
      const link = r.hash ? proofLink({ txHash: r.hash, chain: r.chain }) : null;
      const url = link?.url ?? null;
      out.push(Object.freeze({
        escrowId: String(e.escrowId), step: i + 1, stepLabel: stepLabel(s), label: t(`plan.proof.kind.${r.kind}`),
        kind: r.kind, hash: url ? r.hash : null, chain: r.chain, event: r.event, decision: r.decision ?? null, url,
        note: url ? null : t(NOTE_KEY[r.chain]),
      }));
    }
  });
  return Object.freeze(out);
}

/**
 * Where the replay cursor is in the transactions list of P1: the observation of the current replay step
 * ({ event, escrowId }, logic/replay.js timedSteps) gives 'now' to the transaction of that moment (with the Reactive
 * decision when the moment is a payment or a refund, which Reactive decided) and 'step' to the other transactions of
 * the same plan step; null elsewhere or without a cursor.
 * @returns {Array<'now'|'step'|null>} aligned with rows
 */
export function proofRowsFocus(rows, observation) {
  const list = Array.isArray(rows) ? rows : [];
  if (!observation || observation.escrowId === null || observation.escrowId === undefined) return list.map(() => null);
  const id = String(observation.escrowId);
  const kind = EVENT_KIND[observation.event] ?? 'reactive';
  const own = list.find((r) => r.escrowId === id);
  if (!own) return list.map(() => null);
  return list.map((r) => {
    if (r.escrowId === id && (r.kind === kind || (r.kind === 'reactive' && (kind === 'release' || kind === 'refund')))) return 'now';
    return r.step === own.step ? 'step' : null;
  });
}

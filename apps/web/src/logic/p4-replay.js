// Replay of the real run of P4 "I buy the kit and hire the trades" (liveScenarios.P4R, read by logic/p4-real-run.js):
// the same parts as the pool project screen of P1 (budget vault, replay cursor, workflow graph, one card per step,
// steps and proof levels, final summary), built from the recorded transactions only. Pure module, no React.
// The record holds no timestamps: the replay goes one recorded transaction at a time, in the order the run sent them
// (scripts/live-p4.sh: the materials bought before a step, then the step itself). A transaction cited twice (the
// pause of the landscaper is both a stream event and a Reactive callback) is one step of the replay.
import { STATE } from './escrow-states.js';
import { txUrl } from './explorers.js';
import {
  nodeWidthFor, placeEdgeLabels, planEdge, planNode, PLAN_COLUMN_GAP, PLAN_ESCROW_WIDTH, PLAN_NODE_HEIGHT, PLAN_ROW,
  PLAN_ROW_GAP, PLAN_SIDE_WIDTH, textWidth, PLAN_BADGE_FONT_PX,
} from './plan-graph.js';
import { formatTokenAmount, readToken } from './token-amount.js';
import { t } from '../copy/en.js';
import { p4DepositStep } from './stream-plan.js';

const big = (v) => {
  try { return BigInt(String(v ?? '0')); } catch { return 0n; }
};
const ADDRESS_ANYWHERE = /0x[0-9a-fA-F]{40}/;
const text = (v) => (typeof v === 'string' && v.trim() && !ADDRESS_ANYWHERE.test(v) ? v.trim() : '');

/** Who sends each kind of transaction ('you', 'trade' or 'reactive'). */
const ACTOR = Object.freeze({
  purchase: 'you', lock: 'you', approval: 'you', release: 'reactive', opened: 'you', 'checked-in': 'trade',
  accepted: 'you', paused: 'reactive', stopped: 'you', settled: 'reactive',
});

/**
 * Sequence of the Replay of P4 in the cockpit: step 0 'Deposit' (the homeowner fills the vault, nobody is paid;
 * stream-plan.js p4DepositStep) at its head, then the recorded steps (p4StepsRows).
 */
export function p4ReplaySequence(record) {
  return Object.freeze([p4DepositStep(), ...p4StepsRows(record)]);
}

/** Height of the P4 graph panel (nine rows instead of six: taller than the P1 panel, plan.css .plan-graph.is-p4). */
export const P4_GRAPH_HEIGHT = 480;

/**
 * Ordered steps of the replay: one per recorded transaction. Each carries its step, its kind, its actor, its proof
 * link (logic/explorers.js), the row of the graph it touches and its effect on the money (paid out, back to you).
 * @returns {ReadonlyArray<object>}
 */
export function p4ReplayEvents(record) {
  if (!record || !Array.isArray(record.stages)) return Object.freeze([]);
  const stages = [...record.stages].sort((a, b) => Number(a.step) - Number(b.step));
  const streams = Array.isArray(record.streams) ? record.streams : [];
  const purchases = Array.isArray(record.purchases) ? record.purchases : [];
  const out = [];
  const seen = new Set();
  const push = (ev) => {
    if (ev.tx && seen.has(ev.tx)) return;
    if (ev.tx) seen.add(ev.tx);
    out.push(Object.freeze({ ...ev, actor: ACTOR[ev.kind], url: txUrl(ev.chain ?? 'sepolia', ev.tx) ?? null }));
  };
  for (const st of stages) {
    const n = Number(st.step);
    for (const p of purchases.filter((x) => Number(x.beforeStep) === n)) {
      push({ kind: 'purchase', step: n, row: 'suppliers', label: text(p.label), amount: big(p.amount), paid: big(p.amount), tx: p.tx });
    }
    if (st.mode === 'task') {
      const row = `escrow-${st.escrowId}`;
      const base = { step: n, row, trade: text(st.trade), stage: text(st.stage), amount: big(st.amount) };
      push({ ...base, kind: 'lock', tx: st.lockTx });
      push({ ...base, kind: 'approval', tx: st.submitProofTx });
      push({ ...base, kind: 'release', tx: st.reactiveTx, paid: st.outcome === 'RELEASED' ? big(st.amount) : 0n });
      continue;
    }
    for (const s of streams.filter((x) => Number(x.step) === n)) {
      const row = `stream-${s.streamId}`;
      const base = {
        step: n, row, trade: text(s.beneficiaryLabel) || text(s.role), stage: text(st.stage), rate: big(s.ratePerDay),
        cap: big(s.cap), relocked: s.relocked !== undefined,
      };
      const callbacks = Array.isArray(s.callbacks) ? s.callbacks : [];
      for (const e of Array.isArray(s.events) ? s.events : []) {
        const kind = e.kind;
        if (!ACTOR[kind]) continue;
        const stop = kind === 'stopped';
        // A stream with no retention is settled by its acceptance itself (v3: StreamAccepted and RetentionSettled in
        // the homeowner's transaction): no Reactive callback, the accept carries the payment.
        const settles = kind === 'accepted' && callbacks.some((c) => c?.kind === 'settleRetention' && c.tx === e.tx);
        push({
          ...base, kind, tx: e.tx,
          ...(stop ? { paid: big(s.paidToArtisan), back: big(s.refundedToPayer), amount: big(s.paidToArtisan) } : {}),
          ...(settles ? { settles: true, paid: big(s.paidToArtisan), amount: big(s.paidToArtisan) } : {}),
        });
      }
      for (const c of callbacks) {
        if (c.kind !== 'settleRetention') continue;
        push({ ...base, kind: 'settled', tx: c.tx, paid: big(s.paidToArtisan), amount: big(s.paidToArtisan) });
      }
    }
  }
  return Object.freeze(out);
}

/** The rows of the P4 run, in the order of the graph and of the cards: one escrow per task, one row per stream. */
export function p4Rows(record) {
  if (!record || !Array.isArray(record.stages)) return Object.freeze([]);
  const streams = Array.isArray(record.streams) ? record.streams : [];
  const rows = [];
  for (const st of [...record.stages].sort((a, b) => Number(a.step) - Number(b.step))) {
    const n = Number(st.step);
    if (st.mode === 'task') {
      rows.push(Object.freeze({
        id: `escrow-${st.escrowId}`, step: n, mode: 'task', stage: text(st.stage), trade: text(st.trade), ref: `#${st.escrowId}`,
        amount: big(st.amount),
      }));
      continue;
    }
    for (const s of streams.filter((x) => Number(x.step) === n)) {
      rows.push(Object.freeze({
        id: `stream-${s.streamId}`, step: n, mode: 'stream', stage: text(st.stage), trade: text(s.beneficiaryLabel) || text(s.role),
        ref: `stream ${s.streamId}`, amount: big(s.cap), rate: big(s.ratePerDay), relocked: s.relocked !== undefined,
      }));
    }
  }
  return Object.freeze(rows);
}

/** State of each row after the replay step `index` (-1: before the first transaction). */
export function p4StateAt(record, index) {
  const events = p4ReplayEvents(record);
  const rows = p4Rows(record);
  const state = Object.fromEntries(rows.map((r) => [r.id, { status: 'none', paid: 0n, back: 0n, txs: [] }]));
  let paidOut = 0n;
  let back = 0n;
  let relocked = false;
  let relockedAmount = 0n;
  let bought = 0n;
  const purchases = [];
  const upto = Math.min(index, events.length - 1);
  for (let i = 0; i <= upto; i += 1) {
    const ev = events[i];
    paidOut += ev.paid ?? 0n;
    if (ev.kind === 'purchase') {
      bought += ev.paid;
      purchases.push(ev);
      continue;
    }
    const s = state[ev.row];
    if (!s) continue;
    s.txs.push(ev);
    if (ev.kind === 'lock') s.status = 'locked';
    else if (ev.kind === 'approval') s.status = 'approved';
    else if (ev.kind === 'release') { s.status = 'paid'; s.paid = ev.paid; }
    else if (ev.kind === 'opened') { s.status = 'streaming'; if (ev.relocked) { relocked = true; relockedAmount += ev.cap ?? 0n; } }
    else if (ev.kind === 'accepted' && ev.settles) { s.status = 'settled'; s.paid = ev.paid; }
    else if (ev.kind === 'checked-in' || ev.kind === 'accepted') s.status = s.status === 'paused' ? 'paused' : ev.kind === 'accepted' ? 'accepted' : 'streaming';
    else if (ev.kind === 'paused') s.status = 'paused';
    else if (ev.kind === 'stopped') { s.status = 'stopped'; s.paid = ev.paid; s.back = ev.back; back += ev.back; }
    else if (ev.kind === 'settled') { s.status = 'settled'; s.paid = ev.paid; }
  }
  const budget = big(record?.budget);
  // Still locked = budget − paid out − refunded to the homeowner + what was re-locked from that refund. A stopped stream's
  // refund is no longer locked (it was counted both 'still locked' and 'back to you').
  const held = budget - paidOut - back + relockedAmount;
  const labour = rows.reduce((sum, r) => sum + state[r.id].paid, 0n);
  return Object.freeze({
    index: upto, rows: Object.freeze(rows.map((r) => Object.freeze({ ...r, ...state[r.id], txs: Object.freeze(state[r.id].txs) }))),
    budget, paidOut, remaining: held > 0n ? held : 0n, back, relocked, bought, labour,
    purchases: Object.freeze(purchases), last: upto >= 0 ? events[upto] : null, finished: upto === events.length - 1,
  });
}

const amountText = (v, token) => formatTokenAmount(v, token);

/** Sentence of one replay step (bottom of the screen and label of the cursor). */
export function p4Narration(ev, token = readToken(), budget = null) {
  if (!ev) return t('plan.P4.story.start', { budget: amountText(budget ?? 0n, token) });
  const vars = {
    n: ev.step, stage: ev.stage ?? '', trade: (ev.trade ?? '').toLowerCase(), label: ev.label ?? '',
    amount: amountText(ev.amount ?? 0n, token), rate: amountText(ev.rate ?? 0n, token), cap: amountText(ev.cap ?? 0n, token),
    back: amountText(ev.back ?? 0n, token),
  };
  if (ev.kind === 'opened' && ev.relocked) return t('plan.P4.story.reopened', vars);
  return t(`plan.P4.story.${ev.kind}`, vars);
}

/** Lines of the budget vault at a replay step (same copy as P1: still locked, back to you, re-locked). */
export function p4VaultLines(at, token = readToken()) {
  const lines = [t('plan.vault.line.locked', { amount: amountText(at.remaining, token) })];
  if (at.back > 0n) lines.push(t('plan.vault.line.back', { amount: amountText(at.back, token) }));
  if (at.relocked) lines.push(t('plan.vault.line.relocked'));
  return Object.freeze(lines);
}

/** Status of a row → badge of the graph node, card tone and state code (style of logic/escrow-states.js). */
const STATUS = Object.freeze({
  none: { code: null, tone: 'none' },
  locked: { code: STATE.LOCKED, tone: 'locked' },
  approved: { code: STATE.VERIFIED, tone: 'verified' },
  paid: { code: STATE.RELEASED, tone: 'released' },
  streaming: { code: STATE.LOCKED, tone: 'locked' },
  accepted: { code: STATE.VERIFIED, tone: 'verified' },
  paused: { code: STATE.REFUNDED, tone: 'refunded' },
  stopped: { code: STATE.REFUNDED, tone: 'refunded' },
  settled: { code: STATE.RELEASED, tone: 'released' },
});
export const P4_STATUS = STATUS;

/** Text of a row status ('Streaming', 'Paused by Reactive'…). */
export const statusText = (status) => t(`plan.P4.status.${status}`);

/** Trade nodes of the graph, in order of first appearance, then the suppliers of the materials. */
function tradeNodes(rows) {
  const names = [];
  for (const r of rows) if (!names.includes(r.trade)) names.push(r.trade);
  return names;
}
const tradeId = (name) => `trade-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

/**
 * Workflow graph of P4 at a replay step, in the format of logic/plan-graph.js (rendered by components/PlanGraph.jsx):
 * You, the budget vault and the Reactive relay (Lasna) on the left; one node per escrow or stream in the middle with
 * its state badge (Locked, Approved, Paid / Streaming, Paused, Stopped, Settled); the trades and the suppliers on the
 * right. Reactive pays an approved task and pauses a stream without check-in; a stopped stream sends the rest back.
 */
export function p4GraphAt(record, index) {
  const at = p4StateAt(record, index);
  const rows = at.rows;
  const last = at.last;
  const trades = tradeNodes(rows);
  const height = rows.length * PLAN_ROW - PLAN_ROW_GAP;
  const side = [
    ['you', { kind: 'dao', label: t('plan.owner'), chain: 'sepolia', role: t('plan.P4.graph.you.role'), active: last?.actor === 'you' }],
    ['vault', { kind: 'vault', label: t('plan.vault.title'), chain: 'sepolia', role: t('plan.P4.graph.vault.role'), active: at.paidOut > 0n }],
    ['reactive', { kind: 'reactive', label: t('plan.P4.graph.reactive'), chain: 'lasna', role: t('plan.P4.graph.reactive.role'), active: last?.actor === 'reactive' }],
  ];
  const widest = Math.max(...Object.keys(STATUS).filter((k) => k !== 'none').map((k) => textWidth(statusText(k), PLAN_BADGE_FONT_PX)))
    - textWidth(t('plan.graph.badge.RELEASED'), PLAN_BADGE_FONT_PX);
  const roundUp = (v) => Math.ceil(v / 10) * 10;
  const sideWidth = roundUp(Math.max(PLAN_SIDE_WIDTH, ...side.map(([, d]) => nodeWidthFor(d.kind, d.label))));
  const midWidth = roundUp(Math.max(PLAN_ESCROW_WIDTH, ...rows.map((r) => nodeWidthFor('escrow', r.stage) + Math.max(0, widest))));
  const tradeLabels = [...trades, t('plan.P4.graph.suppliers')];
  const tradeWidth = roundUp(Math.max(PLAN_SIDE_WIDTH, ...tradeLabels.map((l) => nodeWidthFor('beneficiary', l))));
  const colMid = sideWidth + PLAN_COLUMN_GAP;
  const colTrades = colMid + midWidth + PLAN_COLUMN_GAP;
  const sideStep = Math.max(PLAN_ROW, (height - PLAN_NODE_HEIGHT) / (side.length - 1));
  const sideTop = (height - ((side.length - 1) * sideStep + PLAN_NODE_HEIGHT)) / 2;
  const tradeStep = Math.max(PLAN_ROW, (height - PLAN_NODE_HEIGHT) / Math.max(1, tradeLabels.length - 1));
  const tradeTop = (height - ((tradeLabels.length - 1) * tradeStep + PLAN_NODE_HEIGHT)) / 2;

  const nodes = side.map(([id, d], i) => planNode(id, d, 0, sideTop + i * sideStep, sideWidth));
  const edges = [planEdge('you-vault', 'you', 'vault', { label: t('plan.P4.graph.edge.budget'), done: true }, { out: 'out-bottom', in: 'in-top' })];
  const now = (ev) => last !== null && ev && last.row === ev.row;

  rows.forEach((r, i) => {
    const st = STATUS[r.status];
    const started = r.status !== 'none';
    nodes.push(planNode(r.id, {
      kind: 'escrow', label: r.stage, chain: 'sepolia', role: `${r.step}. ${r.trade} · ${t(r.mode === 'task' ? 'plan.P4.real.byTask' : 'plan.P4.real.byDay')}`,
      escrowId: started ? r.ref : null, state: st.code, badge: started ? statusText(r.status) : null, here: started && now(r),
    }, colMid, i * PLAN_ROW, midWidth));
    edges.push(planEdge(`vault-${r.id}`, 'vault', r.id, { done: started, active: now(r) && (last.kind === 'lock' || last.kind === 'opened') }));
    const byReactive = ['paid', 'paused', 'settled'].includes(r.status) || (r.status === 'stopped');
    const reactiveKind = r.mode === 'task' ? 'release' : r.txs.some((x) => x.kind === 'paused') ? 'paused' : 'settled';
    edges.push(planEdge(`reactive-${r.id}`, 'reactive', r.id, {
      label: reactiveKind === 'paused' ? t('plan.P4.graph.edge.pause') : '',
      done: byReactive && r.txs.some((x) => x.actor === 'reactive'),
      active: now(r) && last.actor === 'reactive',
    }));
    const paid = r.paid > 0n;
    edges.push(planEdge(`${r.id}-${tradeId(r.trade)}`, r.id, tradeId(r.trade), { done: paid, active: paid && now(r) }));
    if (r.mode === 'stream' && r.txs.some((x) => x.kind === 'paused')) {
      edges.push(planEdge(`${r.id}-you`, r.id, 'you', { label: t('plan.P4.graph.edge.back'), done: r.back > 0n, active: r.back > 0n && now(r) }, { out: 'out-top', in: 'in-right' }));
    }
  });
  tradeLabels.forEach((name, i) => {
    const suppliers = i === tradeLabels.length - 1;
    const id = suppliers ? 'suppliers' : tradeId(name);
    const active = suppliers ? at.bought > 0n : rows.some((r) => r.trade === name && r.paid > 0n);
    nodes.push(planNode(id, {
      kind: 'beneficiary', label: name, chain: 'sepolia', role: t(suppliers ? 'plan.P4.graph.suppliers.role' : 'plan.graph.trade.role'), active,
      here: suppliers ? last?.kind === 'purchase' : false,
    }, colTrades, tradeTop + i * tradeStep, tradeWidth));
  });
  edges.push(planEdge('vault-suppliers', 'vault', 'suppliers', {
    label: t('plan.P4.graph.edge.buy'), done: at.bought > 0n, active: last?.kind === 'purchase',
  }));
  const placed = placeEdgeLabels(nodes, edges).map((e) => Object.freeze({ ...e, data: Object.freeze(e.data) }));
  return Object.freeze({ nodes: Object.freeze(nodes), edges: Object.freeze(placed) });
}

/** Stable key of the graph at a replay step (the screen rebuilds the graph only when it changes). */
export const p4GraphKey = (index) => String(index);

/** Level 2 (Steps): one row per escrow or stream, its payment mode, what was expected and what happened. */
export function p4StepsRows(record) {
  const end = p4StateAt(record, Infinity);
  return Object.freeze(end.rows.map((r) => Object.freeze({
    key: r.id, step: r.step, label: r.stage, trade: r.trade, ref: r.ref,
    mode: t(r.mode === 'task' ? 'plan.P4.real.byTask' : 'plan.P4.real.byDay'),
    outcome: statusText(r.status), tone: STATUS[r.status].tone,
  })));
}

/** Level 3 (Proof): every recorded transaction, in the order of the run, with its explorer link. */
export function p4ProofRows(record) {
  const events = p4ReplayEvents(record);
  // A direct purchase names no stage: it takes the one of the other transactions of its step.
  const stageOf = new Map(events.filter((ev) => ev.stage).map((ev) => [ev.step, ev.stage]));
  return Object.freeze(events.map((ev, i) => Object.freeze({
    key: `${i}-${ev.tx}`, step: ev.step, stage: ev.stage ?? stageOf.get(ev.step) ?? null, what: t(`plan.P4.tx.${ev.kind}`), who: ev.kind === 'purchase' ? ev.label : ev.trade,
    chain: ev.chain ?? 'sepolia', hash: ev.tx, url: ev.url,
  })));
}

/**
 * Where the replay cursor is in the transactions list of P4 (rows of p4ProofRows, one per replay event): 'now' for the
 * last event played (cursor index - 1; index 0 is the deposit), 'step' for the other transactions of its step.
 * @returns {Array<'now'|'step'|null>} aligned with rows
 */
export function p4ProofFocus(rows, cursorIndex) {
  const list = Array.isArray(rows) ? rows : [];
  const now = list[cursorIndex - 1];
  return list.map((r, i) => (!now ? null : i === cursorIndex - 1 ? 'now' : r.step === now.step ? 'step' : null));
}

/** Final summary of the run: paid to the trades, materials, back then re-locked, and what you did. */
export function p4Summary(record, token = readToken()) {
  const events = p4ReplayEvents(record);
  const end = p4StateAt(record, Infinity);
  const yours = events.filter((e) => e.actor === 'you' && e.kind !== 'purchase');
  const count = (k) => events.filter((e) => e.kind === k).length;
  return Object.freeze({
    labour: amountText(end.labour, token),
    materials: amountText(end.bought, token),
    purchases: end.purchases.length,
    back: amountText(end.back, token),
    budget: amountText(end.budget, token),
    actions: yours.length,
    approvals: count('approval') + count('accepted'),
    reactive: events.filter((e) => e.actor === 'reactive').length,
    finished: end.finished,
  });
}

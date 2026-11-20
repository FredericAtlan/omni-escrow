// Duos of phones of the 3D (audit of 18 Nov, part 7 bis, lot 4b): at the key moments of a run the same event is seen
// from both sides, the homeowner's phone on the left and the trade's on the right. Pure module (no three, no DOM):
// it builds the screens drawn by phone.js (kind 'card') and the end card, from the recorded runs only (run-data.js,
// deployments/testnet.json). node --test reads it.
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json' with { type: 'json' };
import { p4RecordOf } from '../logic/p4-real-run.js';
import { p4StateAt, p4Summary } from '../logic/p4-replay.js';
import { fromMicro } from '../logic/token-amount.js';
import { auditHref } from './cockpit-links.js';
import { approverOfRun } from './run-data.js';

/** Amount in base units → '0.30', '0.066' (two decimals, three when the third one counts). */
export function duoAmount(raw) {
  const s = fromMicro(Number(raw ?? 0), 3);
  return s.endsWith('0') ? s.slice(0, -1) : s;
}

/** Money leaving the homeowner (a lock, a payment): '−0.30', as '+0.30' marks money received. */
export const spent = (amount) => `\u2212${amount}`;

// Who signs the approvals: read from the recorded run's wallets (run-data.js approverOfRun), never assumed.
const P1_APPROVER = approverOfRun('P1');
const escrowOf = (s) => `Escrow #${s.id} · ${s.stage}`;

// ——— Pool project (P1, per task): the run steps of main.js (stage, trade, id, amount in base units, outcome, replaces). ———

/** 1 · Lock: the homeowner locks the whole budget once; the first trade sees its money reserved before the work. */
export function p1LockDuo(run, budget, approver = P1_APPROVER) {
  const first = run.find((s) => !s.replaces) ?? run[0];
  const escrows = run.filter((s) => !s.replaces).length;
  return Object.freeze({
    home: { side: 'home', big: spent(duoAmount(budget)), tone: 'ok', sub: 'test USDC locked', from: `${escrows} escrows, one per stage`,
      note: 'Released when the step is approved. Refunded by the Reactive cron if its deadline passes.', foot: 'No invoice to pay later.' },
    trade: { side: 'trade', who: first.trade, big: duoAmount(first.amount), tone: 'info', sub: 'test USDC reserved for you', from: escrowOf(first),
      note: `Nobody can take it back before the deadline. ${approver.note}`, foot: 'Paid by Reactive on approval.' },
  });
}

/** 4 · Payment: the homeowner did nothing more; the trade's wallet is credited (phone.js kind 'received'). */
export function p1PaidDuo(s, balance) {
  return Object.freeze({
    home: { side: 'home', big: spent(duoAmount(s.amount)), tone: 'ok', sub: `paid to the ${s.trade.toLowerCase()}`, from: escrowOf(s),
      note: 'Paid by Reactive. You did nothing else: Reactive saw the approval on Lasna and paid on Sepolia.' },
    trade: { kind: 'received', d: { ...s, who: s.trade, balance } },
  });
}

/** 5 · Deadline passed: the homeowner gets the money back (kind 'refund'), the trade sees why. */
export function p1RefundDuo(s, balance) {
  return Object.freeze({
    home: { kind: 'refund', d: { ...s, who: 'Homeowner', balance } },
    trade: { side: 'trade', who: s.trade, big: '↩', tone: 'warn', sub: `${duoAmount(s.amount)} test USDC go back`, from: escrowOf(s),
      note: 'Deadline passed without approval. The money goes back, as agreed at the start.', foot: 'Sent back by the Reactive cron.' },
  });
}

/** 6 · Reassignment: the homeowner locks the refunded amount again (kind 'lock'), the new trade sees it reserved. */
export function p1RelockDuo(s, approver = P1_APPROVER) {
  return Object.freeze({
    trade: { side: 'trade', who: s.trade, big: duoAmount(s.amount), tone: 'info', sub: 'test USDC reserved for you', from: escrowOf(s),
      note: `Nobody can take it back before the deadline. ${approver.note}`, foot: 'Paid by Reactive on approval.' },
  });
}

/** 7 · End: what the homeowner locked, paid and got back, and what they did after the lock. */
export function p1Summary(run) {
  const sum = (pick) => run.filter(pick).reduce((a, s) => a + Number(s.amount ?? 0), 0);
  const replaced = new Set(run.map((s) => s.replaces).filter((id) => id !== null && id !== undefined));
  return Object.freeze({
    locked: duoAmount(sum((s) => !s.replaces)),
    paid: duoAmount(sum((s) => s.outcome === 'RELEASED')),
    relocked: duoAmount(sum((s) => s.outcome === 'REFUNDED' && replaced.has(s.id))),
    paidSteps: run.filter((s) => s.outcome === 'RELEASED').length,
    refunded: run.filter((s) => s.outcome === 'REFUNDED').length,
  });
}

// ——— Kit + trades (P4, per task and continuous): the recorded run liveScenarios.P4R. ———

/** Figures of P4's recorded run used by the duos: first purchase, streams (rate, cap, retention), summary. Null without a record. */
export function p4DuoData({ deployments = TESTNET_DEPLOYMENT, scenarios = LIVE_SCENARIOS } = {}) {
  const record = p4RecordOf(deployments, scenarios);
  if (!record) return null;
  const end = p4StateAt(record, Infinity);
  const streams = (Array.isArray(record.streams) ? record.streams : []).map((s) => Object.freeze({
    label: s.beneficiaryLabel ?? s.role, id: s.streamId, step: Number(s.step), rate: s.ratePerDay, cap: s.cap,
    retention: s.retention ?? '0', retentionBps: Number(s.retentionBps ?? 0), retentionReleased: s.retentionReleased ?? '0',
    paid: s.paidToArtisan, back: s.refundedToPayer, relocked: Boolean(s.relocked), pausedByReactive: s.paused?.by === 'reactive',
  }));
  return Object.freeze({ purchase: end.purchases[0] ?? null, streams: Object.freeze(streams), summary: p4Summary(record), budget: duoAmount(record.budget) });
}

/** 1 · First direct purchase: the homeowner pays the supplier from the vault; the supplier is credited. */
export function p4PurchaseDuo(p) {
  return Object.freeze({
    home: { side: 'home', big: spent(duoAmount(p.paid ?? p.amount)), tone: 'ok', sub: 'paid to the supplier', from: p.label,
      note: 'Bought directly from the vault, on delivery. No trade in between.' },
    trade: { side: 'trade', who: 'Supplier', big: `+${duoAmount(p.paid ?? p.amount)}`, tone: 'ok', sub: 'test USDC received', from: p.label,
      note: 'Paid on delivery, from the homeowner’s vault.' },
  });
}

/** 2 and 5 · A continuous payment opens: the homeowner pays by the day up to a cap; the trade sees it reserved. */
export function p4StreamDuo(s, stage) {
  const rate = duoAmount(s.rate), cap = duoAmount(s.cap);
  return Object.freeze({
    home: { side: 'home', big: spent(`${rate}/day`), tone: 'info', sub: `up to ${cap} test USDC`, from: `Stream ${s.id} · ${stage}`,
      note: `Paying ${rate} per day, up to ${cap}, only while the ${s.label.toLowerCase()} checks in.`, foot: 'Reactive pauses it without a check-in.' },
    trade: { side: 'trade', who: s.label, big: cap, tone: 'info', sub: 'test USDC reserved for you, at most', from: `Stream ${s.id} · ${stage}`,
      note: `Up to ${cap} reserved for you · ${rate} per day, while you check in.`, foot: 'You earn by the second.' },
  });
}

/** 4 · Pause by Reactive: the trade keeps what it earned (the homeowner's side is phone.js 'paused' → 'stopped'). */
export function p4PausedTrade(s, stage) {
  return Object.freeze({
    side: 'trade', who: s.label, big: '⏸', tone: 'warn', sub: 'Paused by Reactive', from: `Stream ${s.id} · ${stage}`,
    note: `No check-in: nothing more flows. What you earned (${duoAmount(s.paid)}) is yours.`, foot: 'Nobody can take it back.',
  });
}

/** 6 · Warranty over: Reactive releases the retention held on a stream to the trade. */
export function p4RetentionDuo(s, stage) {
  const amount = duoAmount(s.retentionReleased);
  return Object.freeze({
    home: { side: 'home', big: spent(amount), tone: 'ok', sub: `warranty released to the ${s.label.toLowerCase()}`, from: `Stream ${s.id} · ${stage}`,
      note: `Warranty over: Reactive released the ${s.retentionBps / 100} % held back. You did nothing.` },
    trade: { side: 'trade', who: s.label, big: `+${amount}`, tone: 'ok', sub: 'warranty released by Reactive', from: `Stream ${s.id} · ${stage}`,
      note: `The ${s.retentionBps / 100} % held back during the warranty is yours now.` },
  });
}

// ——— End card of the animation (part 6 bis): what happened, the homeowner's summary, then the cockpit to check it. ———

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Inner HTML of the end card: P1 from its run steps, P4 from its recorded summary (p4DuoData().summary). */
export function endCardHtml(scenarioId, { run = [], p4 = null, approver = approverOfRun(scenarioId === 'P1' ? 'P1' : 'P4') } = {}) {
  let title, lead, summary;
  if (scenarioId === 'P1') {
    const s = p1Summary(run);
    title = '🎉 The pool is built.';
    lead = `Reactive paid every step and refunded the late one, with no click from the homeowner.`;
    summary = `Locked ${s.locked} · paid ${s.paid} · ${s.relocked} came back and was locked again · ${approver.apart ? 'approvals signed by Who approves, not by you' : 'your actions after the lock: approvals only'}`;
  } else {
    const s = p4?.summary;
    title = '🎉 The garden is finished.';
    lead = 'Reactive paid the tasks on approval, paused the landscaper who stopped checking in and released the warranty.';
    summary = s ? `Deposited ${p4.budget ?? s.budget} test USDC · materials ${s.materials} · labour ${s.labour} · ${s.back} came back · ${s.approvals} approvals · ${s.reactive} actions by Reactive` : '';
  }
  return `<p class="end-title">${esc(title)}</p><p class="end-lead">${esc(lead)}</p>`
    + (summary ? `<p class="end-sum"><b>Homeowner</b> · ${esc(summary)}</p>` : '')
    + '<p class="end-lead">Now check it yourself:</p>'
    + `<p class="end-cta"><a class="end-audit" data-end-audit href="${esc(auditHref(scenarioId))}">🔍 Audit this run in the cockpit →</a>`
    + '<small>homeowner · rule · trade, with every transaction</small></p>'
    + '<p class="end-cta"><button type="button" data-end-replay>↺ Replay</button> <button type="button" data-end-close>Close</button></p>';
}

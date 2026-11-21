// The recorded run of P4 on the skeleton of the pool project (17/11): one replay step per recorded transaction (the
// pause cited twice is one step), the state of each escrow and stream at the cursor, the money (the whole budget
// spent, 0.034 back then re-locked), the workflow graph in the format of logic/plan-graph.js, the Steps and Proof
// levels and the final summary; the screen is built from these parts, like the P1 screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { p4RecordOf } from '../apps/web/src/logic/p4-real-run.js';
import {
  p4GraphAt, p4Narration, p4ProofRows, p4ReplayEvents, p4Rows, p4StateAt, p4StepsRows, p4Summary, p4VaultLines, P4_GRAPH_HEIGHT,
} from '../apps/web/src/logic/p4-replay.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const DEPLOYMENT = JSON.parse(read('deployments', 'testnet.json'));
const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));
const RECORD = p4RecordOf(DEPLOYMENT, CONFIG);

test('replay: one step per recorded transaction, in the order of the run, the double-cited pause once', () => {
  const events = p4ReplayEvents(RECORD);
  // v3 run (20/11): the second landscaper's stream has no retention, its acceptance settles it in the same transaction.
  assert.equal(events.length, 35);
  assert.equal(new Set(events.map((e) => e.tx)).size, events.length, 'no transaction twice');
  for (let i = 1; i < events.length; i += 1) assert.ok(events[i].step >= events[i - 1].step, 'steps in order');
  assert.deepEqual(events.slice(0, 3).map((e) => e.kind), ['opened', 'accepted', 'settled']);
  assert.deepEqual(events.filter((e) => e.step === 2).map((e) => e.kind), ['purchase', 'purchase', 'lock', 'approval', 'release']);
  assert.deepEqual(events.filter((e) => e.step === 8).map((e) => e.kind), ['purchase', 'opened', 'checked-in', 'paused', 'stopped', 'opened', 'accepted']);
  const settledByAccept = events.filter((e) => e.step === 8).at(-1);
  assert.equal(settledByAccept.settles, true, 'the acceptance settles the stream');
  assert.equal(settledByAccept.actor, 'you', 'never claimed as a Reactive callback');
  assert.equal(events.find((e) => e.kind === 'paused').actor, 'reactive');
  assert.equal(events.filter((e) => e.kind === 'purchase').length, 8);
  for (const e of events) assert.match(e.url, /^https:\/\/sepolia\.etherscan\.io\/tx\/0x[0-9a-f]{64}$/);
});

test('state at the cursor: before anything, at the pause, and at the end (whole budget spent, 0.034 back then re-locked)', () => {
  const start = p4StateAt(RECORD, -1);
  assert.equal(start.last, null);
  assert.equal(start.remaining, 1000000n);
  assert.ok(start.rows.every((r) => r.status === 'none'));
  const events = p4ReplayEvents(RECORD);
  const pause = p4StateAt(RECORD, events.findIndex((e) => e.kind === 'paused'));
  assert.equal(pause.rows.find((r) => r.id === 'stream-2').status, 'paused');
  assert.equal(pause.rows.find((r) => r.id === 'stream-3').status, 'none');
  const end = p4StateAt(RECORD, Infinity);
  assert.equal(end.finished, true);
  assert.deepEqual(end.rows.map((r) => `${r.id}=${r.status}`), [
    'stream-1=settled', 'escrow-46=paid', 'escrow-47=paid', 'escrow-48=paid', 'escrow-49=paid', 'escrow-50=paid',
    'escrow-51=paid', 'stream-2=stopped', 'stream-3=settled',
  ]);
  assert.equal(end.remaining, 0n);
  assert.equal(end.labour, 550000n);
  assert.equal(end.bought, 450000n);
  assert.equal(end.back, 34000n);
  assert.equal(end.relocked, true);
  assert.equal(end.labour + end.bought, end.budget);
  const lines = p4VaultLines(end, { symbol: 'USDC', decimals: 6 });
  assert.equal(lines.length, 3, 'still locked, back to you, re-locked');
  // at the stop, the 0.034 back to the homeowner is no longer 'still locked'; the re-lock puts it back.
  const stopAt = events.findIndex((e) => e.kind === 'stopped');
  const stop = p4StateAt(RECORD, stopAt);
  assert.equal(stop.back, 34000n);
  assert.equal(stop.remaining, stop.budget - stop.paidOut - stop.back);
  const relockAt = events.findIndex((e, i) => i > stopAt && e.kind === 'opened' && e.relocked);
  assert.ok(relockAt > stopAt, 'the refund is re-locked after the stop');
  assert.equal(p4StateAt(RECORD, relockAt).remaining, p4StateAt(RECORD, relockAt).budget - p4StateAt(RECORD, relockAt).paidOut);
  for (let i = -1; i < events.length; i += 1) {
    const st = p4StateAt(RECORD, i);
    assert.ok(st.remaining + st.paidOut <= st.budget, `step ${i}: never more than the budget accounted for`);
  }
  assert.equal(p4Rows(RECORD).length, 9);
});

test('narration: one sentence per kind, trades in lower case, the re-locked stream told as such', () => {
  const events = p4ReplayEvents(RECORD);
  const token = { symbol: 'USDC', decimals: 6 };
  assert.match(p4Narration(null, token, 1000000n), /^Budget of 1 test USDC ready/);
  assert.equal(p4Narration(events.find((e) => e.kind === 'paused'), token), 'No check-in: Reactive pauses the stream of the landscaper, nothing more flows.');
  assert.equal(p4Narration(events.find((e) => e.kind === 'stopped'), token), 'You stop that stream: the landscaper keeps 0.066 test USDC, 0.034 test USDC comes back to you.');
  assert.match(p4Narration(events.findLast((e) => e.kind === 'opened'), token), /re-lock the rest in a new stream for the second landscaper/);
  for (const e of events) assert.doesNotMatch(p4Narration(e, token), /\{|undefined/);
});

test('graph: You, vault and Reactive relay; nine escrows and streams; the trades and the suppliers; the pause and the way back', () => {
  const g = p4GraphAt(RECORD, Infinity);
  const ids = g.nodes.map((n) => n.id);
  for (const id of ['you', 'vault', 'reactive', 'suppliers', 'stream-1', 'escrow-46', 'escrow-51', 'stream-2', 'stream-3']) assert.ok(ids.includes(id), id);
  assert.equal(g.nodes.filter((n) => n.data.kind === 'beneficiary').length, 9, 'eight trades and the suppliers');
  const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.equal(byId['stream-2'].data.badge, 'Stopped');
  assert.equal(byId['stream-2'].data.state, STATE.REFUNDED);
  assert.equal(byId['escrow-46'].data.badge, 'Paid');
  assert.equal(byId['escrow-46'].data.state, STATE.RELEASED);
  const edge = (id) => g.edges.find((e) => e.id === id);
  assert.equal(edge('reactive-stream-2').data.label, 'pause');
  assert.equal(edge('stream-2-you').data.label, 'back');
  assert.equal(edge('stream-2-you').data.done, true);
  assert.equal(edge('vault-suppliers').data.done, true);
  const start = p4GraphAt(RECORD, -1);
  assert.ok(start.nodes.filter((n) => n.data.kind === 'escrow').every((n) => n.data.badge === null), 'nothing started');
  assert.equal(P4_GRAPH_HEIGHT > 360, true, 'taller panel than P1 (nine rows)');
  for (const n of g.nodes) assert.doesNotMatch(`${n.data.label} ${n.data.role}`, /0x[0-9a-fA-F]{40}/, 'no address on screen');
});

test('levels and summary: nine rows with their payment mode, 35 proofs (one per transaction of the v3 run), labour 0.55 and materials 0.45', () => {
  const steps = p4StepsRows(RECORD);
  assert.equal(steps.length, 9);
  assert.deepEqual(steps.map((r) => r.mode).filter((m) => m === 'Continuous').length, 3);
  const proofs = p4ProofRows(RECORD);
  assert.equal(proofs.length, 35);
  assert.ok(proofs.every((r) => r.url));
  const sum = p4Summary(RECORD, { symbol: 'USDC', decimals: 6 });
  assert.equal(sum.labour, '0.55 test USDC');
  assert.equal(sum.materials, '0.45 test USDC');
  assert.equal(sum.purchases, 8);
  assert.equal(sum.back, '0.034 test USDC');
  assert.equal(sum.finished, true);
});

test('screen: the P4 recorded run uses the parts of the P1 screen (vault, replay, graph, levels, cards, summary)', () => {
  const screen = read('apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx');
  const recorded = screen.slice(screen.indexOf('export function StreamPlanRecorded'), screen.indexOf('export default'));
  for (const part of ['<BudgetVault ', '<ReplayControls ', '<PlanGraph graph={graph} height={P4_GRAPH_HEIGHT}', 'plan-levels', 'className="plan-cards is-p4"', 'plan-summary', 'plan-story']) {
    assert.ok(recorded.includes(part), part);
  }
  assert.match(recorded, /type: 'seek', index: p4CursorForStep\(events, initialStep\) \?\? count - 1/, 'opens on the last transaction, like the Real run of P1, or on the step named by the 3D page');
  assert.doesNotMatch(recorded, /Simulated|plan\.P4\.badge'/);
  // A level panel spans the column (the .panel rule of the scenario page would otherwise open a second column).
  assert.match(read('apps', 'web', 'src', 'plan.css'), /\.plan-main > \.plan-level \{ grid-area: auto; \}/);
  assert.match(read('apps', 'web', 'src', 'plan.css'), /\.plan-cards, \.plan-cards\.is-p4 \{ grid-template-columns: minmax\(0, 1fr\); \}/, 'one card per row on phones');
});

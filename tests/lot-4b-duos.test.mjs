// Lot 4b (audit of 18 Nov, parts 6 bis and 7 bis): in the 3D, the key moments are seen from both sides (a duo of
// phones, homeowner left, trade right), a bubble above the trade while it waits or earns, light pills on the steps of
// the Plan panel, a lighter panel while the 3D plays, and an end card with the homeowner's summary and the cockpit.
// Every figure comes from the recorded runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { poolRun } from '../apps/web/src/pool3d/run-data.js';
import {
  duoAmount, endCardHtml, p1LockDuo, p1PaidDuo, p1RefundDuo, p1RelockDuo, p1Summary, p4DuoData, p4PausedTrade,
  p4PurchaseDuo, p4RetentionDuo, p4StreamDuo,
} from '../apps/web/src/pool3d/duos.js';
import { planRows, renderPlanPanel, stepPills } from '../apps/web/src/pool3d/plan-panel.js';
import { parseRoute } from '../apps/web/src/logic/routes.js';

const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');
// The run steps as main.js hands them to the replay.
const RUN = poolRun.map((s) => ({ ...s, stage: s.title, trade: s.trade ?? '', amount: Number(s.amountRaw ?? 0) }));
const BUDGET = RUN.filter((s) => !s.replaces).reduce((a, s) => a + s.amount, 0);

test('amounts: two decimals, three when the third one counts', () => {
  assert.equal(duoAmount(300000), '0.30');
  assert.equal(duoAmount(66000), '0.066');
  assert.equal(duoAmount(100000), '0.10');
  assert.equal(duoAmount(10000), '0.01');
});

test('P1 duos: lock, payment, deadline refund and reassignment, each seen by the homeowner and by the trade', () => {
  const lock = p1LockDuo(RUN, BUDGET);
  assert.equal(lock.home.side, 'home');
  // 20/11: money leaving the homeowner carries a minus sign, as money received carries a plus.
  assert.equal(lock.home.big, '\u22121.00');
  assert.equal(lock.trade.side, 'trade');
  assert.equal(lock.trade.who, RUN[0].trade);
  assert.equal(lock.trade.big, duoAmount(RUN[0].amount));
  assert.match(lock.trade.sub, /reserved for you/);
  assert.match(lock.trade.note, /Nobody can take it back before the deadline\. Who approves:/);

  const paidStep = RUN.find((s) => s.outcome === 'RELEASED');
  const paid = p1PaidDuo(paidStep, paidStep.amount);
  assert.match(paid.home.note, /Paid by Reactive\. You did nothing else/);
  assert.equal(paid.trade.kind, 'received', 'the trade keeps its wallet screen');
  assert.equal(paid.trade.d.balance, paidStep.amount);

  const late = RUN.find((s) => s.outcome === 'REFUNDED');
  const refund = p1RefundDuo(late, late.amount);
  assert.equal(refund.home.kind, 'refund');
  assert.equal(refund.trade.who, late.trade);
  assert.equal(refund.trade.note, 'Deadline passed without approval. The money goes back, as agreed at the start.');

  const relocked = RUN.find((s) => s.replaces);
  const relock = p1RelockDuo(relocked);
  assert.equal(relock.trade.who, 'New heating installer');
  assert.equal(relock.trade.big, '0.15');
  assert.match(relock.trade.sub, /reserved for you/);
});

test('P1 end: the homeowner summary is read from the run (locked 1.00, paid 1.00, 0.15 came back and was locked again)', () => {
  assert.deepEqual({ ...p1Summary(RUN) }, { locked: '1.00', paid: '1.00', relocked: '0.15', paidSteps: 5, refunded: 1 });
  const html = endCardHtml('P1', { run: RUN });
  assert.match(html, /🎉 The pool is built\./);
  assert.match(html, /Reactive paid every step and refunded the late one/);
  // The recorded run has its own approver wallet (liveScenarios.P1R.wallets.approver): the approvals are not the homeowner's.
  assert.match(html, /Locked 1\.00 · paid 1\.00 · 0\.15 came back and was locked again · approvals signed by Who approves, not by you/);
  const homeSigned = endCardHtml('P1', { run: RUN, approver: { apart: false } });
  assert.match(homeSigned, /your actions after the lock: approvals only/);
  const href = /<a class="end-audit" data-end-audit href="\.\/index\.html(#[^"]+)">🔍 Audit this run in the cockpit →<\/a>/.exec(html);
  assert.ok(href, 'the invitation to the cockpit');
  const route = parseRoute(href[1].replace(/&amp;/g, '&'));
  assert.equal(route.id, 'P1');
  assert.equal(route.mode, 'live');
  assert.equal(route.audit, true);
  assert.match(html, /data-end-replay>↺ Replay</);
});

test('P4 duos: first purchase, streams opened, pause by Reactive and warranty released, from liveScenarios.P4R', () => {
  const d = p4DuoData();
  assert.ok(d, 'P4 has a recorded run');
  const buy = p4PurchaseDuo(d.purchase);
  assert.equal(buy.trade.who, 'Supplier');
  assert.equal(buy.trade.big, '+0.12');
  assert.equal(buy.home.from, d.purchase.label);

  const [crew, landscaper, second] = d.streams;
  const open = p4StreamDuo(landscaper, 'Coping, paving & garden');
  assert.equal(open.home.note, 'Paying 0.033 per day, up to 0.10, only while the landscaper checks in.');
  assert.match(open.trade.note, /^Up to 0\.10 reserved for you · 0\.033 per day/);
  assert.equal(p4StreamDuo(second, 'Coping, paving & garden').trade.big, '0.034', 'the second landscaper: up to 0.034');

  const paused = p4PausedTrade(landscaper, 'Coping, paving & garden');
  assert.equal(paused.sub, 'Paused by Reactive');
  assert.match(paused.note, /What you earned \(0\.066\) is yours\./);

  const warranty = p4RetentionDuo(crew, 'Setting out & excavation');
  assert.equal(warranty.trade.big, '+0.01');
  assert.equal(warranty.trade.sub, 'warranty released by Reactive');
  assert.match(warranty.home.note, /10 % held back/);

  const html = endCardHtml('P4', { p4: d });
  assert.match(html, /🎉 The garden is finished\./);
  assert.match(html, /Deposited 1\.00 test USDC · materials 0\.45 test USDC · labour 0\.55 test USDC · 0\.034 test USDC came back/);
  assert.match(html, /#\/scenario\/P4\/real-run\?audit=1/);
});

test('the 3D replay shows the duos, the bubbles and the end card (phone.js card screen, second phone)', () => {
  const replay = src('src', 'pool3d', 'replay.js');
  assert.match(replay, /const \{ phone: phone2, drawPhone: drawPhone2 \} = createPhone\(world, duos\.duoAmount\);/);
  for (const re of [/duos\.p1LockDuo\(RUN, budget\)/, /duos\.p1PaidDuo\(s, wallets\[s\.trade\]\)/, /duos\.p1RefundDuo\(s, wallets\.Homeowner\)/,
    /duos\.p1RelockDuo\(s\)/, /duos\.p4PurchaseDuo\(p4Duo\.purchase\)/, /duos\.p4StreamDuo\(rs, step\.title\)/,
    /duos\.p4PausedTrade\(rs, step\.title\)/, /duos\.p4RetentionDuo\(rs, step\.title\)/]) assert.match(replay, re);
  assert.match(replay, /'⏳ Waiting for approval · money locked'/, 'P1 bubble above the trade');
  assert.match(replay, /endCard\('P1'\)/);
  assert.match(replay, /endCard\('P4'\)/);
  assert.match(src('src', 'pool3d', 'phone.js'), /if \(kind === 'card'\) \{ drawCard\(/);
  assert.match(src('src', 'pool3d', 'streams-3d.js'), /'✓ checked in today'/, 'P4 bubble: earned and checked in');
  assert.match(src('pool-3d.html'), /<section id="endcard" role="dialog" aria-label="End of the run" hidden><\/section>/);
});

test('Plan panel of the 3D: light pills on the steps, no proof list while the 3D plays', () => {
  const p1 = planRows('P1').filter((r) => r.kind === 'step');
  for (const r of p1) assert.deepEqual([...stepPills(r)], ['🔒 escrow', '⚡ Reactive']);
  const p4 = planRows('P4').filter((r) => r.kind === 'step');
  assert.deepEqual([...stepPills(p4.find((r) => r.index === 1))], ['⏱ stream', '⚡ Reactive']);
  assert.deepEqual([...stepPills(p4.find((r) => r.index === 2))], ['🔒 escrow', '⚡ Reactive']);
  assert.deepEqual([...stepPills(planRows('P1').find((r) => r.kind === 'vault'))], []);
  for (const id of ['P1', 'P4']) {
    const playing = renderPlanPanel(id, { mode: { open: true, readOnly: true, activeIndex: 2 } });
    assert.match(playing, /<span class="pp-pill">⚡ Reactive<\/span>/);
    assert.doesNotMatch(playing, /<h3>Proofs<\/h3>/, `${id}: no proof list while it plays`);
    assert.match(playing, /class="audit-open pp-cta-link"/, `${id}: the cockpit's audit of the step instead`);
    assert.match(renderPlanPanel(id), /<h3>Proofs<\/h3>/, `${id}: planning keeps the list`);
  }
});

test('P4 pause narration: the recorded run says what the landscaper keeps from the record (0.066), like both phones', async () => {
  const { pauseKeptText } = await import('../apps/web/src/pool3d/streams-3d.js');
  const { p4Run } = await import('../apps/web/src/pool3d/run-data.js');
  assert.equal(pauseKeptText({ n: 8, paid: 41200 }), '0.066');
  assert.equal(pauseKeptText({ n: 8, paid: 41200 }, { ...p4Run, simulated: true }), '0.0412', 'the simulation keeps its own figure');
  assert.match(src('src', 'pool3d', 'streams-3d.js'), /the landscaper keeps the \$\{pauseKeptText\(paused\)\}/);
});

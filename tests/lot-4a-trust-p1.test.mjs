// Lot 4a (audit of 18 Nov, part 7 ter), pool project: the cockpit screen in three columns, homeowner · rule applied by
// Reactive · one trade at a time. Figures read from the recorded run (P1R), never typed; the wallets from the record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { planEscrows, planView } from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { entryState, ruleOf, stepAtCursor, tradeAtCursor, tradeLedger, walletLinks } from '../apps/web/src/logic/trust-view.js';
import { t } from '../apps/web/src/copy/en.js';
import { importComponent, render } from './render-jsx.mjs';
import { AT, DEPLOYMENT, IDS, liveEvents, RUN, STAGES } from './cockpit-p1r-helpers.mjs';

const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', 'src', ...p), 'utf8');
const viewAt = async (at) => planView(PLAN_P1, planEscrows(await liveEvents(), IDS, { until: at, stages: STAGES }), at);

test('trades of the run: one per wallet that was owed money, refunds excluded from what is reserved', async () => {
  const ledger = tradeLedger(await viewAt(AT.end));
  assert.deepEqual(ledger.map((x) => [x.label, x.state, x.steps]), [
    ['Pool builder', 'paid', 3], ['Excavation crew', 'paid', 1], ['Heating installer', 'back', 1], ['New heating installer', 'paid', 1],
  ]);
  const stage = (id) => RUN.stages.find((s) => String(s.escrowId) === id);
  const pool = ledger[0];
  assert.equal(pool.paid, pool.entries.reduce((a, e) => a + BigInt(stage(e.escrowId).amount), 0n), 'Pool builder total from the record');
  assert.equal(ledger[2].reserved, 0n, 'the refunded heating installer keeps nothing');
  assert.equal(ledger[2].entries[0].escrowId, '217');
  assert.equal(ledger[3].entries[0].escrowId, '219');
});

test('the cursor chooses the trade and the step; the rule of each step says what Reactive did', async () => {
  const view = await viewAt(AT.end);
  assert.equal(tradeAtCursor(view, { escrowId: '215', event: 'FundsReleased' }), 'excavation-crew');
  assert.equal(tradeAtCursor(view, { escrowId: 219 }), 'new-heating-installer');
  assert.equal(stepAtCursor(view, { escrowId: '217' }), 4);
  assert.equal(tradeAtCursor(view, null), null);
  assert.deepEqual(view.steps.map(ruleOf), ['paid', 'paid', 'paid', 'refundedThenPaid', 'paid']);
  const before = await viewAt(AT.afterRefund);
  assert.equal(ruleOf(before.steps[3]), 'refunded');
  assert.deepEqual(['PAID', 'REFUNDED', 'LOCKED', 'APPROVED', null].map(entryState), ['paid', 'back', 'locked', 'locked', 'none']);
});

test('wallet links come from the record: Homeowner, Who approves and each trade', () => {
  const w = walletLinks(DEPLOYMENT, 'P1');
  for (const role of ['Homeowner', 'Who approves', 'Pool builder', 'Excavation crew', 'Heating installer', 'New heating installer']) {
    assert.ok(w.get(role)?.url.startsWith('https://sepolia.etherscan.io/address/'), role);
  }
  assert.equal(w.get('Who approves').address.toLowerCase(), RUN.wallets.approver.toLowerCase());
  assert.equal(walletLinks({}, 'P1').size, 0, 'no record, no link');
});

test('the columns render the homeowner figures and the chosen trade, with its Etherscan link in Real run', async () => {
  const view = await viewAt(AT.end);
  await importComponent('components/BudgetVault.jsx'); // registers the JSX loader
  const { HomeownerColumn, TradeColumn } = await import(new URL('../apps/web/src/components/TrustColumns.jsx', import.meta.url).href);
  const wallets = walletLinks(DEPLOYMENT, 'P1');
  const home = render(HomeownerColumn, { view, live: true, wallets });
  for (const k of ['trust.home.locked', 'trust.home.paid', 'trust.home.back', 'trust.home.protect']) assert.ok(home.includes(t(k)), k);
  assert.ok(home.includes(t('trust.home.relocked', { trade: 'New heating installer' })));
  assert.equal((home.match(/class="trust-check"/g) || []).length, 2, 'Homeowner and Who approves');
  const trade = render(TradeColumn, { ledger: tradeLedger(view), selected: 'pool-builder', onSelect: () => {}, live: true, wallets });
  assert.match(trade, /aria-pressed="true"[^>]*>Pool builder/);
  assert.ok(trade.includes(wallets.get('Pool builder').url));
  assert.ok(trade.includes(t('trust.trade.protect')));
  const sim = render(TradeColumn, { ledger: tradeLedger(view), selected: null, onSelect: () => {}, live: false, wallets: new Map() });
  assert.ok(!sim.includes('trust-check'), 'no wallet link in Simulate');
});

test('P1 screen: three columns, phone tabs opened on the rule, cards carry the rule and the focus', () => {
  const screen = src('components', 'PlanScreen.jsx');
  assert.match(screen, /<HomeownerColumn view=\{view\}/);
  assert.match(screen, /<TradeColumn ledger=\{ledger\}/);
  assert.match(screen, /className="trust-col is-rule plan-main"/);
  assert.match(screen, /useState\('rule'\)/);
  assert.match(screen, /rule=\{ruleOf\(s\)\} focus=\{nowStep === i \+ 1 \? 'now'/);
  assert.match(screen, /setPinnedTrade\(null\)/, 'Play gives the trade back to the cursor');
  // Fred's feedback (18/11): the scenario must stay readable. The story band (cursor + sentence of the moment) is on
  // top and sticky, the middle column holds only the steps, the schedule and the graph go below, full width.
  const band = screen.slice(screen.indexOf('<div className="trust-band"'), screen.indexOf('<div className="plan-body plan-trust"'));
  assert.match(band, /<ReplayControls/);
  assert.match(band, /<p className="trust-story" aria-hidden="true">\{story\}<\/p>/);
  const rule = screen.slice(screen.indexOf('className="trust-col is-rule plan-main"'), screen.indexOf('<TradeColumn'));
  assert.ok(rule.includes('<ol className="plan-cards">') && !rule.includes('<PlanTimeline') && !rule.includes('<PlanGraph'), 'only the steps in the middle');
  const details = screen.slice(screen.indexOf('<section className="plan-details"'));
  for (const c of ['plan-levels', '<PlanTimeline', '<PlanGraph graph={graph} />', '<PlanProofLevel']) assert.ok(details.includes(c), c);
  const css = src('plan.css');
  assert.match(css, /\.plan-body\.plan-trust \{ grid-template-columns: minmax\(0, 3fr\) minmax\(0, 4fr\) minmax\(0, 3fr\)/);
  assert.match(css, /\.trust-band \{ position: sticky; top: 0;/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.plan-trust\[data-pane="rule"\] > :not\(\.is-rule\)/);
  assert.match(src('components', 'PlanStepCard.jsx'), /t\(`trust\.rule\.\$\{rule\}`\)/);
  // Imposed words: Homeowner, Trade, Who approves; never DAO, beneficiary or signer.
  const copy = src('copy', 'en.js').split('\n').filter((l) => l.includes("'trust.")).join('\n');
  assert.doesNotMatch(copy, /\bDAO\b|beneficiary|signer/i);
});

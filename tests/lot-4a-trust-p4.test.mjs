// Lot 4a (audit of 18 Nov, part 7 ter), kit + trades: the same three columns as the pool project, read from the replay
// state of the recorded run P4R: continuous payments, the pause by Reactive, the warranty retention, direct purchases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { p4ReplayEvents, p4StateAt } from '../apps/web/src/logic/p4-replay.js';
import { p4EntryState, p4RuleOf, p4TradeAtCursor, p4TradeLedger, walletLinks } from '../apps/web/src/logic/trust-view.js';
import { t } from '../apps/web/src/copy/en.js';
import { importComponent, render } from './render-jsx.mjs';

const DEPLOYMENT = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
const RECORD = DEPLOYMENT.liveScenarios.P4R;
const EVENTS = p4ReplayEvents(RECORD);
const at = (kind, trade) => p4StateAt(RECORD, EVENTS.findIndex((e) => e.kind === kind && (!trade || e.trade === trade)));
const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', 'src', ...p), 'utf8');
const byLabel = (ledger, label) => ledger.find((x) => x.label === label);

test('end of the run: every trade and the supplier, with what each was paid, read from the record', () => {
  const end = p4StateAt(RECORD, EVENTS.length - 1);
  const ledger = p4TradeLedger(end, RECORD);
  assert.deepEqual(ledger.map((x) => x.label), ['Excavation crew', 'Mason', 'Plumber', 'Electrician', 'Liner fitter', 'Installer', 'Landscaper', 'Second landscaper', 'Supplier']);
  const stream = (label) => RECORD.streams.find((s) => s.beneficiaryLabel === label);
  assert.equal(byLabel(ledger, 'Landscaper').state, 'stopped');
  assert.equal(byLabel(ledger, 'Landscaper').paid, BigInt(stream('Landscaper').paidToArtisan));
  assert.equal(byLabel(ledger, 'Landscaper').entries[0].back, BigInt(stream('Landscaper').refundedToPayer));
  const ex = byLabel(ledger, 'Excavation crew').entries[0];
  assert.deepEqual({ ...ex.retention, amount: String(ex.retention.amount) }, { amount: stream('Excavation crew').retentionReleased, bps: stream('Excavation crew').retentionBps });
  const supplier = byLabel(ledger, 'Supplier');
  assert.equal(supplier.mode, 'buy');
  assert.equal(supplier.entries.length, RECORD.purchases.length);
  assert.equal(supplier.paid, RECORD.purchases.reduce((a, p) => a + BigInt(p.amount), 0n));
  assert.equal(byLabel(ledger, 'Mason').steps, 2);
});

test('the pause by Reactive: the landscaper is paused, its rule says so, the trade follows the cursor', () => {
  const paused = at('paused', 'Landscaper');
  assert.equal(p4TradeAtCursor(paused), 'Landscaper');
  assert.equal(byLabel(p4TradeLedger(paused, RECORD), 'Landscaper').state, 'paused');
  const row = paused.rows.find((r) => r.trade === 'Landscaper');
  assert.equal(p4RuleOf(row), 'paused');
  assert.equal(p4TradeAtCursor(at('purchase')), 'Supplier');
  assert.equal(p4TradeAtCursor(p4StateAt(RECORD, -1)), null, 'deposit: no trade yet');
  assert.deepEqual(['paid', 'settled', 'streaming', 'accepted', 'paused', 'stopped', 'locked', 'none'].map(p4EntryState),
    ['paid', 'paid', 'streaming', 'streaming', 'paused', 'stopped', 'locked', 'none']);
  const end = p4StateAt(RECORD, EVENTS.length - 1);
  assert.equal(p4RuleOf(end.rows[0], { retention: true }), 'streamSettledRetention');
  assert.equal(p4RuleOf(end.rows[1]), 'paid');
});

test('the trade column: stream rate and cap, the stopped split, nothing claimed as paid while a stream runs', async () => {
  await importComponent('components/BudgetVault.jsx'); // registers the JSX loader
  const { TradeColumn } = await import(new URL('../apps/web/src/components/TrustColumns.jsx', import.meta.url).href);
  const wallets = walletLinks(DEPLOYMENT, 'P4');
  const end = p4StateAt(RECORD, EVENTS.length - 1);
  const html = render(TradeColumn, { ledger: p4TradeLedger(end, RECORD), selected: 'Landscaper', onSelect: () => {}, live: true, wallets });
  assert.ok(html.includes(t('trust.trade.protectStream')));
  assert.ok(html.includes(wallets.get('Landscaper').url));
  assert.match(html, /earned and paid · .* back to the homeowner/);
  const paused = at('paused', 'Landscaper');
  const mid = render(TradeColumn, { ledger: p4TradeLedger(paused, RECORD), selected: 'Landscaper', onSelect: () => {}, live: true, wallets });
  assert.ok(mid.includes(t('trust.trade.paidLater')));
  const buy = render(TradeColumn, { ledger: p4TradeLedger(end, RECORD), selected: 'Supplier', onSelect: () => {}, live: true, wallets });
  assert.ok(buy.includes(t('trust.trade.protectBuy')) && buy.includes(wallets.get('Supplier').url));
});

test('P4 screen: band on top, three columns, details below; the existing parts are kept', () => {
  const screen = src('components', 'StreamPlanScreen.jsx');
  const band = screen.slice(screen.indexOf('<div className="trust-band"'), screen.indexOf('<div className="plan-body plan-trust"'));
  assert.match(band, /<ReplayControls /);
  assert.match(band, /className="trust-story"/);
  assert.match(screen, /<HomeownerColumn live wallets=\{wallets\} actionsKey="trust\.home\.actionsP4"/);
  assert.match(screen, /<TradeColumn ledger=\{ledger\} selected=\{shownTrade\}/);
  assert.match(screen, /rule=\{p4RuleOf\(r, \{ retention: excavationRetention\.has\(r\.trade\) \}\)\}/);
  const details = screen.slice(screen.indexOf('<section className="plan-details"'));
  for (const c of ['plan-levels', '<PlanGraph graph={graph} height={P4_GRAPH_HEIGHT}', 'ref={proofList}']) assert.ok(details.includes(c), c);
  assert.match(screen, /useFollowNowCard\(nowRow, cursor\.playing\)/);
  assert.match(src('components', 'PlanScreen.jsx'), /useFollowNowCard\(nowStep, cursor\.playing\)/);
  assert.match(src('plan.css'), /\.plan-trust \.plan-card \{ scroll-margin-top: var\(--trust-band-h/);
  const copy = src('copy', 'en.js').split('\n').filter((l) => l.includes("'trust.")).join('\n');
  assert.doesNotMatch(copy, /\bDAO\b|beneficiary|signer/i);
});

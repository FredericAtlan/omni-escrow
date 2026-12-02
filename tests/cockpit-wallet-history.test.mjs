// 'Your wallet' runs kept for the visit (logic/wallet-history.js) and their audit (logic/wallet-run-audit.js): back on a
// scenario already played, the runs are listed (no new run starts by itself), each one can be read again, audited and
// downloaded as JSON under a clear name; every new run is added to the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import {
  createWalletHistory, HISTORY_KEY, MAX_RUNS_PER_SCENARIO, parseHistory, runFileName, runLabel, runOutcome, runPlanName, runRecord, runsOf, upsertRun,
} from '../apps/web/src/logic/wallet-history.js';
import { walletRunAudit } from '../apps/web/src/logic/wallet-run-audit.js';
import { deploymentRegistries, walletStacks } from '../apps/web/src/logic/deployment-registry.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
// The map the app gives the audit (hooks/stack-contracts.js WALLET_DEPLOYMENTS): main = v2 main registry (the archive
// once testnet.json is v3, phase 2), E1, E4, and v3 when deployed. Each run is audited on its own deployment.
const ARCHIVED_V2 = existsSync(join(ROOT, 'deployments', 'archive', 'testnet-v2.json')) ? json('deployments', 'archive', 'testnet-v2.json') : null;
const STACKS = walletStacks(deploymentRegistries({
  live: json('deployments', 'testnet.json'), archivedV2: ARCHIVED_V2, e1: json('deployments', 'testnet-outage.json'), e4: json('deployments', 'testnet-dry.json'),
}));
const h = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const ME = '0x00000000000000000000000000000000000a11ce';
const ev = (name, escrowId, n, time, args = {}) => ({ id: `${h(n)}-${name}-${escrowId}`, name, contract: 'DAOEscrow', chain: 'sepolia', escrowId, txHash: h(n), blockTimestamp: time, args });

const S2_EVENTS = [
  ev('FundsLocked', '232', 1, 1795035876, { dao: ME, beneficiary: ME, amount: '1000000' }),
  ev('FundsRefunded', '232', 2, 1795035924, { dao: ME, amount: '1000000' }),
  ev('FundsLocked', '999', 3, 1795035876, { amount: '5' }),
];
const s2 = (extra = {}) => runRecord({
  scenarioId: 'S2', account: ME, escrowIds: ['232'], txs: [{ label: 'approve', hash: h(10) }, { label: 'lock', hash: h(1) }],
  events: S2_EVENTS, now: 1795035870, ...extra,
});

test('a run keeps public facts only: its escrows, the visitor\'s transactions, the events of ITS escrows', () => {
  const r = s2({ attempts: [], signature: '0xdead', proofSecret: 'x' });
  assert.equal(r.key, 'S2:232');
  assert.deepEqual([...r.escrowIds], ['232']);
  assert.deepEqual(r.events.map((e) => e.name), ['FundsLocked', 'FundsRefunded'], 'events of other escrows are dropped');
  assert.equal(r.outcome, 'refunded');
  assert.equal(r.startedAt, 1795035876);
  assert.equal(r.endedAt, 1795035924);
  assert.equal(r.account, ME);
  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /signature|proofSecret|0xdead|privateKey/i);
  assert.equal(runRecord({ scenarioId: 'S2', escrowIds: [] }), null);
  assert.equal(runRecord({ scenarioId: '', escrowIds: ['1'] }), null);
  assert.equal(runRecord({ scenarioId: 'S2', escrowIds: ['1'], account: 'not-an-address' }).account, null);
});

test('outcome of a run, from its events', () => {
  assert.equal(runOutcome([{ name: 'FundsReleased' }]), 'paid');
  assert.equal(runOutcome([{ name: 'FundsReleased' }, { name: 'FallbackClaimed' }]), 'fallback');
  assert.equal(runOutcome([{ name: 'FundsRefunded' }]), 'refunded');
  assert.equal(runOutcome([{ name: 'FundsLocked' }], [{ step: 'S3.forged', reason: 'InvalidSignature' }]), 'rejected');
  assert.equal(runOutcome([{ name: 'FundsLocked' }], [{ step: 'S4.oldDeadline', checkpoint: true }]), 'locked');
});

test('runs are numbered per scenario, updated in place, capped, the latest first', () => {
  let runs = upsertRun([], s2());
  runs = upsertRun(runs, runRecord({ scenarioId: 'S2', escrowIds: ['233'], events: [], now: 1795035948 }));
  runs = upsertRun(runs, runRecord({ scenarioId: 'S1', escrowIds: ['231'], events: [], now: 1795035660 }));
  assert.deepEqual(runsOf(runs, 'S2').map((r) => [r.n, r.key]), [[2, 'S2:233'], [1, 'S2:232']]);
  assert.deepEqual(runsOf(runs, 'S1').map((r) => r.n), [1]);
  // The same run seen again (more events indexed): same number, first start kept.
  const again = upsertRun(runs, s2({ txs: [] }));
  assert.equal(again.length, 3);
  assert.equal(runsOf(again, 'S2').find((r) => r.key === 'S2:232').n, 1);
  let many = [];
  for (let i = 0; i < MAX_RUNS_PER_SCENARIO + 2; i++) many = upsertRun(many, runRecord({ scenarioId: 'E3', escrowIds: [String(300 + i)], now: 1795000000 + i }));
  assert.equal(runsOf(many, 'E3').length, MAX_RUNS_PER_SCENARIO);
  assert.equal(runsOf(many, 'E3')[0].n, MAX_RUNS_PER_SCENARIO + 2, 'numbers keep growing');
});

test('JSON name: scenario, run number, UTC start; the line of a run shows the escrow number of its contract', () => {
  const [r] = upsertRun([], s2());
  assert.equal(runFileName(r), 'omni-escrow-s2-your-run-1-20261118-2104Z.json');
  assert.equal(runLabel(r), 'Run 1 · 18 Nov 21:04 UTC · escrow #232');
  const [e1] = upsertRun([], runRecord({ scenarioId: 'E1', stack: 'e1', escrowIds: ['1000005'], now: 1795035870 }));
  assert.match(runLabel(e1), /escrow #5$/);
  assert.match(runFileName(e1), /^omni-escrow-e1-your-run-1-\d{8}-\d{4}Z\.json$/);
});

test('store of the visit: written to the tab storage, read back, an unchanged run is not written again, blocked storage keeps it in memory', () => {
  const data = new Map();
  let writes = 0;
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { writes += 1; data.set(k, v); } };
  const store = createWalletHistory(storage);
  let calls = 0;
  store.subscribe(() => { calls += 1; });
  store.save(s2());
  store.save(s2());
  assert.equal(writes, 1, 'same run, nothing new: no second write');
  assert.equal(calls, 1);
  const back = createWalletHistory(storage).getSnapshot();
  assert.equal(back.length, 1);
  assert.equal(back[0].key, 'S2:232');
  assert.equal(back[0].n, 1);
  assert.deepEqual(parseHistory(data.get(HISTORY_KEY))[0].events.map((e) => e.time), [1795035876, 1795035924]);
  assert.deepEqual(parseHistory('not json'), []);
  assert.deepEqual(parseHistory('[{"scenarioId":"S2"}]'), []);
  const blocked = createWalletHistory({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
  blocked.save(s2());
  assert.equal(blocked.getSnapshot().length, 1);
});

test('audit of a run: the visitor\'s wallet, Reactive\'s refund marked as Reactive, a clear JSON', () => {
  const [r] = upsertRun([], s2());
  const a = walletRunAudit(r, STACKS);
  assert.equal(a.scenarioId, 'S2');
  assert.equal(a.date, '2026-11-18');
  assert.equal(a.file.name, 'omni-escrow-s2-your-run-1-20261118-2104Z.json');
  assert.equal(a.who.find((w) => w.group === 'wallet').address, ME);
  assert.equal(a.who.find((w) => w.label === 'Escrow contract').address, STACKS.main.daoEscrow);
  const links = a.steps[0].links;
  assert.deepEqual(links.map((l) => [l.role, l.actor]), [['Locked', 'You (Homeowner)'], ['Refunded (Reactive cron)', 'Reactive']]);
  assert.equal(a.steps[0].title, 'Escrow #232');
  assert.equal(a.file.data.run, 1);
  assert.deepEqual(a.file.data.escrows, [{ subgraphId: '232', escrowId: '232' }]);
  const visible = JSON.stringify([a.note, a.who.map((w) => w.label), a.steps, a.checks]);
  assert.doesNotMatch(visible, /\bDAO\b|beneficiary|\bsigner\b/i);
});

test('audit: manual refund (S5), fallback (E1, its own stack), forged attempt (S3)', () => {
  const s5 = runRecord({ scenarioId: 'S5', escrowIds: ['240'], account: ME, now: 1, txs: [{ label: 'refund', hash: h(21) }],
    events: [ev('FundsLocked', '240', 20, 10, { amount: '1000000' }), ev('FundsRefunded', '240', 21, 90, { refundBy: 'homeowner' })] });
  assert.deepEqual(walletRunAudit({ ...s5, n: 1 }, STACKS).steps[0].links.at(-1).actor, 'You (Homeowner)');
  const e1 = runRecord({ scenarioId: 'E1', stack: 'e1', escrowIds: ['1000005'], account: ME, now: 1,
    events: [ev('FundsLocked', '1000005', 30, 10), ev('MilestoneVerified', '1000005', 31, 20), ev('EscrowVerified', '1000005', 32, 30),
      ev('FundsReleased', '1000005', 33, 400), ev('FallbackClaimed', '1000005', 33, 400)] });
  const a1 = walletRunAudit({ ...e1, n: 1 }, STACKS);
  assert.equal(e1.outcome, 'fallback');
  assert.equal(a1.who.find((w) => w.label === 'Escrow contract').address, STACKS.e1.daoEscrow);
  assert.equal(a1.steps[0].title, 'Escrow #5');
  assert.deepEqual(a1.steps[0].links.map((l) => l.role), ['Locked', 'Proof submitted', 'Verification recorded (starts the fallback delay)', 'Claimed through the fallback']);
  const s3 = runRecord({ scenarioId: 'S3', escrowIds: ['250'], account: ME, now: 1, events: [ev('FundsLocked', '250', 40, 10)],
    attempts: [{ step: 'S3.forged', contract: 'ProofVerifier', function: 'submitProof', reason: 'InvalidSignature', txHash: h(41), timestamp: 20 }] });
  const a3 = walletRunAudit({ ...s3, n: 1 }, STACKS);
  assert.equal(s3.outcome, 'rejected');
  assert.equal(a3.steps.at(-1).title, 'Rejected attempt');
  assert.equal(a3.steps.at(-1).links[0].role, 'Forged proof rejected (not signed by Who approves)');
  assert.equal(walletRunAudit(null, STACKS), null);
});

test('screen: back on a played scenario, the runs replace the wallet panel until Play again; the run is saved while it plays', () => {
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /const showHistory = inWallet && !runInPlay && !playAgain && myRuns\.length > 0;/);
  assert.match(screen, /\(showHistory\s*\? <WalletHistory /);
  assert.match(screen, /const walletEscrowKey = \(reviewRun \? reviewRun\.escrowIds : wallet\.escrowIds\)\.join\(','\);/);
  assert.match(screen, /walletHistory\.save\(runRecord\(\{/);
  assert.match(screen, /const needsYou = inWallet && !showHistory && walletNeedsYou\(walletNow\);/, 'no "your turn" badge on the list');
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /\{after\}\n\s*\{closed && <button/);
  const hook = read('apps', 'web', 'src', 'hooks', 'useWalletRun.js');
  assert.doesNotMatch(hook, /wallet-history|sessionStorage/, 'the wallet engine itself stores nothing');
});

test('plan run (P1 in "Your wallet"): kept with its tracking address, audited with the step labels, found by its escrows', async () => {
  const { planToHash } = await import('../apps/web/src/logic/plan-builder.js');
  const { runOfEscrows } = await import('../apps/web/src/logic/wallet-history.js');
  const track = planToHash({ name: 'My pool', steps: [{ label: 'Deposit' }, { label: 'Pool shell & liner' }] }, [234, 236]);
  const rec = runRecord({ scenarioId: 'P1', account: ME, escrowIds: ['234', '236'], track, now: 1795036992,
    events: [ev('FundsLocked', '234', 50, 1795036992), ev('MilestoneVerified', '234', 51, 1795037016), ev('FundsReleased', '234', 52, 1795037052), ev('FundsLocked', '236', 50, 1795036992)] });
  assert.equal(rec.track, track);
  assert.equal(runRecord({ scenarioId: 'P1', escrowIds: ['1'], track: 'javascript:alert(1)' }).track, null);
  assert.equal(runRecord({ scenarioId: 'P1', escrowIds: ['1'], track: 'https://example.org/#/plan/yours?n=x' }).track, null);
  const runs = upsertRun([], rec);
  assert.equal(runOfEscrows(runs, ['234', '236']).key, 'P1:234,236');
  assert.equal(runOfEscrows(runs, ['234']), null);
  const a = walletRunAudit(runs[0], STACKS);
  assert.deepEqual(a.steps.map((s) => s.title), ['Deposit · escrow #234', 'Pool shell & liner · escrow #236']);
  assert.match(a.note, /run 1 of this plan/);
  assert.equal(a.file.name, 'omni-escrow-p1-your-run-1-20261118-2123Z.json');
  assert.equal(a.file.data.plan.name, 'My pool');
  const builder = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(builder, /if \(!initial && !again && myRuns\.length > 0\) \{/, 'back on P1 in "Your wallet": the runs, not the form');
  assert.match(builder, /walletHistory\.save\(runRecord\(\{ scenarioId, account, escrowIds: ids, track: hash/);
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  assert.match(screen, /const mine = !kept && lockedBy\(events, ids, account\);/);
  assert.match(screen, /if \(\(kept \|\| mine\) && runNow\) walletHistory\.save\(runNow\);/, 'kept: locked in this tab, or by the connected wallet');
  assert.match(screen, /<WalletRunActions audit=\{audit\} \/>/);
});

test('every scenario playable with a wallet gets its runs, its audit on its own stack and a JSON named after it', async () => {
  const { WALLET_SCRIPTS } = await import('../apps/web/src/logic/wallet-scripts.js');
  const { stackOf, indexedEscrowId } = await import('../apps/web/src/logic/stacks.js');
  const ids = Object.keys(WALLET_SCRIPTS);
  assert.deepEqual([...ids].sort(), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'S1', 'S2', 'S3', 'S4', 'S5']);
  for (const id of ids) {
    const stack = stackOf(id);
    const escrow = indexedEscrowId(7, stack);
    const [r] = upsertRun([], runRecord({ scenarioId: id, stack, account: ME, escrowIds: [escrow], now: 1795037748,
      events: [ev('FundsLocked', escrow, 60, 1795037748)] }));
    const a = walletRunAudit(r, STACKS);
    assert.ok(a, `${id}: audit`);
    assert.equal(a.who.find((w) => w.label === 'Escrow contract').address, STACKS[stack ?? 'main'].daoEscrow, `${id}: its stack`);
    assert.equal(a.steps[0].title, 'Escrow #7', `${id}: escrow number of its contract`);
    assert.equal(a.file.name, `omni-escrow-${id.toLowerCase()}-your-run-1-20261118-2135Z.json`);
    assert.equal(runsOf([r], id).length, 1);
  }
});

test('a plan locked by the connected wallet before runs were kept is recognised as its own, under P1 for the pool labels', async () => {
  const { lockedBy } = await import('../apps/web/src/logic/wallet-history.js');
  const { presetIdOfLabels } = await import('../apps/web/src/logic/plan-preset.js');
  const { countRuns, HISTORY_KEY: KEY } = await import('../apps/web/src/logic/wallet-runs-count.js');
  const OTHER = '0x00000000000000000000000000000000000b0b00';
  const locks = [ev('FundsLocked', '234', 70, 1, { dao: ME.toUpperCase().replace('0X', '0x') }), ev('FundsLocked', '235', 70, 1, { dao: ME })];
  assert.equal(lockedBy(locks, ['234', '235'], ME), true);
  assert.equal(lockedBy(locks, ['234', '235', '236'], ME), false, 'every escrow must be locked by the wallet');
  assert.equal(lockedBy(locks, ['234'], OTHER), false, "someone else's link is not kept");
  assert.equal(lockedBy(locks, ['234'], null), false);
  assert.equal(presetIdOfLabels(['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']), 'P1');
  assert.equal(presetIdOfLabels(['Deposit', 'Excavation']), null);
  assert.equal(KEY, HISTORY_KEY);
  const text = JSON.stringify([{ scenarioId: 'P1', escrowIds: ['234'] }, { scenarioId: 'S1', escrowIds: ['239'] }, { scenarioId: 'P1', escrowIds: [] }]);
  assert.equal(countRuns(text, 'P1'), 1);
  assert.equal(countRuns('oops', 'P1'), 0);
  const panel = read('apps', 'web', 'src', 'pool3d', 'plan-panel.js');
  assert.doesNotMatch(panel, /wallet-history/, 'the 3D page counts the runs without bundling the stack records');
  assert.match(read('apps', 'web', 'src', 'components', 'ProjectTrio.jsx'), /runs > 0 \? t\('trio\.yourRuns'/);
});

test('3D page of the pool: the wallet door names the kept runs', async () => {
  const { ctaButtons } = await import('../apps/web/src/pool3d/plan-panel.js');
  assert.equal(ctaButtons('P1', true, 2).find((b) => b.id === 'wallet').label, '👛 Your wallet runs (2) · audit');
  assert.equal(ctaButtons('P1', true, 0).find((b) => b.id === 'wallet').label, '👛 Try it yourself');
});

test('What-if screen: Steps and Wallet drawers open together from 1024 px (one at a time only below)', () => {
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /export const ONE_DRAWER_MAX_PX = 1023;/);
  assert.match(screen, /window\.matchMedia\(`\(max-width: \$\{ONE_DRAWER_MAX_PX\}px\)`\)/);
  const css = read('apps', 'web', 'src', 'styles.css');
  assert.match(css, /\.layout\.has-steps\.has-wallet \{ grid-template-columns: var\(--panel-width\) minmax\(0, 1fr\) var\(--panel-width\);/);
});

test('runs kept in the browser: moved from the older per-tab store, two tabs never overwrite each other, 30 days', async () => {
  const { KEEP_DAYS } = await import('../apps/web/src/logic/wallet-history.js');
  const mem = () => { const d = new Map(); return { d, getItem: (k) => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: (k) => d.delete(k) }; };
  const now = () => 1795038000;
  // The S1 run of the older per-tab store is moved to the browser store, then removed from the tab.
  const tab = mem();
  tab.setItem(HISTORY_KEY, JSON.stringify(upsertRun([], runRecord({ scenarioId: 'S1', escrowIds: ['239'], now: 1795037748 }))));
  const local = mem();
  const a = createWalletHistory(local, { legacy: tab, now });
  assert.deepEqual(a.getSnapshot().map((r) => r.key), ['S1:239']);
  assert.equal(tab.getItem(HISTORY_KEY), null);
  assert.equal(parseHistory(local.getItem(HISTORY_KEY)).length, 1);
  // Tab B (opened from a tracking link) keeps the P1 run; tab A saves an S2 run afterwards: all three stay.
  const b = createWalletHistory(local, { now });
  b.save(runRecord({ scenarioId: 'P1', escrowIds: ['234', '235'], now: 1795036992 }));
  const before = a.getSnapshot();
  a.refresh();
  assert.notEqual(a.getSnapshot(), before, 'the other tab\'s run arrives');
  const stable = a.getSnapshot();
  a.refresh();
  assert.equal(a.getSnapshot(), stable, 'nothing new: same snapshot (no render loop)');
  a.save(runRecord({ scenarioId: 'S2', escrowIds: ['240'], now: 1795038000 }));
  assert.deepEqual(parseHistory(local.getItem(HISTORY_KEY)).map((r) => r.key).sort(), ['P1:234,235', 'S1:239', 'S2:240']);
  // Older than KEEP_DAYS: dropped when read.
  const later = createWalletHistory(local, { now: () => 1795037748 + KEEP_DAYS * 86400 + 60 });
  assert.deepEqual(later.getSnapshot().map((r) => r.key), ['S2:240'], 'runs started more than 30 days ago are gone');
  const src = read('apps', 'web', 'src', 'logic', 'wallet-history.js');
  assert.match(src, /createWalletHistory\(browserStorage\('localStorage'\), \{ legacy: browserStorage\('sessionStorage'\) \}\)/);
  assert.match(src, /addEventListener\('storage'/);
});

test('every step of every wallet scenario has a typical time; stopwatch of the step in progress; deadline clock', async () => {
  const { WALLET_SCRIPTS } = await import('../apps/web/src/logic/wallet-scripts.js');
  const { overTypical, stopwatch, typicalLabel, typicalRange } = await import('../apps/web/src/logic/wallet-timing.js');
  const { waitClock } = await import('../apps/web/src/logic/wallet.js');
  for (const [id, s] of Object.entries(WALLET_SCRIPTS)) {
    for (const a of s.actions) {
      const r = typicalRange(id, a);
      assert.ok(r && r[0] > 0 && r[1] >= r[0], `${id}.${a}: typical range`);
      assert.match(typicalLabel(r), /^(~\d+ s|\d+–\d+ s|\d+ s–[\d.]+ min|~[\d.]+ min|[\d.]+–[\d.]+ min)$/, `${id}.${a}: ${typicalLabel(r)}`);
    }
  }
  assert.equal(typicalLabel(typicalRange('S1', 'lock')), '10–30 s');
  assert.equal(typicalLabel(typicalRange('S1', 'watch')), '15 s–3 min');
  assert.equal(typicalLabel(typicalRange('S2', 'watch')), '1–4 min');
  assert.equal(typicalLabel(typicalRange('E1', 'delay')), '5–5.5 min');
  assert.equal(stopwatch(7), '0:07');
  assert.equal(stopwatch(165), '2:45');
  assert.equal(overTypical(typicalRange('S1', 'watch'), 200), true);
  assert.equal(overTypical(typicalRange('S1', 'watch'), 30), false);
  // Countdown to the deadline, then time since it (S2); time since the proof (S1); no clock where the screen has its own.
  assert.deepEqual(waitClock('S2', { deadline: 1795038578, nowS: 1795038540 }), { key: 'wallet.clock.deadline', seconds: 38, vars: { left: '38 s', time: '21:49:38 UTC' } });
  assert.deepEqual(waitClock('S2', { deadline: 1795038578, nowS: 1795038672 }), { key: 'wallet.clock.cron', seconds: 94, vars: { ago: '1 min 34 s' } });
  assert.deepEqual(waitClock('S1', { submittedAt: 1795037772, nowS: 1795037784 }), { key: 'wallet.clock.proof', seconds: 12, vars: { ago: '12 s' } });
  assert.equal(waitClock('S1', { nowS: 1 }), null);
  assert.equal(waitClock('E1', { deadline: 1, nowS: 2 }), null);
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /<StepClock key=\{step\} scenarioId=\{scenario\.id\} action=\{step\} \/>/, 'the stopwatch restarts at each step');
  assert.match(panel, /typicalLabel\(typicalRange\(scenario\.id, c\.action\)\)/, 'typical time next to each step');
  assert.match(panel, /<strong className="wallet-chrono-time">\{stopwatch\(elapsed\)\}<\/strong>/, 'the stopwatch figure in bold');
  const css = read('apps', 'web', 'src', 'styles.css');
  assert.match(css, /\.wallet-chrono-time \{[^}]*font-family: var\(--oe-font-mono\);[^}]*font-weight: 800;/, 'stopwatch type: monospace, bold');
});

test('a run left open on chain is followed live on the way back, its record updated until it closes', async () => {
  const { runOpen } = await import('../apps/web/src/logic/wallet-history.js');
  const s4 = (events) => runRecord({ scenarioId: 'S4', escrowIds: ['241'], account: ME, now: 1795039056, events });
  assert.equal(runOpen(s4([ev('FundsLocked', '241', 80, 1795039056), ev('DeadlineExtended', '241', 81, 1795039120)])), true);
  assert.equal(runOpen(s4([ev('FundsLocked', '241', 80, 1795039056), ev('FundsRefunded', '241', 82, 1795039560)])), false);
  const e2 = runRecord({ scenarioId: 'E2', escrowIds: ['7', '8'], now: 1, events: [ev('FundsReleased', '7', 83, 2)] });
  assert.equal(runOpen(e2), true, 'open while one escrow of the run is not closed');
  assert.equal(runOpen(null), false);
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /const openRun = useMemo\(\(\) => myRuns\.find\(runOpen\) \?\? null, \[myRuns\]\);/);
  assert.match(screen, /if \(showHistory && !review && openRun\) setReview\(openRun\);/, 'followed without a click, kept selected once closed');
  assert.match(screen, /const picked = review \? \(myRuns\.find\(\(r\) => r\.key === review\.key\) \?\? review\) : openRun;/);
  assert.match(screen, /const reviewRun = showHistory \? picked : null;/);
  assert.match(screen, /if \(!inWallet \|\| !reviewRun \|\| liveEvents\.current\.length === 0\) return;\n\s*walletHistory\.save\(runRecord\(\{/);
  const list = read('apps', 'web', 'src', 'components', 'WalletHistory.jsx');
  assert.match(list, /runOpen\(r\)\n\s*\? <RunningFor since=\{r\.startedAt\} \/>/, 'an open run shows its stopwatch');
});

test('S4 read again: the check after the old deadline is rebuilt from the chain (real run #241)', async () => {
  const { chainCheckpoints } = await import('../apps/web/src/logic/wallet.js');
  const { WALLET_SCRIPTS } = await import('../apps/web/src/logic/wallet-scripts.js');
  const S4 = WALLET_SCRIPTS.S4;
  // #241: locked 21:57:36, old deadline 22:00:30 (1795039230), extended to 22:04:30, refunded 22:05:12 (1795039512).
  const lock = ev('FundsLocked', '241', 90, 1795039056);
  const ext = ev('DeadlineExtended', '241', 91, 1795039116, { oldDeadline: '1795039230', newDeadline: '1795039470' });
  const refund = ev('FundsRefunded', '241', 92, 1795039512);
  const cps = chainCheckpoints(S4, [lock, ext, refund], 1795039600);
  assert.deepEqual(cps.map((c) => [c.step, c.checkpoint, c.timestamp]), [['S4.oldDeadline', true, 1795039380], ['S4.newDeadline', true, 1795039380]]);
  assert.deepEqual(chainCheckpoints(S4, [lock, ext], 1795039300), [], 'not due yet');
  assert.deepEqual(chainCheckpoints(S4, [lock], 1795039600), [], 'no extension read');
  assert.deepEqual(chainCheckpoints(S4, [lock, ext, { ...refund, blockTimestamp: 1795039300 }], 1795039600), [], 'refunded before the check: no false pass');
  assert.deepEqual(chainCheckpoints(WALLET_SCRIPTS.S2, [lock, ext, refund], 1795039600), [], 'only scenarios with a hold');
  // The extension's old deadline is kept with the run (read back from storage).
  const rec = runRecord({ scenarioId: 'S4', escrowIds: ['241'], now: 1, events: [lock, ext, refund] });
  assert.equal(rec.events[1].args.oldDeadline, '1795039230');
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /\.\.\.reviewRun\.attempts\.filter\(\(a\) => !a\.checkpoint\), \.\.\.chainCheckpoints\(walletScript,/);
});

test('the screens audit the runs with WALLET_DEPLOYMENTS (v2 and v3 contracts), never testnet.json alone', () => {
  for (const f of ['ScenarioScreen.jsx', 'PlanBuilder.jsx', 'PlanScreen.jsx']) {
    const src = read('apps', 'web', 'src', 'components', f);
    assert.match(src, /import \{ WALLET_DEPLOYMENTS \} from '\.\.\/hooks\/stack-contracts\.js';/, f);
    assert.doesNotMatch(src, /walletRunAudit\([^)]*\{ main: /, f);
  }
});

test('Plan your own: the project name of a run is read from its tracking page, none for a scenario run', () => {
  const plan = runRecord({ scenarioId: 'PLAN', escrowIds: ['86', '87'], track: '#/plan/yours?n=Kitchen+test&s=86%3ACabinets&s=87%3AWorktop%2520installed', now: 1796232840 });
  assert.equal(runPlanName(plan), 'Kitchen test');
  assert.equal(runPlanName(runRecord({ scenarioId: 'S1', escrowIds: ['12'], now: 1796232840 })), null);
  assert.equal(runPlanName({ track: '#/plan/yours?s=86%3ACabinets' }), null);
});

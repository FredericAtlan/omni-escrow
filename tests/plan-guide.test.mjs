// 'What to do now' on the tracking page of a visitor plan (logic/plan-guide.js): who acts, with which wallet, and what
// runs by itself; every key it returns exists in the copy, in plain words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planGuide } from '../apps/web/src/logic/plan-guide.js';
import { COPY } from '../apps/web/src/copy/en.js';

const A = '0x911f2f7457cA964C3903332539B44D6734C468b2';
const B = '0x0951362fb4f8d35b037446Ec8d4a56ab4e7505cD';
const NOW = 1796245000;
const step = (status) => ({ label: 'Cab', status, deadline: NOW + 49 * 60, escrowId: '89' });
const keys = (g) => [g.title.key, ...(g.wallet ? [g.wallet.key] : []), ...g.items.map((i) => i.key), ...g.running.map((r) => r.key)];

test('a locked step tells who approves, with which account, and the CRON deadline', () => {
  const base = { steps: [step('LOCKED')], approvers: [B.toLowerCase()], chainOk: true, nowSec: NOW };
  assert.equal(planGuide({ ...base, account: A }).title.key, 'plan.guide.title.switchWallet');
  assert.equal(planGuide({ ...base, account: B }).title.key, 'plan.guide.title.approveYou');
  assert.equal(planGuide({ ...base, account: null }).title.key, 'plan.guide.title.connectApprover');
  assert.equal(planGuide({ ...base, account: A, tabKeyFor: () => true }).title.key, 'plan.guide.title.approveTab');
  assert.equal(planGuide({ ...base, account: A, chainOk: false }).title.key, 'plan.guide.title.switchChain');
  assert.equal(planGuide({ ...base, account: B, busy: true }).title.key, 'plan.guide.title.signing');
  const g = planGuide({ ...base, account: A });
  assert.deepEqual(g.items.map((i) => i.state), ['done', 'now', 'todo']);
  assert.equal(g.title.params.approver, '0x0951…05cd');
  assert.equal(g.title.params.you, '0x911f…68b2');
  assert.equal(g.title.params.left, 49);
  assert.ok(g.running.some((r) => r.key === 'plan.guide.run.cron'));
});

test('after the approval, at the deadline and at the end, nothing is asked', () => {
  assert.equal(planGuide({ steps: [step('APPROVED')], nowSec: NOW }).title.key, 'plan.guide.title.paying');
  assert.equal(planGuide({ steps: [step('DEADLINE_PASSED')], nowSec: NOW }).title.key, 'plan.guide.title.refunding');
  const over = planGuide({ steps: [step('PAID'), step('REFUNDED')], nowSec: NOW });
  assert.equal(over.title.key, 'plan.guide.title.over');
  assert.deepEqual(over.title.params, { paid: 1, refunded: 1 });
  assert.equal(planGuide({ steps: [step('PAID'), step('LOCKED')], approvers: [null, B], account: B, chainOk: true, nowSec: NOW }).title.params.n, 2);
});

test('every guide key is in the copy, without contract words; the page shows the guide', () => {
  const all = [
    ...['LOCKED', 'APPROVED', 'DEADLINE_PASSED', 'PAID', null].flatMap((st) => [A, B, null].flatMap((acc) => keys(planGuide({ steps: [step(st)], approvers: [B], account: acc, chainOk: true, nowSec: NOW })))),
    'plan.guide.heading', 'plan.guide.state.done', 'plan.guide.state.now', 'plan.guide.state.auto', 'plan.guide.state.todo',
    'plan.guide.title.approveTab', 'plan.guide.title.switchChain', 'plan.guide.title.signing', 'plan.guide.title.connect', 'plan.guide.title.approveRead',
  ];
  for (const k of new Set(all)) {
    assert.ok(COPY[k], k);
    assert.doesNotMatch(COPY[k], /DAO|beneficiar|signer/i, k);
  }
  const page = readFileSync(new URL('../apps/web/src/components/PlanScreen.jsx', import.meta.url), 'utf8');
  assert.match(page, /<PlanGuide\s+guide=\{guide\}/);
});

test('the account to connect is given in full while another one is connected', () => {
  const base = { steps: [step('LOCKED')], approvers: [B], chainOk: true, nowSec: NOW };
  assert.deepEqual(planGuide({ ...base, account: A }).use, { key: 'plan.guide.use.approver', params: { address: B } });
  assert.deepEqual(planGuide({ ...base, account: null }).use, { key: 'plan.guide.use.approver', params: { address: B } });
  assert.equal(planGuide({ ...base, account: B }).use.key, 'plan.guide.use.ok');
  assert.equal(planGuide({ ...base, account: A, tabKeyFor: () => true }).use, null);
  for (const k of ['plan.guide.use.approver', 'plan.guide.use.ok']) assert.ok(COPY[k], k);
});

test('the approver comes from the lock read in the index (signer of the Escrow entity)', async () => {
  const { escrowToEvents } = await import('../apps/web/src/logic/sources/live-source.js');
  const { planEscrows } = await import('../apps/web/src/logic/plan.js');
  const { ESCROW_FIELDS } = await import('../apps/web/src/logic/queries.js');
  assert.ok(ESCROW_FIELDS.includes('signer'));
  const events = escrowToEvents({ id: '3000089', escrowId: '3000089', dao: A, beneficiary: A, amount: '250000', signer: B, deadline: String(NOW), lockTxHash: `0x${'62'.repeat(32)}`, lockedAt: String(NOW - 600) });
  const [e] = planEscrows(events, ['3000089']);
  assert.equal(e.approver, B.toLowerCase());
});

test('an approval confirmed from this tab shows at once and cannot be sent twice', () => {
  const hook = readFileSync(new URL('../apps/web/src/hooks/usePlanWallet.js', import.meta.url), 'utf8');
  assert.match(hook, /if \(approved\[String\(escrowId\)\]\) return;/);
  assert.match(hook, /setApproved\(\(prev\) => \(\{ \.\.\.prev, \[String\(escrowId\)\]: receipt\?\.transactionHash \?\? true \}\)\)/);
  const page = readFileSync(new URL('../apps/web/src/components/PlanScreen.jsx', import.meta.url), 'utf8');
  assert.match(page, /approved\[String\(chainIds\[i\]\)\] \? 'APPROVED' : null/);
});

test('the next read is counted down in whole seconds from the last one', async () => {
  const { nextReadIn } = await import('../apps/web/src/logic/plan-guide.js');
  assert.equal(nextReadIn(1000, 5000, 1000), 5);
  assert.equal(nextReadIn(1000, 5000, 3200), 3);
  assert.equal(nextReadIn(1000, 5000, 6000), null);
  assert.equal(nextReadIn(null, 5000, 6000), null);
  for (const k of ['plan.guide.next', 'plan.guide.next.chain', 'plan.guide.next.index', 'plan.guide.next.noWallet', 'plan.guide.next.indexDone']) assert.ok(COPY[k], k);
});

test('breadcrumb: Home › Your projects › the project, on the tracking page, the list and the form', () => {
  const bar = readFileSync(new URL('../apps/web/src/components/TopBar.jsx', import.meta.url), 'utf8');
  assert.match(bar, /className="topbar-crumbs"/);
  const page = readFileSync(new URL('../apps/web/src/components/PlanScreen.jsx', import.meta.url), 'utf8');
  assert.match(page, /\{ label: t\('crumbs\.projects'\), onClick: \(\) => \{ window\.location\.hash = routeHash\(PLAN_NEW\); \} \}/);
  const form = readFileSync(new URL('../apps/web/src/components/PlanBuilder.jsx', import.meta.url), 'utf8');
  assert.match(form, /crumbs=\{listCrumbs\}/);
  assert.match(form, /crumbs=\{formCrumbs\}/);
  for (const k of ['app.crumbs', 'crumbs.projects', 'crumbs.newProject', 'crumbs.relock']) assert.ok(COPY[k], k);
});

test('help and architecture: Plan your own is explained (two approval modes, funds, guide, projects, disputes)', () => {
  const help = readFileSync(new URL('../apps/web/src/components/HelpButton.jsx', import.meta.url), 'utf8');
  assert.match(help, /t\('help\.own\.title'\)/);
  for (const k of ['what', 'approve', 'third', 'funds', 'guide', 'projects', 'dispute']) {
    assert.ok(COPY[`help.own.${k}`], k);
    assert.doesNotMatch(COPY[`help.own.${k}`], /DAO|beneficiar|signer/i, k);
  }
  assert.match(COPY['help.own.approve'], /Keep the tab open until you approve/);
  const board = readFileSync(new URL('../docs/architecture/01-overview.md', import.meta.url), 'utf8');
  assert.match(board, /\*\*Plan your own, on the same contracts\.\*\*/);
  assert.match(board, /\| You approve \(default\) \|/);
});

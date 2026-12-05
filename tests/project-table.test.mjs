// 'Your projects' as a table (logic/project-table.js, components/ProjectsTable.jsx): status, what is left, wallets,
// filters by status and name; the form shows it for 'Plan your own'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runRecord } from '../apps/web/src/logic/wallet-history.js';
import { projectCounts, projectRows } from '../apps/web/src/logic/project-table.js';
import { COPY } from '../apps/web/src/copy/en.js';

const A = '0x911f2f7457cA964C3903332539B44D6734C468b2';
const B = '0x0951362fb4f8d35b037446Ec8d4a56ab4e7505cD';
const NOW = 1796246000;
const lock = (id, deadline) => ({ name: 'FundsLocked', escrowId: id, blockTimestamp: NOW - 600, txHash: `0x${'aa'.repeat(32)}`, args: { dao: A, beneficiary: A, amount: '250000', signer: B, deadline: String(deadline) } });
const ev = (name, id) => ({ name, escrowId: id, blockTimestamp: NOW - 60, txHash: `0x${'bb'.repeat(32)}`, args: {} });
const run = (name, ids, events, n) => ({ ...runRecord({ scenarioId: 'PLAN', account: A, escrowIds: ids, events, track: `#/plan/yours?n=${name}&s=${ids[0].slice(-2)}%3AA`, now: NOW - 600 }), n });

const RUNS = [
  run('Paid', ['3000090'], [lock('3000090', NOW + 600), ev('MilestoneVerified', '3000090'), ev('FundsReleased', '3000090')], 4),
  run('Waiting', ['3000091'], [lock('3000091', NOW + 1800)], 5),
  run('Late', ['3000092'], [lock('3000092', NOW - 60)], 6),
  run('Gone', ['3000088'], [lock('3000088', NOW - 600), ev('FundsRefunded', '3000088')], 2),
  run('Approved', ['3000093'], [lock('3000093', NOW + 600), ev('MilestoneVerified', '3000093')], 7),
];

test('each row tells its status, what is left and the wallets in play', () => {
  const rows = Object.fromEntries(projectRows(RUNS, { nowSec: NOW }).map((r) => [r.name, r]));
  assert.equal(rows.Paid.status, 'paid');
  assert.equal(rows.Paid.todo.key, 'projects.todo.nothing');
  assert.deepEqual(rows.Paid.escrows.map((e) => e.id), ['90']);
  assert.equal(rows.Waiting.todo.key, 'projects.todo.approve');
  assert.equal(rows.Waiting.todo.params.id, '91');
  assert.equal(rows.Late.todo.key, 'projects.todo.refunding');
  assert.equal(rows.Approved.todo.key, 'projects.todo.paying');
  assert.equal(rows.Gone.status, 'refunded');
  assert.equal(rows.Paid.wallets.payer, A.toLowerCase());
  assert.deepEqual([...rows.Paid.wallets.approvers], [B.toLowerCase()]);
});

test('filters by status and by name, with counts', () => {
  assert.deepEqual(projectCounts(RUNS, NOW), { all: 5, open: 3, paid: 1, refunded: 1 });
  assert.deepEqual(projectRows(RUNS, { nowSec: NOW, filter: 'open' }).map((r) => r.name), ['Waiting', 'Late', 'Approved']);
  assert.deepEqual(projectRows(RUNS, { nowSec: NOW, query: 'pai' }).map((r) => r.name), ['Paid']);
});

test('the table is shown for Plan your own, with its copy', () => {
  const form = readFileSync(new URL('../apps/web/src/components/PlanBuilder.jsx', import.meta.url), 'utf8');
  assert.match(form, /isProjects \? \(\s*<ProjectsTable/);
  const keys = Object.keys(COPY).filter((k) => k.startsWith('projects.'));
  assert.ok(keys.length >= 25);
  for (const k of keys) assert.doesNotMatch(COPY[k], /DAO|beneficiar|signer/i, k);
});

test('recordedSignedRuns lists the signed-plan runs of the registry as read-only examples', async () => {
  const { recordedSignedRuns } = await import('../apps/web/src/logic/project-table.js');
  const { readFileSync } = await import('node:fs');
  const live = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
  const runs = recordedSignedRuns(live);
  assert.deepEqual(runs.map((r) => r.key), ['SP1', 'SP2']);
  assert.equal(runs[0].range, '#91 to #96');
  assert.deepEqual([runs[0].paid, runs[0].refunded, runs[1].paid, runs[1].refunded], [5, 1, 1, 2]);
  assert.ok(runs.every((r) => r.href.startsWith('#/plan/yours?')));
  assert.deepEqual([...recordedSignedRuns({})], []);
  assert.deepEqual([...recordedSignedRuns({ liveScenarios: { SP1: { trackingHash: 'https://x' } } })], []);
});

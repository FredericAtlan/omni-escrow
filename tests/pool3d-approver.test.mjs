// 3D page (audit v3, M18): the approver shown in the narration, the duos and the phones comes from the recorded run's
// wallets (liveScenarios.<run>.wallets.approver), as plan-view.js does for the lead; never "the homeowner approves"
// written unconditionally.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { approverOfRun, poolRun, poolBudgetRaw } from '../apps/web/src/pool3d/run-data.js';
import { p1LockDuo, p1RelockDuo } from '../apps/web/src/pool3d/duos.js';

const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', ...p), 'utf8');
const TESTNET = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
const RUN = poolRun.map((s) => ({ ...s, stage: s.title, trade: s.trade ?? '', amount: Number(s.amountRaw ?? 0) }));

test('approverOfRun: Who approves when the run has its own approver wallet, the homeowner otherwise', () => {
  for (const id of ['P1', 'P4']) {
    const key = { P1: 'P1R', P4: 'P4R' }[id];
    const w = TESTNET.liveScenarios[key].wallets;
    const a = approverOfRun(id);
    assert.equal(a.apart, Boolean(w.approver) && w.approver.toLowerCase() !== w.homeowner.toLowerCase(), id);
    if (a.apart) assert.equal(a.name, 'Who approves', id);
  }
  const homeOnly = { liveScenarios: { P1R: { wallets: { homeowner: '0xA', approver: '0xa' } }, P4R: { wallets: { homeowner: '0xA' } } } };
  assert.equal(approverOfRun('P1', homeOnly).apart, false);
  assert.equal(approverOfRun('P1', homeOnly).name, 'The homeowner');
  assert.equal(approverOfRun('P4', homeOnly).phone, 'homeowner');
  assert.equal(approverOfRun('P4', homeOnly).note, 'Who approves: the homeowner.');
});

test('duos: the trade reads the approver of the record, the homeowner one when the run has no apart wallet', () => {
  const budget = Number(poolBudgetRaw());
  assert.match(p1LockDuo(RUN, budget).trade.note, new RegExp(approverOfRun('P1').note.replace('.', '\\.')));
  const home = approverOfRun('P1', { liveScenarios: { P1R: { wallets: { homeowner: '0xA' } } } });
  assert.match(p1LockDuo(RUN, budget, home).trade.note, /Who approves: the homeowner\./);
  assert.match(p1RelockDuo(RUN.at(-1), home).trade.note, /Who approves: the homeowner\./);
  assert.doesNotMatch(src('duos.js'), /const WHO_APPROVES = '/, 'no approver written unconditionally');
});

test('narration and approval phones take the approver from the record (P1 and P4), the proof panel too', () => {
  const replay = src('replay.js');
  assert.doesNotMatch(replay, /The homeowner approves/);
  assert.match(replay, /\$\{P1_APPROVER\.name\} signs off/);
  assert.match(replay, /'approve', \{ \.\.\.s, role: P1_APPROVER\.phone \}/);
  assert.match(replay, /'approve', \{[^}]*role: P4_APPROVER\.phone \}/);
  assert.match(src('phone.js'), /Pool project · \$\{d\.role \?\? 'homeowner'\}/);
  const main = src('main.js');
  assert.match(main, /approval: P4_APPROVER\.apart \? 'Approval by Who approves' : 'Your approval'/);
});

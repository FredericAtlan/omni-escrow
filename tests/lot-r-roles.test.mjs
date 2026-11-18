// Lot R (18/11): both real runs replayed with one test wallet per role, a real "Who approves" key and a real 10 %
// warranty retention on the excavation stream of P4, released by Reactive. Read from deployments/testnet.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { validateP4R } from '../scripts/p4r-validate.mjs';
import { runAudit } from '../apps/web/src/logic/run-audit.js';

const DEP = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
const P1R = DEP.liveScenarios.P1R;
const P4R = DEP.liveScenarios.P4R;
const lower = (a) => String(a).toLowerCase();

test('both runs: one distinct wallet per role, and Who approves is not the homeowner', () => {
  for (const run of [P1R, P4R]) {
    const addrs = Object.values(run.wallets.roles).map(lower);
    assert.equal(new Set(addrs).size, addrs.length, 'no shared address');
    assert.notEqual(lower(run.wallets.approver), lower(run.wallets.homeowner));
    assert.equal(lower(run.wallets.roles['Who approves']), lower(run.wallets.approver));
    assert.match(run.wallets.source, /one test wallet per role, all controlled by us/);
  }
  // Each P1 stage is paid to (or refunded from) the wallet of its own trade.
  for (const s of P1R.stages) assert.equal(lower(s.beneficiary), lower(P1R.wallets.roles[s.trade]), s.stage);
  assert.equal(Object.keys(P4R.wallets.roles).length, 11);
});

test('P4: a real 10 % retention on the excavation stream, released in full by the Reactive callback', () => {
  assert.equal(validateP4R(P4R).ok, true);
  const ex = P4R.streams.find((s) => s.beneficiaryLabel === 'Excavation crew');
  assert.equal(ex.retentionBps, 1000);
  assert.equal(ex.retention, '10000');
  assert.equal(ex.retentionReleased, '10000');
  const settle = ex.callbacks.find((c) => c.kind === 'settleRetention');
  assert.equal(settle.amount, '10000');
  assert.match(settle.tx, /^0x[0-9a-f]{64}$/);
  const step = runAudit(DEP, 'P4').steps.find((s) => s.trade === 'Excavation crew');
  assert.match(step.result, /0\.01 test USDC held as a warranty retention and released to the trade by Reactive/);
  assert.ok(step.links.some((l) => l.role === 'Retention released (Reactive callback)' && l.hash === settle.tx));
});

test('the validator refuses a retention not released in full, and two roles on one address', () => {
  const copy = structuredClone(P4R);
  copy.streams.find((s) => s.beneficiaryLabel === 'Excavation crew').retentionReleased = '9999';
  assert.ok(validateP4R(copy).errors.some((e) => /retention 10000 held but 9999 released/.test(e)));
  const shared = structuredClone(P4R);
  shared.wallets.roles['Who approves'] = shared.wallets.roles.Homeowner;
  assert.ok(validateP4R(shared).errors.some((e) => /share an address/.test(e)));
});

test('audits: every approval of both runs is signed and sent by Who approves', () => {
  for (const id of ['P1', 'P4']) {
    const approvals = runAudit(DEP, id).steps.flatMap((s) => s.links).filter((l) => l.role === 'Approved (proof)');
    assert.ok(approvals.length >= 5, id);
    assert.ok(approvals.every((l) => l.actor === 'Who approves'), id);
  }
});

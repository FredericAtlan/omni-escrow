// 'What to do now' buttons of the signed plan (logic/signed-plan-actions.js): one test per rule, the step order, the
// expected wallet, and every key present in the copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { actionsModel } from '../apps/web/src/logic/signed-plan-actions.js';
import { COPY, hasCopy } from '../apps/web/src/copy/en.js';

const H = '0x' + '11'.repeat(20);
const T = '0x' + '22'.repeat(20);
const W = '0x' + '33'.repeat(20);
const X = '0x' + '44'.repeat(20);
const plan = Object.freeze({ v: 1, chainId: 11155111, escrow: '0x' + '55'.repeat(20), name: 'Kitchen', homeowner: H, trade: T, approver: W, steps: [], revision: 1, previous: null });
const status = (homeowner, trade, approver) => {
  const s = { homeowner, trade, approver };
  const missing = ['homeowner', 'trade', 'approver'].filter((r) => s[r] !== 'valid');
  return Object.freeze({ ...s, complete: missing.length === 0, missing });
};
const NONE = status('missing', 'missing', 'missing');
const ALL = status('valid', 'valid', 'valid');
const base = { plan, status: NONE, account: H, chainOk: true, locked: false, busy: false, connected: true };
const ids = (m) => m.buttons.map((b) => b.id);
const keysOf = (m) => [...m.steps.map((s) => s.label.key), ...m.buttons.map((b) => b.label.key)];
const src = (path) => readFileSync(new URL(`../apps/web/src/${path}`, import.meta.url), 'utf8');

test('not connected: connect, plus the link to send', () => {
  const m = actionsModel({ ...base, account: null, connected: false });
  assert.deepEqual(ids(m), ['connect', 'copy']);
  assert.equal(m.buttons[0].primary, true);
  assert.equal(m.connectedRole, null);
  assert.equal(m.expected.n, 1);
});

test('wrong network: switch chain first', () => {
  assert.deepEqual(ids(actionsModel({ ...base, chainOk: false })), ['switchChain', 'copy']);
});

test('wrong account for each role: switch account with n, role and the full address', () => {
  const cases = [
    [NONE, 'homeowner', 1, H], [status('valid', 'missing', 'missing'), 'trade', 2, T],
    [status('valid', 'valid', 'missing'), 'approver', 3, W],
  ];
  for (const [st, role, n, address] of cases) {
    const m = actionsModel({ ...base, status: st, account: X });
    assert.deepEqual(ids(m), ['switchAccount', 'copy']);
    assert.deepEqual({ ...m.buttons[0].label.params }, { n, role, address });
    assert.deepEqual({ ...m.expected }, { n, role, address });
  }
  // An account of the plan that is not the expected one is also asked to switch.
  const other = actionsModel({ ...base, status: status('valid', 'missing', 'missing'), account: H });
  assert.deepEqual(ids(other), ['switchAccount', 'copy']);
  assert.equal(other.connectedRole, 'homeowner');
});

test('right account: sign, with the link to send', () => {
  const m = actionsModel({ ...base, status: status('valid', 'missing', 'missing'), account: T });
  assert.deepEqual(ids(m), ['sign', 'copy']);
  assert.equal(m.buttons[0].primary, true);
  assert.equal(m.connectedRole, 'trade');
  assert.equal(m.expected.n, 2);
});

test('complete plan: Homeowner locks, nobody else', () => {
  const m = actionsModel({ ...base, status: ALL, account: H });
  assert.deepEqual(ids(m), ['lock']);
  assert.equal(m.expected.role, 'homeowner');
  assert.deepEqual(ids(actionsModel({ ...base, status: ALL, account: X })), ['switchAccount']);
});

test('busy: every button is disabled', () => {
  const m = actionsModel({ ...base, busy: true });
  assert.ok(m.buttons.length > 0 && m.buttons.every((b) => b.disabled));
  assert.ok(actionsModel({ ...base }).buttons.every((b) => !b.disabled));
});

test('locked funds: no expected wallet, no button', () => {
  const m = actionsModel({ ...base, status: ALL, locked: true });
  assert.equal(m.expected, null);
  assert.deepEqual(m.buttons, []);
  assert.deepEqual(m.steps.map((s) => s.state), ['done', 'done', 'done', 'done', 'now', 'todo']);
});

test('steps keep their order and states follow the signatures', () => {
  const m = actionsModel({ ...base, status: status('valid', 'missing', 'missing') });
  assert.deepEqual(m.steps.map((s) => s.id), ['sign.homeowner', 'sign.trade', 'sign.approver', 'lock', 'approve', 'paid']);
  assert.deepEqual(m.steps.map((s) => s.state), ['done', 'now', 'todo', 'todo', 'todo', 'todo']);
  assert.equal(actionsModel({ ...base, status: ALL }).steps[3].state, 'now');
});

test('the model is frozen and the module is pure', () => {
  const m = actionsModel({ ...base });
  assert.ok(Object.isFrozen(m) && Object.isFrozen(m.steps) && Object.isFrozen(m.buttons) && Object.isFrozen(m.buttons[0]));
  assert.doesNotMatch(src('logic/signed-plan-actions.js'), /from 'react'|window\.|localStorage|fetch\(/);
});

test('every key exists in the copy, in the allowed vocabulary', () => {
  for (const st of [NONE, ALL, status('valid', 'missing', 'missing')]) {
    for (const account of [H, X, null]) {
      for (const locked of [false, true]) {
        for (const k of keysOf(actionsModel({ ...base, status: st, account, locked, connected: Boolean(account) }))) assert.ok(hasCopy(k), k);
      }
    }
  }
  for (const r of ['homeowner', 'trade', 'approver']) assert.ok(hasCopy(`signed.actions.role.${r}`));
  const mine = Object.entries(COPY).filter(([k]) => k.startsWith('signed.actions.'));
  assert.ok(mine.length > 10);
  for (const [k, v] of mine) assert.doesNotMatch(v, /\b(signer|DAO|beneficiary)\b/i, k);
});

test('the component calls the handlers; its css has no literal colour', () => {
  const jsx = src('components/SignedPlanActions.jsx');
  assert.match(jsx, /import '\.\.\/signed-plan-actions\.css'/);
  assert.match(jsx, /onConnect[\s\S]*onSwitchChain[\s\S]*onSwitchAccount[\s\S]*onSign[\s\S]*onLock[\s\S]*onCopy/);
  assert.match(jsx, /aria-live="polite"/);
  assert.match(jsx, /t\(/);
  assert.doesNotMatch(src('signed-plan-actions.css'), /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});

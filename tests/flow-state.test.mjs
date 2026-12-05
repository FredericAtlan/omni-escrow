// Main-button rule of the signed plan flow (logic/flow-state.js): one test per rule, a single primary button in every
// case, the wallet pill in each state, and every key present in the copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { flowState } from '../apps/web/src/logic/flow-state.js';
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
const expectedFor = (st) => {
  const role = st.missing[0] ?? 'homeowner';
  const n = ['homeowner', 'trade', 'approver'].indexOf(role) + 1;
  return { n, role, address: plan[role] };
};
// A flow at step 3 (agreement created, nothing signed) with the Homeowner wallet connected.
const base = {
  plan, planValid: true, partiesValid: true, status: NONE, locked: false, account: H, connected: true, chainOk: true,
  busy: false, expected: expectedFor(NONE),
};
const withStatus = (st, extra = {}) => ({ ...base, status: st, expected: expectedFor(st), ...extra });
const src = (path) => readFileSync(new URL(`../apps/web/src/${path}`, import.meta.url), 'utf8');

const keysOf = (s) => [s.primary.labelKey, ...s.secondary.map((b) => b.labelKey), s.pill.labelKey, s.next.key];

test('current step follows the plan, the wallets and the signatures', () => {
  assert.equal(flowState({ ...base, planValid: false, partiesValid: false, status: null }).current, 1);
  assert.equal(flowState({ ...base, partiesValid: false, status: null }).current, 2);
  assert.equal(flowState({ ...base, planValid: false }).current, 1, 'an invalid plan wins over valid wallets');
  assert.equal(flowState({ ...base, status: null }).current, 3);
  assert.equal(flowState(withStatus(status('valid', 'valid', 'missing'))).current, 3);
  const full = flowState(withStatus(ALL));
  assert.equal(full.current, 4);
  assert.deepEqual([...full.done], [1, 2, 3]);
  assert.deepEqual([...flowState({ ...base, planValid: false, status: null }).done], []);
  assert.deepEqual([...flowState({ ...base, partiesValid: false, status: null }).done], [1]);
});

test('step 1 without a wallet: continue (disabled while the plan is invalid), not connect', () => {
  const s = flowState({ plan: null, planValid: false, partiesValid: false, status: null, connected: false, account: null, chainOk: true });
  assert.equal(s.primary.id, 'continue');
  assert.equal(s.primary.disabled, true);
});

test('step 2 without a wallet: connect (the Homeowner is the connected account)', () => {
  const s = flowState({ ...base, partiesValid: false, status: null, connected: false, account: null });
  assert.equal(s.current, 2);
  assert.equal(s.primary.id, 'connect');
  assert.equal(s.primary.disabled, false);
});

test('step 2 with a wallet and incomplete wallets: review stays disabled; step 3 without agreement: review is enabled', () => {
  const s2 = flowState({ ...base, partiesValid: false, status: null });
  assert.equal(s2.primary.id, 'review');
  assert.equal(s2.primary.disabled, true);
  const s3 = flowState({ ...base, status: null });
  assert.equal(s3.primary.id, 'review');
  assert.equal(s3.primary.disabled, false);
});

test('wrong network: switch chain, at every step that needs a wallet', () => {
  assert.equal(flowState({ ...base, chainOk: false }).primary.id, 'switchChain');
  assert.equal(flowState({ ...base, chainOk: false, partiesValid: false, status: null }).primary.id, 'switchChain');
  assert.equal(flowState(withStatus(ALL, { chainOk: false })).primary.id, 'switchChain');
});

test('wrong account for each role: switch account with n, role and the full address', () => {
  const cases = [
    [NONE, 'homeowner', 1, H], [status('valid', 'missing', 'missing'), 'trade', 2, T],
    [status('valid', 'valid', 'missing'), 'approver', 3, W], [ALL, 'homeowner', 1, H],
  ];
  for (const [st, role, n, address] of cases) {
    const s = flowState(withStatus(st, { account: X }));
    assert.equal(s.primary.id, 'switchAccount');
    assert.deepEqual({ ...s.primary.params }, { n, role, address });
  }
  // An account of the plan that is not the expected one is also asked to switch.
  assert.equal(flowState(withStatus(status('valid', 'missing', 'missing'), { account: H })).primary.id, 'switchAccount');
});

test('right account: sign, with the wallet number and the role', () => {
  const s = flowState(withStatus(status('valid', 'missing', 'missing'), { account: T }));
  assert.equal(s.primary.id, 'sign');
  assert.deepEqual({ ...s.primary.params }, { n: 2, role: 'trade' });
  assert.equal(s.primary.disabled, false);
  assert.equal(flowState(base).primary.id, 'sign');
  assert.equal(flowState(withStatus(status('valid', 'valid', 'missing'), { account: W })).primary.id, 'sign');
});

test('three signatures: the Homeowner locks, someone else is asked to switch', () => {
  const s = flowState(withStatus(ALL));
  assert.equal(s.primary.id, 'lock');
  assert.equal(s.primary.disabled, false);
  assert.equal(flowState(withStatus(ALL, { account: T })).primary.id, 'switchAccount');
  assert.equal(flowState(withStatus(ALL, { connected: false, account: null })).primary.id, 'connect');
});

test('busy: the primary button is disabled in every state, and still a single one', () => {
  const states = [
    { ...base, planValid: false, status: null }, { ...base, partiesValid: false, status: null, connected: false, account: null },
    { ...base, status: null }, base, withStatus(ALL), withStatus(ALL, { chainOk: false }), withStatus(ALL, { account: X }),
    withStatus(ALL, { locked: true }),
  ];
  for (const st of states) {
    assert.equal(flowState({ ...st, busy: true }).primary.disabled, true, JSON.stringify(Object.keys(st)));
    assert.equal(flowState({ ...st, busy: false }).primary.disabled, flowState(st).primary.disabled);
  }
  assert.equal(flowState(base).primary.disabled, false);
});

test('locked funds: step 4 is done and the only action is to follow the plan', () => {
  const s = flowState(withStatus(ALL, { locked: true, expected: null }));
  assert.equal(s.current, 4);
  assert.deepEqual([...s.done], [1, 2, 3, 4]);
  assert.equal(s.primary.id, 'follow');
  assert.deepEqual(s.secondary.map((b) => b.id), ['help']);
  assert.equal(s.next.key, 'signed.flowshell.next.locked');
});

test('secondary buttons: back after step 1, copy only while signatures are missing, help always', () => {
  assert.deepEqual(flowState({ ...base, planValid: false, status: null }).secondary.map((b) => b.id), ['help']);
  assert.deepEqual(flowState({ ...base, partiesValid: false, status: null }).secondary.map((b) => b.id), ['back', 'help']);
  assert.deepEqual(flowState(base).secondary.map((b) => b.id), ['back', 'copy', 'help']);
  assert.deepEqual(flowState(withStatus(status('valid', 'valid', 'missing'))).secondary.map((b) => b.id), ['back', 'copy', 'help']);
  assert.deepEqual(flowState(withStatus(ALL)).secondary.map((b) => b.id), ['back', 'help']);
  assert.deepEqual(flowState({ ...base, status: null }).secondary.map((b) => b.id), ['back', 'help']);
});

test('view behind the current step: the primary button moves forward, back still available', () => {
  const s1 = flowState({ ...base, view: 1 });
  assert.equal(s1.current, 3);
  assert.equal(s1.primary.id, 'continue');
  assert.equal(s1.primary.disabled, false);
  assert.deepEqual(s1.secondary.map((b) => b.id), ['help']);
  assert.equal(flowState({ ...base, view: 2 }).primary.id, 'review');
  assert.equal(flowState({ ...base, view: 2 }).secondary[0].id, 'back');
  // A view ahead of the current step is clamped to it.
  assert.equal(flowState({ ...base, view: 4 }).primary.id, 'sign');
});

test('wallet pill: none, wrong network, in the plan for each role, connected before the plan is complete, not in plan', () => {
  const none = flowState({ ...base, connected: false, account: null }).pill;
  assert.equal(none.state, 'none');
  assert.equal(none.labelKey, 'signed.flowshell.pill.none');
  const net = flowState({ ...base, chainOk: false }).pill;
  assert.equal(net.state, 'wrongNetwork');
  assert.equal(net.labelKey, 'signed.flowshell.pill.wrongNetwork');
  for (const [account, role, n] of [[H, 'homeowner', 1], [T, 'trade', 2], [W, 'approver', 3]]) {
    const pill = flowState({ ...base, account }).pill;
    assert.equal(pill.state, 'ok');
    assert.equal('action' in pill, false, 'a pill is a state, never a button');
    assert.equal(pill.labelKey, 'signed.flowshell.pill.role');
    assert.deepEqual({ ...pill.params }, { n, role });
  }
  const early = flowState({ ...base, partiesValid: false, status: null, plan: { ...plan, trade: '' }, account: X }).pill;
  assert.equal(early.state, 'ok');
  assert.equal(early.labelKey, 'signed.flowshell.pill.connected');
  const outsider = flowState({ ...base, account: X }).pill;
  assert.equal(outsider.state, 'notInPlan');
  assert.equal('action' in outsider, false);
  assert.equal('action' in none || 'action' in net, false);
});

test('next sentence names the wallet that must sign', () => {
  assert.equal(flowState({ ...base, planValid: false, status: null }).next.key, 'signed.flowshell.next.plan');
  assert.equal(flowState({ ...base, partiesValid: false, status: null }).next.key, 'signed.flowshell.next.wallets');
  assert.equal(flowState({ ...base, status: null }).next.key, 'signed.flowshell.next.review');
  const n = flowState(withStatus(status('valid', 'missing', 'missing'))).next;
  assert.equal(n.key, 'signed.flowshell.next.sign');
  assert.deepEqual({ ...n.params }, { n: 2, role: 'trade' });
  assert.equal(flowState(withStatus(ALL)).next.key, 'signed.flowshell.next.lock');
});

test('exactly one primary button, whatever the input', () => {
  const sts = [null, NONE, status('valid', 'missing', 'missing'), ALL];
  for (const planValid of [false, true]) for (const partiesValid of [false, true]) for (const st of sts) {
    for (const account of [null, H, X]) for (const chainOk of [false, true]) for (const locked of [false, true]) {
      for (const view of [null, 1, 2, 3, 4]) {
        const s = flowState({ plan, planValid, partiesValid, status: st, account, connected: Boolean(account), chainOk, locked, busy: false, expected: st ? expectedFor(st) : null, view });
        assert.ok(s.primary && typeof s.primary.id === 'string' && !Array.isArray(s.primary));
        assert.ok(!s.secondary.some((b) => b.id === s.primary.id), 'primary is not repeated in secondary');
        assert.ok(s.current >= 1 && s.current <= 4);
      }
    }
  }
});

test('the result is frozen, an empty input does not throw and the module is pure', () => {
  const s = flowState(base);
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.done) && Object.isFrozen(s.primary) && Object.isFrozen(s.primary.params));
  assert.ok(Object.isFrozen(s.secondary) && Object.isFrozen(s.secondary[0]) && Object.isFrozen(s.pill) && Object.isFrozen(s.next));
  assert.equal(flowState().current, 1);
  assert.equal(flowState({}).primary.id, 'continue');
  assert.doesNotMatch(src('logic/flow-state.js'), /from 'react'|window\.|localStorage|fetch\(/);
});

test('every key exists in the copy, in the allowed vocabulary', () => {
  const sts = [null, NONE, status('valid', 'missing', 'missing'), ALL];
  for (const planValid of [false, true]) for (const partiesValid of [false, true]) for (const st of sts) {
    for (const account of [null, H, X]) for (const chainOk of [false, true]) for (const locked of [false, true]) {
      const s = flowState({ plan, planValid, partiesValid, status: st, account, connected: Boolean(account), chainOk, locked, expected: st ? expectedFor(st) : null });
      for (const k of keysOf(s)) assert.ok(hasCopy(k), k);
    }
  }
  const mine = Object.entries(COPY).filter(([k]) => k.startsWith('signed.flowshell.'));
  assert.ok(mine.length >= 20);
  for (const [k, v] of mine) {
    assert.doesNotMatch(v, /\b(signer|DAO|beneficiary)\b/i, k);
    assert.doesNotMatch(v, new RegExp(`\\b(${'wa' + 've'}|${'ses' + 'sion'})\\b`, 'i'), k);
  }
  for (const r of ['homeowner', 'trade', 'approver']) assert.ok(hasCopy(`signed.actions.role.${r}`));
});

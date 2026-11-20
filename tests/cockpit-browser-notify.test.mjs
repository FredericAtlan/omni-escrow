// Real browser notifications (Web Notifications API) instead of Push: pure logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { closingNotification, freshNotifications, notificationSupport, notifyBrowser } from '../apps/web/src/logic/browser-notify.js';

test('support: missing, default permission, granted, denied', () => {
  assert.equal(notificationSupport(undefined), 'unsupported');
  assert.equal(notificationSupport({}), 'unsupported');
  const api = (permission) => ({ Notification: Object.assign(function N() {}, { permission, requestPermission() {} }) });
  assert.equal(notificationSupport(api('default')), 'default');
  assert.equal(notificationSupport(api('granted')), 'granted');
  assert.equal(notificationSupport(api('denied')), 'denied');
});

test('Run live: only events that happen while the screen is open notify, and only once', () => {
  const previews = { 'S1.release': { title: 'Trade Paid — escrow #1', body: 'b', escrowId: '1' }, 'S1.proof': { title: 'p', body: 'p', escrowId: '1' } };
  const obs = { 'S1.release': { timestamp: 2000 }, 'S1.proof': { timestamp: 900 } };
  const sent = new Set();
  const first = freshNotifications(previews, obs, { sinceS: 1000, sent });
  assert.deepEqual(first.map((n) => n.title), ['Trade Paid — escrow #1']);
  for (const n of first) sent.add(n.tag);
  assert.deepEqual(freshNotifications(previews, obs, { sinceS: 1000, sent }), []);
  assert.deepEqual(freshNotifications(previews, obs, { sinceS: 5000 }), [], 'an escrow played before the page opened does not notify');
});

test('#/try: release and refund reuse the notifier text', () => {
  const r = closingNotification({ state: 'RELEASED', escrowId: 12, amount: '1 USDC', to: '0x911f2f7457cA964C3903332539B44D6734C468b2' });
  assert.equal(r.title, 'Trade Paid — escrow #12');
  assert.match(r.body, /1 USDC released for escrow #12/);
  const f = closingNotification({ state: 'REFUNDED', escrowId: 12, amount: '1 USDC', to: '0x911f2f7457cA964C3903332539B44D6734C468b2' });
  assert.equal(f.title, 'Homeowner Refunded — escrow #12');
  assert.equal(closingNotification({ state: 'LOCKED', escrowId: 1, amount: 'x', to: '' }), null);
});

test('E5: one notification for 25 escrows says 25 and the amount of each, never one try amount for all', () => {
  const to = '0x911f2f7457cA964C3903332539B44D6734C468b2';
  const many = closingNotification({ state: 'REFUNDED', escrowId: 40, amount: '0.04 USDC', to, count: 25 });
  assert.equal(many.title, 'Homeowner Refunded — escrow #40');
  assert.match(many.body, /25 escrows refunded to the homeowner/);
  assert.match(many.body, /0\.04 USDC each/);
  assert.doesNotMatch(many.body, /\b1 USDC\b/);
  // A single escrow (count missing, 1 or invalid) keeps the notifier's text.
  const one = closingNotification({ state: 'REFUNDED', escrowId: 12, amount: '1 USDC', to });
  for (const count of [1, 0, NaN, '25']) {
    assert.equal(closingNotification({ state: 'REFUNDED', escrowId: 12, amount: '1 USDC', to, count }).body, one.body);
  }
  assert.match(closingNotification({ state: 'RELEASED', escrowId: 40, amount: '0.04 USDC', to, count: 25 }).body, /25 escrows released/);
});

test('notifyBrowser shows nothing without permission, and shows with it', () => {
  const shown = [];
  const N = function N(title, opts) { shown.push([title, opts.tag]); };
  N.requestPermission = () => {};
  N.permission = 'default';
  assert.equal(notifyBrowser({ title: 't', body: 'b', tag: 'x' }, { Notification: N }), false);
  N.permission = 'granted';
  assert.equal(notifyBrowser({ title: 't', body: 'b', tag: 'x' }, { Notification: N }), true);
  assert.deepEqual(shown, [['t', 'x']]);
});

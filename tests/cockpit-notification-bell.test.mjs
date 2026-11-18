// Notification bell of the top bar: the notifications of this visit, newest first, unread count, browser opt-in inside.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { announce, badgeText, createNotificationCenter } from '../apps/web/src/logic/notification-center.js';

const src = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

test('the centre keeps each note once, newest first, and counts the unread ones', () => {
  let clock = 1000;
  const c = createNotificationCenter({ now: () => clock++ });
  assert.equal(c.add({ tag: 'a', title: 'Released', body: 'b' }), true);
  assert.equal(c.add({ tag: 'a', title: 'Released', body: 'b' }), false, 'never twice');
  c.add({ tag: 'b', title: 'Refunded' });
  assert.deepEqual(c.snapshot().notes.map((n) => n.tag), ['b', 'a']);
  assert.equal(c.snapshot().unread, 2);
  c.markRead();
  assert.equal(c.snapshot().unread, 0);
  assert.equal(c.snapshot().notes.length, 2, 'reading keeps the list');
});

test('the list is bounded and listeners hear every change', () => {
  const c = createNotificationCenter({ max: 3 });
  let calls = 0;
  const off = c.subscribe(() => { calls += 1; });
  for (const tag of ['1', '2', '3', '4']) c.add({ tag, title: tag });
  assert.deepEqual(c.snapshot().notes.map((n) => n.tag), ['4', '3', '2']);
  assert.equal(calls, 4);
  off();
  c.add({ tag: '5', title: '5' });
  assert.equal(calls, 4);
});

test('announce records the note and shows the browser notification only when new', () => {
  const c = createNotificationCenter();
  const shown = [];
  assert.equal(announce({ tag: 'x', title: 't' }, { center: c, browser: (n) => shown.push(n.tag) }), true);
  assert.equal(announce({ tag: 'x', title: 't' }, { center: c, browser: (n) => shown.push(n.tag) }), false);
  assert.deepEqual(shown, ['x']);
});

test('badge: nothing without unread, 9+ beyond nine', () => {
  assert.equal(badgeText(0), '');
  assert.equal(badgeText(3), '3');
  assert.equal(badgeText(12), '9+');
});

test('the bell is in the top bar and holds the browser opt-in; no other opt-in on the screens', () => {
  assert.match(src('components/TopBar.jsx'), /<NotificationBell \/>/);
  assert.match(src('components/NotificationBell.jsx'), /<NotifyToggle \/>/);
  for (const f of ['components/ScenarioScreen.jsx', 'components/WalletPanel.jsx']) assert.doesNotMatch(src(f), /NotifyToggle/);
  for (const f of ['components/ScenarioScreen.jsx', 'hooks/useWalletRun.js']) assert.match(src(f), /announce\(note\)/);
});

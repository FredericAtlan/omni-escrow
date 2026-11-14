// "Deadline in 24 h" from subgraph entities, and the live notification plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { DAY_SECONDS, deadlineSoonEvent, findDeadlinesWithin24h } from '../packages/notifier/src/deadline.mjs';
import { buildNotification } from '../packages/notifier/src/message.mjs';
import { escrowToNotifiableEvents, planNotifications } from '../packages/notifier/src/subgraph.mjs';
import { buildStore } from '../packages/subgraph/mock/store.mjs';

const NOW = 1700000000;
const DAO = '0x000000000000000000000000000000000000da0a';
const BEN = '0x000000000000000000000000000000000000be01';
const entity = (id, status, deadline) => ({ id, status, deadline: String(deadline), dao: DAO, beneficiary: BEN, amount: '50000000000' });

test('keeps LOCKED at now+3600; rejects now+90000, expired, RELEASED, REFUNDED', () => {
  const escrows = [
    entity('1', 'LOCKED', NOW + 3600),
    entity('2', 'LOCKED', NOW + 90000),
    entity('3', 'LOCKED', NOW - 10),
    entity('4', 'RELEASED', NOW + 3600),
    entity('5', 'REFUNDED', NOW + 3600),
  ];
  assert.deepEqual(findDeadlinesWithin24h(escrows, NOW).map((e) => e.id), ['1']);
});

test('bounds ]now, now+86400] and VERIFIED state excluded', () => {
  const escrows = [
    entity('a', 'LOCKED', NOW),
    entity('b', 'LOCKED', NOW + 1),
    entity('c', 'LOCKED', NOW + DAY_SECONDS),
    entity('d', 'LOCKED', NOW + DAY_SECONDS + 1),
    entity('e', 'VERIFIED', NOW + 60),
    { id: 'f', status: 'LOCKED', deadline: null },
  ];
  assert.deepEqual(findDeadlinesWithin24h(escrows, NOW).map((e) => e.id), ['b', 'c']);
  assert.throws(() => findDeadlinesWithin24h(null, NOW), /array expected/);
});

test('simulated subgraph fixtures (local-sim.json): LOCKED escrows less than 24 h from their deadline', () => {
  const fixture = JSON.parse(readFileSync(join(ROOT, 'packages', 'subgraph', 'mock', 'fixtures', 'local-sim.json'), 'utf8'));
  // Same entities as those served by the simulated subgraph (packages/subgraph/mock/server.mjs).
  const escrows = [...buildStore(fixture.events, { fallbackDelay: fixture.fallbackDelay }).values()];
  const locked = escrows.filter((e) => e.status === 'LOCKED');
  assert.ok(locked.length > 0, 'at least one LOCKED escrow in the fixture');
  const target = locked[0];
  const now = Number(target.deadline) - 3600;
  const found = findDeadlinesWithin24h(escrows, now);
  assert.ok(found.some((e) => e.id === target.id));
  assert.ok(found.every((e) => e.status === 'LOCKED'));
  const n = buildNotification(deadlineSoonEvent(target), target, { decimals: 6, symbol: 'USDC' });
  assert.equal(n.kind, 'deadline-soon');
  assert.match(n.body, new RegExp(`#${target.id}\\b`));
  assert.equal(n.recipients.length, new Set([target.beneficiary, target.dao].map((a) => a.toLowerCase())).size);
});

test('live plan: fallback release notified only once (FallbackClaimed), refund to the DAO, extensions', () => {
  const tx = (b) => `0x${b.repeat(32)}`;
  const released = { ...entity('6', 'RELEASED', NOW + 10), releasePath: 'FALLBACK', releaseTxHash: tx('a6'), verifyTxHash: tx('b6'), deadlineExtensions: [] };
  const refunded = { ...entity('8', 'REFUNDED', NOW - 10), refundTxHash: tx('d8') };
  const extended = { ...entity('7', 'LOCKED', NOW + 3600), deadlineExtensions: [{ oldDeadline: '1', newDeadline: String(NOW + 3600), txHash: tx('e7') }] };
  const names = escrowToNotifiableEvents(released).map((i) => i.event.name);
  assert.deepEqual(names, ['EscrowVerified', 'FallbackClaimed']);
  const plan = planNotifications([released, refunded, extended], NOW);
  assert.deepEqual(plan.map((p) => p.key.split(':')[0]), ['EscrowVerified', 'FallbackClaimed', 'FundsRefunded', 'DeadlineExtended', 'DeadlineSoon']);
  for (const item of plan) {
    const n = buildNotification(item.event, item.escrow, { decimals: 6, symbol: 'USDC' });
    if (item.event.name === 'FundsRefunded') assert.deepEqual(n.recipients, [DAO]);
    if (item.event.name === 'FallbackClaimed') assert.deepEqual(n.recipients, [BEN]);
  }
  assert.equal(new Set(plan.map((p) => p.key)).size, plan.length, 'unique deduplication keys');
});

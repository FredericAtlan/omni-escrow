// Building the notification for each event (pure module, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotification, toPushPayload } from '../packages/notifier/src/message.mjs';
import { formatAmount, explorerTxUrl, formatTimestamp } from '../packages/notifier/src/format.mjs';

// Fictitious, traceable test data (same shape as packages/subgraph/mock/fixtures/local-sim.json).
const DAO = '0x000000000000000000000000000000000000DA0A';
const BENEFICIARY = '0x000000000000000000000000000000000000BE05';
const TX = `0x${'c1'.repeat(32)}`; // built hash: no hard-coded 64-hex string
const EXPLORER = 'https://explorer.example.test';
const OPTS = { decimals: 6, symbol: 'USDC', explorerBaseUrl: EXPLORER };
const ESCROW = { id: '7', dao: DAO, beneficiary: BENEFICIARY, amount: '50000000000' };

test('FundsReleased: "Grant Funds Released", "50000 USDC", "#7", beneficiary only, explorer cta', () => {
  const n = buildNotification(
    { name: 'FundsReleased', args: { escrowId: '7', beneficiary: BENEFICIARY, amount: '50000000000' }, txHash: TX },
    ESCROW,
    OPTS,
  );
  assert.match(n.title, /Grant Funds Released/);
  assert.match(n.body, /50000 USDC/);
  assert.match(n.body, /#7/);
  assert.deepEqual(n.recipients, [BENEFICIARY.toLowerCase()]);
  assert.equal(n.cta, `${EXPLORER}/tx/${TX}`);
  assert.equal(n.escrowId, '7');
  assert.equal(n.amount, '50000 USDC');
  assert.equal(n.kind, 'released');
  assert.deepEqual(Object.keys(n).sort(), ['amount', 'body', 'cta', 'dates', 'escrowId', 'kind', 'recipients', 'title']);
});

test('cta is null without explorerBaseUrl (or without a valid hash)', () => {
  const event = { name: 'FundsReleased', args: { beneficiary: BENEFICIARY, amount: '50000000000' }, txHash: TX };
  assert.equal(buildNotification(event, ESCROW, { decimals: 6, symbol: 'USDC' }).cta, null);
  assert.equal(buildNotification({ ...event, txHash: 'not-a-hash' }, ESCROW, OPTS).cta, null);
});

test('bigint amount accepted, decimals as a parameter', () => {
  const n = buildNotification({ name: 'FundsReleased', args: { beneficiary: BENEFICIARY, amount: 1234500000n } }, ESCROW, { decimals: 6, symbol: 'USDC' });
  assert.equal(n.amount, '1234.5 USDC');
  assert.equal(formatAmount('50000000000', 6), '50000');
  assert.equal(formatAmount('1', 18), '0.000000000000000001');
  assert.equal(formatAmount(0n, 0), '0');
  assert.throws(() => formatAmount('abc', 6), /invalid amount/);
  assert.throws(() => formatAmount('1', -1), /invalid decimals/);
});

test('FallbackClaimed: funds released, beneficiary, fallback path mentioned', () => {
  const n = buildNotification(
    { name: 'FallbackClaimed', args: { escrowId: '6', beneficiary: BENEFICIARY, amount: '50000000000' }, txHash: TX },
    { ...ESCROW, id: '6' },
    OPTS,
  );
  assert.match(n.title, /Grant Funds Released/);
  assert.match(n.body, /released/);
  assert.match(n.body, /fallback/);
  assert.match(n.body, /#6/);
  assert.deepEqual(n.recipients, [BENEFICIARY.toLowerCase()]);
  assert.equal(n.kind, 'released-fallback');
});

test('FundsRefunded: sent to the DAO only', () => {
  const n = buildNotification(
    { name: 'FundsRefunded', args: { escrowId: '8', dao: DAO, amount: '50000000000' }, txHash: TX },
    { ...ESCROW, id: '8' },
    OPTS,
  );
  assert.deepEqual(n.recipients, [DAO.toLowerCase()]);
  assert.match(n.title, /Refunded/);
  assert.match(n.body, /50000 USDC/);
  assert.match(n.body, /#8/);
  assert.equal(n.cta, `${EXPLORER}/tx/${TX}`);
});

test('EscrowVerified: beneficiary and DAO (read from the escrow entity)', () => {
  const n = buildNotification({ name: 'EscrowVerified', args: { escrowId: '5', verifiedAt: '1700001132' }, txHash: TX }, { ...ESCROW, id: '5' }, OPTS);
  assert.deepEqual(n.recipients, [BENEFICIARY.toLowerCase(), DAO.toLowerCase()]);
  assert.match(n.body, /#5/);
  assert.match(n.body, /50000 USDC/);
});

test('DeadlineExtended: old and new deadline in the body, beneficiary and DAO', () => {
  const n = buildNotification(
    { name: 'DeadlineExtended', args: { escrowId: '7', oldDeadline: '1700003600', newDeadline: '1700010000' }, txHash: TX },
    ESCROW,
    OPTS,
  );
  assert.deepEqual(n.recipients, [BENEFICIARY.toLowerCase(), DAO.toLowerCase()]);
  assert.ok(n.body.includes(formatTimestamp('1700003600')), n.body);
  assert.ok(n.body.includes(formatTimestamp('1700010000')), n.body);
  assert.equal(formatTimestamp(1700003600), '2023-11-14 23:13 UTC');
});

test('DeadlineSoon: beneficiary and DAO, deadline in the body, null cta (no tx)', () => {
  const n = buildNotification({ name: 'DeadlineSoon', args: { deadline: '1700003600' } }, { ...ESCROW, deadline: '1700003600' }, OPTS);
  assert.deepEqual(n.recipients, [BENEFICIARY.toLowerCase(), DAO.toLowerCase()]);
  assert.ok(n.body.includes(formatTimestamp('1700003600')));
  assert.equal(n.cta, null);
  assert.equal(n.kind, 'deadline-soon');
});

test('recipients deduplicated and normalized to lowercase', () => {
  const n = buildNotification({ name: 'EscrowVerified', args: {} }, { ...ESCROW, dao: BENEFICIARY.toLowerCase() }, OPTS);
  assert.deepEqual(n.recipients, [BENEFICIARY.toLowerCase()]);
});

test('errors: event not notifiable, missing recipient or amount', () => {
  assert.throws(() => buildNotification({ name: 'FundsLocked', args: {} }, ESCROW, OPTS), /not notifiable/);
  assert.throws(() => buildNotification({ name: 'FundsReleased', args: { amount: '1' } }, { id: '1' }, OPTS), /no recipient/);
  assert.throws(() => buildNotification({ name: 'EscrowVerified', args: {} }, { id: '1', dao: DAO }, OPTS), /amount missing/);
});

test('Push payload exactly as documented: { notification: { title, body }, payload: { title, body, cta } }', () => {
  const n = buildNotification({ name: 'FundsReleased', args: { beneficiary: BENEFICIARY, amount: '50000000000' }, txHash: TX }, ESCROW, OPTS);
  assert.deepEqual(toPushPayload(n), { notification: { title: n.title, body: n.body }, payload: { title: n.title, body: n.body, cta: n.cta } });
  assert.equal(explorerTxUrl(`${EXPLORER}/`, TX), `${EXPLORER}/tx/${TX}`);
});

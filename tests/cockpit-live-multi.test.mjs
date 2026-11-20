// Run live: scenarios with several escrows (E2 + E2b) and an "until" end bound (config/live-scenarios.json written by
// scripts/live-scenarios.sh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterEventsByEscrows, resolveLiveEscrow } from '../apps/web/src/logic/live-scenarios.js';
import { cockpitQuery } from '../apps/web/src/logic/queries.js';
import { createLiveSource } from '../apps/web/src/logic/sources/live-source.js';

test('M1 — the object form gives every escrow, in order, and the bound', () => {
  const r = resolveLiveEscrow('E2', { E2: { escrows: [6, '7'], until: 1763200000 } });
  assert.equal(r.status, 'mapped');
  assert.equal(r.escrowId, '6');
  assert.deepEqual([...r.escrowIds], ['6', '7']);
  assert.equal(r.until, 1763200000);
});

test('M2 — the number form is still valid (S1, S2): one escrow, no bound', () => {
  const r = resolveLiveEscrow('S1', { S1: 1 });
  assert.deepEqual([...r.escrowIds], ['1']);
  assert.equal(r.until, null);
});

test('M3 — an invalid object form is "not-run", never another escrow', () => {
  for (const v of [{ escrows: [] }, { escrows: [1, 1] }, { escrows: ['x'] }, { escrows: [1], until: -5 }, { escrows: [1], until: 1.5 }, { until: 3 }]) {
    assert.equal(resolveLiveEscrow('S3', { S3: v }).status, 'not-run', JSON.stringify(v));
  }
});

test('M4 — filterEventsByEscrows keeps the wanted escrows and cuts after until', () => {
  const ev = (escrowId, blockTimestamp) => ({ escrowId, blockTimestamp });
  const events = [ev('6', 10), ev('7', 20), ev('70', 20), ev('3', 15), ev('3', 99)];
  assert.deepEqual(filterEventsByEscrows(events, ['6', '7']).map((e) => e.escrowId), ['6', '7']);
  assert.deepEqual(filterEventsByEscrows(events, ['3'], { until: 50 }).map((e) => e.blockTimestamp), [15]);
  assert.deepEqual(filterEventsByEscrows(events, []), []);
});

test('M5 — the query targets exactly the escrows of the scenario', () => {
  assert.match(cockpitQuery(50, { escrowIds: ['6', '7'] }), /where: \{ id_in: \["6", "7"\] \}/);
  assert.match(cockpitQuery(50, { escrowIds: ['3'] }), /where: \{ id: "3" \}/);
  assert.match(cockpitQuery(50, { escrowId: '1' }), /where: \{ id: "1" \}/);
  assert.equal(createLiveSource({ url: 'u', escrowId: '6', escrowIds: ['6', '7'] }).query.includes('id_in'), true);
});

test('M6 — the late CRON refund of an escrow left LOCKED is not part of the scenario', async () => {
  const escrow = {
    id: '3', escrowId: '3', status: 'REFUNDED', amount: '500000', lockTxHash: `0x${'a'.repeat(64)}`, lockedAt: '100',
    refundTxHash: `0x${'b'.repeat(64)}`, closedAt: '900', deadlineExtensions: [],
  };
  const got = [];
  const source = createLiveSource({
    url: 'u', escrowId: '3', until: 500,
    fetch: async () => ({ ok: true, json: async () => ({ data: { escrows: [escrow] } }) }),
  });
  await source.start((e) => got.push(e.name), (err) => assert.fail(err.message));
  source.stop();
  assert.deepEqual(got, ['FundsLocked']);
});

test('M7 — the live script: simulation, confirmations, key never printed, records written', () => {
  const sh = readFileSync(new URL('../scripts/live-scenarios.sh', import.meta.url), 'utf8');
  assert.match(sh, /--dry-run\) DRY=1/);
  for (const s of ['S3', 'S4', 'S5', 'E2', 'E3', 'E6']) assert.match(sh, new RegExp(`play_${s}\\(\\)`));
  assert.match(sh, /config\/live-scenarios\.json/);
  assert.doesNotMatch(sh, /echo[^\n]*PRIVATE_KEY/);
  assert.doesNotMatch(sh, /echo[^\n]*\$third/);
  // B13: the third party's throwaway key goes straight from cast wallet new into a temporary keystore (key_new of
  // scripts/common.sh): it never enters a shell variable, so there is nothing left to blank (formerly third="").
  assert.match(sh, /key_new third_party/);
  assert.doesNotMatch(sh, /\bthird=\$\(/, 'no key captured in a shell variable');
  // every send goes through an operator confirmation
  const sends = (sh.match(/\bcsend(_revert)? "\$/g) || []).length;
  const confirms = (sh.match(/\bconfirm "/g) || []).length;
  assert.ok(sends > 0 && confirms >= sends, `${confirms} confirmations for ${sends} sends`);
});

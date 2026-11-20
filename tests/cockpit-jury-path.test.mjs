// Jury path without a wallet (logic/jury-path.js): three clicks to an explorer page, the wallet and the negative
// proofs as a bonus, each negative proof named as such.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isNegativeProof, JURY_CLICKS, JURY_PLAN_ID, juryPath } from '../apps/web/src/logic/jury-path.js';
import { whatIfModel } from '../apps/web/src/logic/what-if.js';
import { SCENARIOS, scenarioById } from '../apps/web/src/logic/scenarios.js';

const LIVE = JSON.parse(readFileSync(new URL('../config/live-scenarios.json', import.meta.url), 'utf8'));

test('negative proofs: the scenarios that show a refusal or a refund that does not happen', () => {
  assert.deepEqual(SCENARIOS.filter(isNegativeProof).map((s) => s.id), ['S3', 'S4', 'E2', 'E6']);
  assert.equal(isNegativeProof(scenarioById('S1')), false);
  assert.equal(isNegativeProof(scenarioById('E3')), false, 'an extended deadline then a payment is not a negative proof');
  assert.equal(isNegativeProof(null), false);
});

test('path: three clicks, the first one opens our recorded run with its audit window', () => {
  const path = juryPath(LIVE);
  assert.ok(path, 'P1 ran on testnet');
  assert.equal(JURY_CLICKS, 3);
  assert.equal(path.steps.length, JURY_CLICKS);
  assert.equal(path.steps[0].href, `#/scenario/${JURY_PLAN_ID}/real-run?audit=1`);
  assert.ok(path.steps.slice(1).every((s) => !s.href), 'steps 2 and 3 happen on the run screen');
  assert.match(path.lead, /3 clicks/);
  assert.match(path.title, /no wallet/i);
});

test('bonus: "Try to break it" with every negative proof named as such, then the wallet', () => {
  const { bonus } = juryPath(LIVE);
  assert.match(bonus.title, /^Bonus: try to break it$/);
  assert.deepEqual(bonus.proofs.map((p) => p.id), ['S3', 'S4', 'E2', 'E6']);
  for (const p of bonus.proofs) assert.match(p.label, /^Negative proof · /);
  assert.equal(bonus.wallet.label, 'Try with your wallet');
  assert.equal(bonus.wallet.href, '#/plan/new?preset=P1');
});

test('path: absent without a recorded run of the pool project', () => {
  assert.equal(juryPath({}), null);
  assert.equal(juryPath(null), null);
});

test('What if: the negative proofs carry their badge', () => {
  const rows = whatIfModel(SCENARIOS, LIVE).groups.flatMap((g) => g.rows);
  assert.deepEqual(rows.filter((r) => r.negative).map((r) => r.id).sort(), ['E2', 'E6', 'S3', 'S4']);
});

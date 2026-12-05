// Jury path without a wallet (logic/jury-path.js): three clicks to an explorer page, the wallet and the negative
// proofs as a bonus, each negative proof named as such.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { isNegativeProof, JURY_CLICKS, JURY_PLAN_ID, juryPath } from '../apps/web/src/logic/jury-path.js';
import { whatIfModel } from '../apps/web/src/logic/what-if.js';
import { heroCards } from '../apps/web/src/logic/hero-routes.js';
import { SCENARIOS, scenarioById } from '../apps/web/src/logic/scenarios.js';

const LIVE = JSON.parse(readFileSync(new URL('../config/live-scenarios.json', import.meta.url), 'utf8'));

test('negative proofs: the scenarios that show a refusal or a refund that does not happen', () => {
  assert.deepEqual(SCENARIOS.filter(isNegativeProof).map((s) => s.id), ['S3', 'S4', 'E2', 'E6']);
  assert.equal(isNegativeProof(scenarioById('S1')), false);
  assert.equal(isNegativeProof(scenarioById('E3')), false, 'an extended deadline then a payment is not a negative proof');
  assert.equal(isNegativeProof(null), false);
});

test('path: three clicks, the first one is the "Check the proofs" button of a card above, no link in the path', () => {
  const path = juryPath(LIVE);
  assert.ok(path, 'P1 ran on testnet');
  assert.equal(JURY_CLICKS, 3);
  assert.equal(path.steps.length, JURY_CLICKS);
  // 20/11: no link of its own (it repeated the cards); step 1 sends to the 'Check the proofs' button of the cards, which
  // exists (05/12: the section sits under the cards and the button was renamed from 'Real run').
  assert.ok(path.steps.every((s) => !s.href && !s.links), 'no link in the three steps');
  assert.match(path.steps[0].body, /“Check the proofs” on any card/);
  const real = heroCards(LIVE).find((c) => c.id === JURY_PLAN_ID).links.find((l) => l.key === 'proofs');
  assert.equal(real?.label, 'Check the proofs');
  assert.equal(real.href, `#/scenario/${JURY_PLAN_ID}/real-run?audit=1`);
  assert.match(path.lead, /3 clicks/);
  assert.match(path.title, /no wallet/i);
});

test('bonus: "Try to break it" with every negative proof named as such, then "More scenarios" down to the list', () => {
  const { bonus } = juryPath(LIVE);
  assert.match(bonus.title, /^Bonus: try to break it$/);
  assert.deepEqual(bonus.proofs.map((p) => p.id), ['S3', 'S4', 'E2', 'E6']);
  for (const p of bonus.proofs) assert.match(p.label, /^Negative proof · /);
  // 20/11: the wallet link (a repeat of the P1 card) gives way to 'More scenarios', down to the 'What if…?' list.
  assert.equal(bonus.wallet, undefined);
  assert.equal(bonus.more.label, 'More scenarios');
  assert.equal(bonus.more.target, 'what-if-title');
  assert.doesNotMatch(bonus.lead, /wallet/i);
  const read = (...p) => readFileSync(join(ROOT, 'apps', 'web', 'src', ...p), 'utf8');
  assert.match(read('components', 'WhatIfSection.jsx'), /<h2 id="what-if-title"/);
  assert.match(read('components', 'JuryPath.jsx'), /<button type="button" className="jury-path-more" onClick=\{\(\) => scrollToList\(path\.bonus\.more\.target\)\}>/);
});

test('path: absent without a recorded run of the pool project', () => {
  assert.equal(juryPath({}), null);
  assert.equal(juryPath(null), null);
});

test('What if: the negative proofs carry their badge', () => {
  const rows = whatIfModel(SCENARIOS, LIVE).groups.flatMap((g) => g.rows);
  assert.deepEqual(rows.filter((r) => r.negative).map((r) => r.id).sort(), ['E2', 'E6', 'S3', 'S4']);
});

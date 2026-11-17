// Video takes: the 'pool3d' shot opens the 3D page with ?auto&speed=1.5 for 9 s; every other shot keeps its id and
// duration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const SRC = readFileSync(join(ROOT, 'scripts', 'video-takes.mjs'), 'utf8');

/** Shots of the SHOTS table: id → { seconds, url }. */
function shots() {
  const body = SRC.slice(SRC.indexOf('const SHOTS = {'), SRC.indexOf('const CUTS = {'));
  const out = {};
  for (const m of body.matchAll(/^ {2}(\w+): \{\s*seconds: (\d+),[^\n]*/gm)) {
    const url = /\burl: '([^']+)'/.exec(m[0]);
    out[m[1]] = { seconds: Number(m[2]), url: url ? url[1] : null };
  }
  return out;
}

const BEFORE = {
  today: 10, solution: 10, promise: 14, refund: 8, cheat: 12, race: 10, network: 14, outOfGas: 8, technology: 15,
  explorers: 18, scenarios: 10, wallet: 16, proofs: 11, walletMode: 13, next: 6, cta: 5, poolToday: 9, poolPlan: 11,
  poolPaid: 16, poolRefund: 12, poolRelock: 8, poolSummary: 8, whatIf: 12, planYourOwn: 8, poolCta: 4,
};

test("shot 'pool3d': 9 s on pool-3d.html?auto&speed=1.5", () => {
  const all = shots();
  assert.ok(all.pool3d, 'pool3d shot present');
  assert.equal(all.pool3d.seconds, 9);
  assert.equal(all.pool3d.url, 'pool-3d.html?auto&speed=1.5');
  assert.match(SRC, /await p\.goto\(`\$\{BASE\}\/\$\{shot\.url\}`/);
});

test('the other shots are unchanged (same ids, same durations, no URL field)', () => {
  const all = shots();
  const { pool3d, ...others } = all;
  assert.ok(pool3d);
  assert.deepEqual(Object.fromEntries(Object.entries(others).map(([id, s]) => [id, s.seconds])), BEFORE);
  for (const [id, s] of Object.entries(others)) assert.equal(s.url, null, `${id}: unchanged`);
});

test('the cuts are unchanged; --only can record a shot that no cut lists yet', () => {
  const cuts = SRC.slice(SRC.indexOf('const CUTS = {'), SRC.indexOf('// Page helpers.'));
  assert.doesNotMatch(cuts, /pool3d/);
  assert.match(cuts, /\['poolToday', \{ seconds: 9 \}\], \['poolPlan', \{ seconds: 11 \}\], \['poolPaid', \{ seconds: 16 \}\]/);
  assert.match(SRC, /const extra = ONLY \? \[\.\.\.ONLY\]\.filter\(\(id\) => !inCut\.has\(id\) && SHOTS\[id\]\)/);
});

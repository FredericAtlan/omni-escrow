// 3D readability (20/11): sharp phones and bubbles, bubbles readable from far, each phone beside whoever holds it,
// a minus sign on the homeowner's spending.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { poolRun } from '../apps/web/src/pool3d/run-data.js';
import { p1LockDuo, p1PaidDuo, p4DuoData, p4PurchaseDuo, p4RetentionDuo, p4StreamDuo, spent } from '../apps/web/src/pool3d/duos.js';
import { LEVEL_SETTINGS } from '../apps/web/src/pool3d/quality.js';

const src = (f) => readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', f), 'utf8');
const RUN = poolRun.map((s) => ({ ...s, stage: s.title, trade: s.trade ?? '', amount: Number(s.amountRaw ?? 0) }));
const MINUS = '−';

test('signs: what the homeowner spends starts with a minus, what a trade receives with a plus', () => {
  assert.equal(spent('0.30'), `${MINUS}0.30`);
  const budget = RUN.filter((s) => !s.replaces).reduce((a, s) => a + s.amount, 0);
  const paid = RUN.find((s) => s.outcome === 'RELEASED');
  const homes = [p1LockDuo(RUN, budget).home, p1PaidDuo(paid, paid.amount).home];
  const d = p4DuoData();
  homes.push(p4PurchaseDuo(d.purchase).home, p4StreamDuo(d.streams[1], 'x').home, p4RetentionDuo(d.streams[0], 'x').home);
  for (const h of homes) assert.ok(h.big.startsWith(MINUS), `${h.sub}: ${h.big}`);
  assert.ok(p4PurchaseDuo(d.purchase).trade.big.startsWith('+'));
  assert.ok(p4RetentionDuo(d.streams[0], 'x').trade.big.startsWith('+'));
});

test('sharpness: phone screens and bubbles drawn at twice their size; a slow machine keeps at least 1.5 pixels per point', () => {
  assert.match(src('phone.js'), /phoneCanvas\.width = 400 \* SHARP/);
  assert.match(src('phone.js'), /g\.setTransform\(SHARP, 0, 0, SHARP, 0, 0\)/);
  assert.match(src('scene.js'), /c\.width = 1024; c\.height = 256;[^\n]*g\.scale\(2, 2\)/);
  assert.match(src('streams-3d.js'), /c\.width = 1280; c\.height = 384;/);
  assert.equal(LEVEL_SETTINGS.high.pixelRatio, 2);
  assert.equal(LEVEL_SETTINGS.medium.pixelRatio, 2);
  assert.equal(LEVEL_SETTINGS.low.pixelRatio, 1.5);
});

test('far camera: the bubbles above people grow upwards to stay readable', () => {
  assert.match(src('scene.js'), /Math\.min\(1\.8, Math\.max\(1, readableAt\.distanceTo\(cam\.position\) \/ 15\)\)/);
  assert.match(src('scene.js'), /s\.center\.y = 0\.5 \/ f/);
  assert.match(src('replay.js'), /world\.keepReadable\(waitBubble\)/);
  assert.match(src('replay.js'), /world\.updateReadable\(camera\)/);
  assert.equal(src('streams-3d.js').match(/keepReadable\((sprite|pauseSign)\)/g).length, 2);
});

test('phones: the trade side opens beside the trade, not beside the homeowner', () => {
  const r = src('replay.js');
  for (const at of ['pairAt: who', 'pairAt: tradePerson(lockDuo.trade.who)', 'pairAt: site.installer', 'pairAt: streams.person(rs.label)', 'pairAt: streams.person(step.artisan)']) {
    assert.ok(r.includes(at), at);
  }
  assert.match(r, /phoneMoment\(S\.installer2, 'card', \{ \.\.\.duos\.p1RelockDuo\(s\)\.trade/);
  // Fallback: without a person on the site, the duo stays beside the first phone (except a P4 trade that appears, pairAppears).
  assert.match(r, /if \(d\.pair && d\.pairAt && d\.pairAt !== p && \(d\.pairAt\.g\.visible \|\| d\.pairAppears\)\)/);
});

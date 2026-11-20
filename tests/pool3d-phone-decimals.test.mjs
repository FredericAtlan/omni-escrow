// 3D phones (audit v3, M22): an amount of 34 000 base units reads 0.034 on the phones, as in the narration and the
// record, never 0.03. The phones format with duos.js duoAmount (three decimals when the third one counts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { duoAmount } from '../apps/web/src/pool3d/duos.js';

const replay = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'replay.js'), 'utf8');

test('duoAmount keeps the third decimal when it counts', () => {
  assert.equal(duoAmount(34000), '0.034');
  assert.equal(duoAmount('34000'), '0.034');
  assert.equal(duoAmount(300000), '0.30');
  assert.equal(duoAmount(66000), '0.066');
});

test('both phones are drawn with duoAmount, never the two-decimal usdc()', () => {
  const calls = [...replay.matchAll(/createPhone\(world, ([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(calls.length, 2);
  for (const c of calls) assert.equal(c, 'duos.duoAmount');
  // duos.js is loaded before the phones are created.
  assert.ok(replay.indexOf("await import('./duos.js')") < replay.indexOf('createPhone(world'));
});

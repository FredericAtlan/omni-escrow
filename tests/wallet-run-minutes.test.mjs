// Your wallet (audit v3, M25): the duration announced for E4 is the sum of its steps' typical times, never a range
// its own stall step (STALL_AFTER_S, about 6 minutes) already breaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WALLET_SCRIPTS } from '../apps/web/src/logic/wallet-scripts.js';
import { runMinutes, typicalRange } from '../apps/web/src/logic/wallet-timing.js';
import { STALL_AFTER_S } from '../apps/web/src/logic/wallet.js';

test('runMinutes: the sum of the typical ranges, low rounded, high rounded up', () => {
  assert.deepEqual([...runMinutes('S1', ['approve', 'lock'])], [0, 1]);
  assert.deepEqual([...runMinutes('E4', [])], [0, 0]);
  assert.deepEqual([...runMinutes('E4', ['unknown'])], [0, 0]);
});

test('E4: the announced range is computed from its steps and covers the stall', () => {
  const e4 = WALLET_SCRIPTS.E4;
  const actions = e4.actions;
  const expected = runMinutes('E4', ['approve', 'lock', 'stall', 'faucet', 'topup', 'resync', 'watch']);
  assert.deepEqual([...e4.minutes], [...expected]);
  assert.deepEqual([...runMinutes('E4', actions)], [...e4.minutes]);
  const [lo, hi] = e4.minutes;
  assert.ok(lo * 60 >= STALL_AFTER_S, `the low end (${lo} min) is not under the stall alone`);
  const sumHi = ['approve', 'lock', 'stall', 'faucet', 'topup', 'resync', 'watch'].reduce((a, k) => a + typicalRange('E4', k)[1], 0);
  assert.ok(hi * 60 >= sumHi, 'the high end covers every step at its typical high');
  assert.deepEqual([...e4.minutes], [8, 15]);
});

// Replay campaign (scripts/replay-campaign.mjs): units, reproducible order, summary, no key read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { UNITS, parseArgs, planOrder, summarize } from '../scripts/replay-campaign.mjs';

test('campaign: one unit per cockpit scenario (S1 and S2 together), each on an existing script', () => {
  const ids = UNITS.flatMap((u) => (u.id === 'S1S2' ? ['S1', 'S2'] : [u.id])).sort();
  assert.deepEqual(ids, ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'S1', 'S2', 'S3', 'S4', 'S5']);
  for (const u of UNITS) assert.ok(readFileSync(join(ROOT, u.script), 'utf8').startsWith('#!/usr/bin/env bash'), u.script);
});

test('campaign: catalog order, or a shuffle reproducible from its seed (full permutation)', () => {
  assert.deepEqual(planOrder(UNITS, 'seq', 1).map((u) => u.id), UNITS.map((u) => u.id));
  const a = planOrder(UNITS, 'shuffle', 42).map((u) => u.id);
  assert.deepEqual(planOrder(UNITS, 'shuffle', 42).map((u) => u.id), a);
  assert.deepEqual([...a].sort(), UNITS.map((u) => u.id).sort());
  assert.notDeepEqual(planOrder(UNITS, 'shuffle', 43).map((u) => u.id), a);
});

test('campaign: arguments and summary', () => {
  const o = parseArgs(['--order=shuffle', '--seed=7', '--only=s3,e6', '--retry=9', '--dry-run']);
  assert.deepEqual({ ...o }, { order: 'shuffle', seed: 7, only: ['S3', 'E6'], retry: 3, dryRun: true });
  assert.throws(() => parseArgs(['--vite']));
  const s = summarize([{ id: 'S3', ok: true, attempts: 2, durationS: 60 }, { id: 'E4', ok: false, attempts: 2, durationS: 30 }]);
  assert.deepEqual(s, { units: 2, passed: 1, failed: ['E4'], retried: ['S3', 'E4'], durationS: 90 });
});

test('campaign: reads no key and no secrets file', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'replay-campaign.mjs'), 'utf8');
  assert.doesNotMatch(src, /PRIVATE_KEY|testnet\.env|\.config\/omni-escrow|eth_sendRawTransaction/);
});

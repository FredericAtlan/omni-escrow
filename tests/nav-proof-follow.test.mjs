// 18/11 (Fred's feedback): in the cockpit's Proof level, the transactions of the step being replayed are highlighted
// (the one of the moment outlined), the list follows it, and each row names its step (number and title), P1 and P4.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { proofRowsFocus } from '../apps/web/src/logic/plan-proof.js';
import { p4ProofFocus, p4ProofRows } from '../apps/web/src/logic/p4-replay.js';
import { t } from '../apps/web/src/copy/en.js';

const src = (...p) => readFileSync(join(ROOT, 'apps', 'web', 'src', ...p), 'utf8');
const row = (escrowId, step, kind) => ({ escrowId, step, kind });
const P1_ROWS = [row('214', 1, 'lock'), row('214', 1, 'proof'), row('214', 1, 'release'), row('214', 1, 'reactive'),
  row('217', 4, 'lock'), row('217', 4, 'refund'), row('217', 4, 'reactive'), row('219', 4, 'lock'), row('219', 4, 'release')];

test('P1: the transaction of the moment is "now", the rest of its plan step "step", the others nothing', () => {
  assert.deepEqual(proofRowsFocus(P1_ROWS, { event: 'FundsLocked', escrowId: '214' }), ['now', 'step', 'step', 'step', null, null, null, null, null]);
  // A refund is decided by Reactive: its Lasna decision is part of the moment; the re-locked escrow is the same step.
  assert.deepEqual(proofRowsFocus(P1_ROWS, { event: 'FundsRefunded', escrowId: 217 }), [null, null, null, null, 'step', 'now', 'now', 'step', 'step']);
  assert.deepEqual(proofRowsFocus(P1_ROWS, null), P1_ROWS.map(() => null));
  assert.deepEqual(proofRowsFocus(P1_ROWS, { event: 'FundsLocked', escrowId: '999' }), P1_ROWS.map(() => null));
});

test('P4: the row of the last event played is "now" (index 0 is the deposit), its step "step"', () => {
  const record = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8')).liveScenarios.P4R;
  const rows = p4ProofRows(record);
  assert.ok(rows.every((r) => r.stage), 'each transaction names its step');
  assert.deepEqual(p4ProofFocus(rows, 0), rows.map(() => null), 'deposit: nothing yet');
  const f = p4ProofFocus(rows, 3);
  assert.equal(f[2], 'now');
  assert.equal(f.filter((x) => x === 'now').length, 1);
  rows.forEach((r, i) => { if (i !== 2) assert.equal(f[i], r.step === rows[2].step ? 'step' : null); });
});

test('both lists show column heads, the step of each row, the highlight and follow the cursor', () => {
  const levels = src('components', 'PlanLevels.jsx');
  const p4 = src('components', 'StreamPlanScreen.jsx');
  for (const s of [levels, p4]) {
    assert.match(s, /t\('plan\.proof\.col\.tx'\)/);
    assert.match(s, /focusClass\(/);
    assert.match(s, /aria-current=\{/);
  }
  assert.match(levels, /export function useFollowNow\(/);
  assert.match(p4, /useFollowNow\(proofList, proofFocus, level === 3\)/);
  assert.match(p4, /\{r\.step\}\. \{r\.stage \?\? r\.who\}/);
  assert.match(src('components', 'PlanScreen.jsx'), /proofRowsFocus\(proofRows, replaySteps\[cursor\.index\]\?\.observation/);
  assert.match(src('plan.css'), /\.plan-level-row\.is-now \{/);
  assert.deepEqual(['plan.proof.col.tx', 'plan.proof.col.chain', 'plan.proof.col.link'].map((k) => t(k)), ['Transaction', 'Network', 'Proof']);
});

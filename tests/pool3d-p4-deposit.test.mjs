// B11 (18/11) — P4 starts with step 0 'Deposit': the homeowner fills the vault (0 → 1.00 test USDC) before the first
// trade, nobody is paid, in the 3D and in the cockpit (Simulate and Replay); config/stream-scenarios.json unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { changedSince, fileAt, startCommit } from './start-commit.mjs';

import { p4Sequence3d } from '../apps/web/src/pool3d/scenarios-3d.js';
import { clockOnStart, DEPOSIT_SECONDS, depositState } from '../apps/web/src/pool3d/streams-3d.js';
import { p4CockpitSequence, p4DepositStep, p4RecordOf, streamPlanView } from '../apps/web/src/logic/stream-plan.js';
import { p4ReplaySequence } from '../apps/web/src/logic/p4-replay.js';
import { planRows } from '../apps/web/src/pool3d/plan-panel.js';

const rel = 'config/stream-scenarios.json';
const sha = (buf) => createHash('sha256').update(buf).digest('base64url');
const json = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const DEPOSIT = { index: 0, title: 'Deposit', from: 'Homeowner', to: 'vault', amount: '1.00' };
const pick = (o) => ({ index: o.index, title: o.title, from: o.from, to: o.to, amount: o.amount });

test('deposit:the 3D sequence of P4 starts with step 0 Deposit, the vault goes from 0 to 1.00, nobody is paid', () => {
  const seq = p4Sequence3d();
  assert.deepEqual(pick(seq[0]), DEPOSIT);
  assert.equal(seq[0].vaultFrom, '0.00');
  assert.equal(seq[0].vaultTo, '1.00');
  assert.equal(seq[0].pays, 0);
  assert.deepEqual(seq.slice(1).map((s) => s.index), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(DEPOSIT_SECONDS > 0);
  assert.equal(depositState(0).vaultMicro, 0);
  assert.equal(depositState(0).text, 'Vault 0.00 of 1.00');
  assert.equal(depositState(1).text, 'Vault 1.00 of 1.00');
  assert.equal(depositState(1).paidToTrades, 0);
  assert.ok(depositState(0.5).vaultMicro > 0 && depositState(0.5).vaultMicro < depositState(1).vaultMicro);
  const streams = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'streams-3d.js'), 'utf8');
  assert.match(streams, /Step 0 · Deposit/, 'the narration');
  assert.match(streams, /restart\(\) \{ t = 0; dep = 0;/, 'every run starts with the deposit');
  assert.deepEqual(pick({ ...planRows('P4')[0], from: 'Homeowner', to: 'vault', amount: planRows('P4')[0].amount.replace(' test USDC', '') }), DEPOSIT);
});

test('deposit:the cockpit P4 (Simulate and Replay) starts with step 0 Deposit; Simulate is marked Simulated', () => {
  assert.deepEqual(pick(p4DepositStep()), DEPOSIT);
  assert.equal(p4DepositStep().paid, 0);
  assert.equal(p4DepositStep().line, '0 · Deposit · Homeowner → vault · 1.00 test USDC');
  assert.deepEqual(pick(p4CockpitSequence()[0]), DEPOSIT);
  assert.equal(p4CockpitSequence().length, 9);
  const view = streamPlanView();
  assert.equal(view.badge, 'Simulated');
  assert.deepEqual(pick(view.deposit), DEPOSIT);
  const record = p4RecordOf(
    JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8')),
    JSON.parse(readFileSync(join(ROOT, 'config', 'live-scenarios.json'), 'utf8')),
  );
  assert.deepEqual(pick(p4ReplaySequence(record)[0]), DEPOSIT);
  const screen = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'StreamPlanScreen.jsx'), 'utf8');
  assert.match(screen, /view\.deposit\.title/);
  assert.match(screen, /<strong>\{view\.badge\}<\/strong> · \{view\.deposit\.note\}/);
  assert.match(screen, /p4ReplaySequence\(record\)\[0\]/);
});

test('deposit:show(false) then show(true) or play() from zero replays step 0 Deposit (clockOnStart)', () => {
  const end = 100;
  // Back from the planning: hidden then shown again with the sim at 0 and the deposit clock finished → deposit again.
  let c = clockOnStart({ t: 0, dep: DEPOSIT_SECONDS, end }, { on: true, wasVisible: false });
  assert.deepEqual({ ...c }, { t: 0, dep: 0 });
  assert.ok(c.dep < DEPOSIT_SECONDS, 'inDeposit() is true on the first frame after show(true)');
  // play() while the sim is still at 0 (first start) → the deposit first.
  assert.deepEqual({ ...clockOnStart({ t: 0, dep: DEPOSIT_SECONDS, end }, { play: true }) }, { t: 0, dep: 0 });
  // play() at the end → from zero, deposit included.
  assert.deepEqual({ ...clockOnStart({ t: end, dep: DEPOSIT_SECONDS, end }, { play: true }) }, { t: 0, dep: 0 });
  // Pause / resume in the middle of the deposit or of the run: goes on where it was.
  assert.deepEqual({ ...clockOnStart({ t: 0, dep: 1.2, end }, { play: true }) }, { t: 0, dep: 1.2 });
  assert.deepEqual({ ...clockOnStart({ t: 42, dep: DEPOSIT_SECONDS, end }, { play: true }) }, { t: 42, dep: DEPOSIT_SECONDS });
  // show(true) while already visible does not touch the clocks; show(false) neither.
  assert.deepEqual({ ...clockOnStart({ t: 0, dep: DEPOSIT_SECONDS, end }, { on: true, wasVisible: true }) }, { t: 0, dep: DEPOSIT_SECONDS });
  assert.deepEqual({ ...clockOnStart({ t: 0, dep: DEPOSIT_SECONDS, end }, { on: false, wasVisible: true }) }, { t: 0, dep: DEPOSIT_SECONDS });
  // The scene uses it in show() and play().
  const streams = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'streams-3d.js'), 'utf8');
  assert.match(streams, /show\(on\) \{ \(\{ t, dep \} = clockOnStart\(\{ t, dep, end \}, \{ on, wasVisible: root\.visible \}\)\);/);
  assert.match(streams, /play\(\) \{ \(\{ t, dep \} = clockOnStart\(\{ t, dep, end \}, \{ play: true \}\)\);/);
});

// Fingerprint (sha256, base64url) of config/stream-scenarios.json. The test below also checks that the same bytes are
// those of the start commit of this working copy (tests/start-commit.mjs), so the constant is not merely the current file.
const STREAM_SCENARIOS_SHA = 'Q-vFhJ5rCa8SUutcY8LAHoVAVAJiHp9Nd2CpZ_XGhcY';

test('deposit:config/stream-scenarios.json is the file of the start commit (git, committed changes included)', () => {
  const { git, base } = startCommit();
  if (!git) return; // no git (exported tree): the fixed fingerprint below still applies
  assert.equal(sha(fileAt(base, rel)), STREAM_SCENARIOS_SHA, `fingerprint of ${rel} at ${base}`);
  assert.deepEqual(changedSince(base, [rel]), [], `${rel} changed since ${base}`);
});

test('deposit:config/stream-scenarios.json unchanged: 8 steps, 0.45 of materials + 0.55 of labour = 1.00', () => {
  assert.equal(sha(readFileSync(join(ROOT, rel))), STREAM_SCENARIOS_SHA, 'same bytes as the fixed fingerprint');
  const p4 = json.P4 ?? json.scenarios?.P4 ?? Object.values(json).find((v) => v && Array.isArray(v.steps));
  assert.equal(p4.steps.length, 8);
  const toMicro = (v) => Math.round(Number(v) * 1e6);
  const mats = p4.materials.reduce((a, m) => a + toMicro(m.amount), 0);
  const labour = p4.steps.reduce((a, s) => a + toMicro(s.amount ?? s.cap ?? (s.days ?? 0) * (s.rate ?? 0)), 0);
  assert.equal(mats, 450000);
  assert.equal(mats + labour, 1000000, `labour ${labour}`);
});

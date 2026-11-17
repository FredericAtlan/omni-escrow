// The two scenarios of the 3D page play to their end (P1 recorded run with its refunded heating stage, P4 simulated
// with a second landscaper), the opening choices are ranked by freedom with their exact labels, the quality governor
// steps down under 40 frames per second and stays high at 60, damp() converges without overshoot, the sound starts
// muted, and the page sources carry the opening texts, the Simulated mark and only vendored three imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { choices, P4_SOURCE, p4Timeline, playToEnd, SCENARIOS_3D, sourceBadge } from '../apps/web/src/pool3d/scenarios-3d.js';
import { createQualityGovernor, damp, LEVEL_SETTINGS } from '../apps/web/src/pool3d/quality.js';
import { createSound } from '../apps/web/src/pool3d/sound.js';

const POOL3D = join(ROOT, 'apps', 'web', 'src', 'pool3d');
const sources = () => readdirSync(POOL3D).map((name) => ({ name, text: readFileSync(join(POOL3D, name), 'utf8') }));
const all = () => sources().map((s) => s.text).join('\n');

test('playToEnd P1: every stage final, the heating stage refunded by the cron as in the reference outcome', () => {
  const run = playToEnd('P1');
  assert.equal(run.finished, true);
  assert.ok(run.steps.length >= 5);
  for (const s of run.steps) assert.ok(['RELEASED', 'REFUNDED'].includes(s.state), `${s.id}: ${s.state}`);
  const heating = run.steps.find((s) => s.title === 'Filtration, pump & heating');
  assert.equal(heating.state, 'REFUNDED');
  assert.equal(heating.refundedBy, 'cron');
  assert.equal(run.steps.filter((s) => !s.replaces && s.state === 'RELEASED').length, 4, 'four stages approved and paid');
  for (const s of run.steps) assert.ok(s.groups.length > 0);
});

test('playToEnd P4: every step final, the whole budget paid, a second landscaper after the incident, Real testnet run', () => {
  const run = playToEnd('P4');
  assert.equal(run.finished, true);
  assert.equal(run.simulated, false, 'liveScenarios.P4R recorded (run 9, 17/11)');
  assert.equal(run.source, 'Real testnet run');
  assert.equal(run.steps.length, 8);
  assert.ok(run.steps.every((s) => s.state === 'done'));
  assert.equal(run.landscapers, 2);
  assert.equal(run.steps.find((s) => s.n === 8).trade, 'Second landscaper');
  assert.equal(run.paid + run.spent, run.budget, 'the whole budget spent: labour and materials');
  assert.equal(run.vaultLeft, 0);
  assert.throws(() => playToEnd('P9'));
});

test('the P4 timeline is ordered and holds 8 deliveries, the pause, the stop and the replacement', () => {
  const tl = p4Timeline();
  for (let i = 1; i < tl.length; i++) assert.ok(tl[i].at >= tl[i - 1].at);
  assert.equal(tl.filter((e) => e.kind === 'delivery').length, 8);
  for (const k of ['paused', 'stopped', 'replacement']) assert.equal(tl.filter((e) => e.kind === k).length, 1, k);
});

test('choices ranked by freedom with their exact labels; P4 marked by its recorded run', () => {
  const list = choices();
  assert.deepEqual(list.map((c) => c.choiceLabel), ['I pay each trade when its step is done', 'I buy the kit and hire the trades']);
  assert.deepEqual(list.map((c) => c.freedomRank), [1, 2]);
  assert.equal(SCENARIOS_3D.P4.simulated, false);
  assert.equal(sourceBadge('P4'), 'Real testnet run');
  assert.equal(P4_SOURCE, 'Real testnet run');
});

test('quality governor: steps below high under 40 fps, stays high at 60 fps, never goes back up', () => {
  const fast = createQualityGovernor({ threshold: 40, window: 30 });
  for (let i = 0; i < 500; i++) fast.sample(1000 / 60);
  assert.equal(fast.level(), 'high');
  const slow = createQualityGovernor({ threshold: 40, window: 30 });
  for (let i = 0; i < 30; i++) slow.sample(1000 / 30);
  assert.notEqual(slow.level(), 'high');
  for (let i = 0; i < 200; i++) slow.sample(1000 / 30);
  assert.equal(slow.level(), 'low');
  for (let i = 0; i < 500; i++) slow.sample(1000 / 120);
  assert.equal(slow.level(), 'low', 'never back up');
  const changes = [];
  const g = createQualityGovernor({ threshold: 40, window: 10, onChange: (l) => changes.push(l) });
  for (let i = 0; i < 10; i++) g.sample(1000 / 35);
  assert.deepEqual(changes, ['medium']);
  assert.ok(LEVEL_SETTINGS.low.pixelRatio < LEVEL_SETTINGS.high.pixelRatio);
});

test('damp converges to the target without overshoot, whatever the step', () => {
  for (const [from, to] of [[0, 10], [10, -3], [52, 14]]) {
    let v = from;
    for (const dt of [0.016, 0.5, 0.004, 3, 0.1]) {
      const next = damp(v, to, 4, dt);
      assert.ok(Math.abs(next - to) <= Math.abs(v - to), 'closer each step');
      assert.ok(Math.sign(next - to) === Math.sign(from - to) || next === to, 'no overshoot');
      v = next;
    }
    for (let i = 0; i < 400; i++) v = damp(v, to, 4, 1 / 60);
    assert.ok(Math.abs(v - to) < 1e-3, 'converges');
  }
  assert.equal(damp(3, 9, 0, 1), 3);
});

test('sound: muted at start; toggling creates the audio context only on demand', () => {
  let created = 0;
  class FakeCtx {
    constructor() { created += 1; this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    createGain() { return { gain: { value: 0, setTargetAtTime() {} }, connect: (x) => x }; }
    createOscillator() { return { type: '', frequency: { value: 0 }, connect: (x) => x, start() {}, stop() {} }; }
  }
  const s = createSound({ AudioContextCtor: FakeCtx });
  assert.equal(s.muted, true);
  s.coin();
  assert.equal(created, 0, 'no audio before the click');
  assert.equal(s.toggle(), false);
  assert.equal(created, 1);
  s.coin();
  assert.equal(s.toggle(), true);
  assert.equal(createSound().muted, true);
});

test('page sources: opening texts, Change scenario, Simulated for P4, three imports from the vendored copy only', () => {
  const text = all();
  for (const needle of ["'How do you build it?'", "'Change scenario'", "'Simulated'"]) assert.ok(text.includes(needle), needle);
  const html = readFileSync(join(ROOT, 'apps', 'web', 'pool-3d.html'), 'utf8');
  assert.match(html, /id="change"[^>]*>Change scenario</);
  assert.match(html, /id="opening"/);
  assert.match(html, /id="medallion"/);
  assert.match(html, /id="sound"[^>]*>🔇 Sound off</);
  for (const { name, text: src } of sources()) {
    for (const m of src.matchAll(/^import\b[^;]*?\bfrom '([^']+)'|\bimport\('([^']+)'\)/gm)) {
      const spec = m[1] ?? m[2];
      assert.ok(spec.startsWith('.') || /^three(\/addons\/[\w/]+\.js)?$/.test(spec), `${name}: ${spec}`);
    }
    assert.doesNotMatch(src, /https?:\/\/(?!www\.w3\.org)/, `${name}: no URL`);
  }
  // The 'three' name resolves to the vendored copy only (vite alias).
  const vite = readFileSync(join(ROOT, 'apps', 'web', 'vite.config.js'), 'utf8');
  assert.match(vite, /find: \/\^three\$\/, replacement: fileURLToPath\(new URL\('\.\/vendor\/three\/build\/three\.module\.js'/);
  assert.match(vite, /find: \/\^three\\\/addons\\\/\/, replacement: `\$\{fileURLToPath\(new URL\('\.\/vendor\/three\/examples\/jsm\/'/);
  // P4 in 3D: the pause sign, the second landscaper and the Simulated mark on screen.
  const streams = readFileSync(join(POOL3D, 'streams-3d.js'), 'utf8');
  assert.match(streams, /pauseLabel\(\)/);
  assert.match(streams, /SIMULATED/);
  assert.match(readFileSync(join(POOL3D, 'replay.js'), 'utf8'), /import\('\.\/streams-3d\.js'\)/);
});

test('the medallion is folded by default on phones and is the same SVG plan (no second WebGL context)', () => {
  const opening = readFileSync(join(POOL3D, 'opening.js'), 'utf8');
  assert.match(opening, /setMedal\(!phone\)/);
  // The medallion is the SVG plan of blueprint.js in its medallion variant, titled 'Plan · <step>'.
  assert.match(opening, /renderPlanSvg\(\{ variant: 'medallion', lit: groups/);
  assert.match(opening, /title\.textContent = medallionTitle\(step\)/);
  const replay = readFileSync(join(POOL3D, 'replay.js'), 'utf8');
  assert.match(replay, /chrome\.setPlan\(groups, title\)/, 'the step in progress redraws the medallion');
  assert.doesNotMatch(all(), /new THREE\.WebGLRenderer[\s\S]*new THREE\.WebGLRenderer/, 'one WebGL context');
});

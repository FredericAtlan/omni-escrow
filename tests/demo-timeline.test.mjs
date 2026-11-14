// Demo schedule: first step < 2 s, end ≤ 90 s and step order, steady pace, the S1-then-S2 tour replays DEMO_TIMELINE
// on the scenario screen with key-free pre-filled data, and docs/DEMO.md agrees.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { scanText } from '../scripts/check-repo.mjs';
import {
  buildScriptTimeline, DEMO_END_MS, DEMO_SECONDS, DEMO_STEPS, DEMO_TIMELINE, FIRST_STEP_MS, INTRO_MS, OUTRO_MS,
  stepStartOffsets, totalDurationMs,
} from '../apps/web/src/logic/demo-script.js';
import { DEMO_DATA } from '../apps/web/src/logic/demo-data.js';
import { scenarioById } from '../apps/web/src/logic/scenarios.js';
import { chapterTimeline, createLiveWatchdog, resumeSchedule, TOUR_CHAPTERS, TOUR_STEP_TIMEOUT_MS } from '../apps/web/src/logic/tour.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const BUDGET_MS = DEMO_SECONDS * 1000;

/** Simulated clock and scheduler (no real wait). */
function harness() {
  let now = 0;
  let queue = [];
  const schedule = (fn, ms) => {
    const job = { fn, at: now + ms, cancelled: false };
    queue.push(job);
    return () => { job.cancelled = true; };
  };
  const advance = (ms) => {
    const until = now + ms;
    for (;;) {
      queue = queue.filter((j) => !j.cancelled).sort((a, b) => a.at - b.at);
      const job = queue[0];
      if (!job || job.at > until) break;
      queue.shift();
      now = job.at;
      job.fn();
    }
    now = until;
  };
  return { schedule, advance, clock: () => now, pending: () => queue.filter((j) => !j.cancelled).length };
}

/**
 * Tour schedule as the scenario screen plays it: chapters S1 then S2 end to end, each catalogue step at its time
 * (chapterTimeline). Returns the steps with their global time.
 */
function tourSchedule() {
  let offset = 0;
  const out = [];
  for (const chapter of TOUR_CHAPTERS) {
    const scenario = scenarioById(chapter.scenarioId);
    const tl = chapterTimeline(scenario, chapter.script);
    scenario.steps.forEach((step, i) => out.push({ chapter: chapter.phase, step, atMs: offset + tl.at[i] }));
    offset += tl.endMs;
  }
  return { steps: out, endMs: offset };
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const intervals = (timeline) => timeline.slice(1).map((e, i) => e.atMs - timeline[i].atMs);

// ---------- First step ----------

test('first DEMO_TIMELINE step less than 2,000 ms after the click (no initial wait)', () => {
  assert.ok(DEMO_TIMELINE[0].atMs < 2000, `first step at ${DEMO_TIMELINE[0].atMs} ms`);
  assert.equal(DEMO_TIMELINE[0].atMs, FIRST_STEP_MS);
  // The tour reveals the first S1 step at the same time (scenario screen, chapter schedule).
  const first = chapterTimeline(scenarioById(TOUR_CHAPTERS[0].scenarioId), TOUR_CHAPTERS[0].script).at[0];
  assert.equal(first, FIRST_STEP_MS);
  assert.ok(first < 2000);
});

// ---------- End and order ----------

test('last step ≤ 90,000 ms, end of the run ≤ 90 s, sorted schedule', () => {
  assert.equal(DEMO_SECONDS, 90);
  assert.ok(DEMO_TIMELINE.at(-1).atMs <= BUDGET_MS, `last step at ${DEMO_TIMELINE.at(-1).atMs} ms`);
  assert.ok(DEMO_END_MS <= BUDGET_MS, `end at ${DEMO_END_MS} ms`);
  assert.equal(DEMO_END_MS, FIRST_STEP_MS + totalDurationMs(DEMO_STEPS));
  assert.ok(INTRO_MS + DEMO_END_MS + OUTRO_MS <= BUDGET_MS, 'opening + run + closing ≤ 90 s');
  for (let i = 1; i < DEMO_TIMELINE.length; i += 1) assert.ok(DEMO_TIMELINE[i].atMs > DEMO_TIMELINE[i - 1].atMs, 'strictly sorted');
  assert.deepEqual(DEMO_TIMELINE.map((e) => e.atMs), stepStartOffsets(DEMO_STEPS));
  assert.ok(Object.isFrozen(DEMO_TIMELINE) && DEMO_TIMELINE.every((e) => Object.isFrozen(e)), 'pure frozen data');
});

test('order: success path then refund path, steps in the expected order', () => {
  // path = tour phase, stage = schedule label (copy keys timeline.*).
  assert.deepEqual(DEMO_TIMELINE.map((e) => e.path), ['success', 'success', 'success', 'refund', 'refund']);
  assert.deepEqual(DEMO_TIMELINE.map((e) => e.id), DEMO_STEPS.map((s) => s.id));
  const inOrder = (text, words) => {
    let from = 0;
    for (const w of words) {
      const at = text.indexOf(w, from);
      assert.ok(at >= 0, `"${w}" missing or out of order in "${text}"`);
      from = at + w.length;
    }
  };
  const success = DEMO_TIMELINE.filter((e) => e.path === 'success').map((e) => e.stage).join(' | ');
  inOrder(success, ['lock', 'merge', 'signed proof', 'Reactive reaction', 'release', 'funds received']);
  const refund = DEMO_TIMELINE.filter((e) => e.path === 'refund').map((e) => e.stage).join(' | ');
  inOrder(refund, ['lock', 'deadline', 'automatic refund']);
  assert.deepEqual(DEMO_TIMELINE.map((e) => e.expectedState), ['LOCKED', 'VERIFIED', 'RELEASED', 'LOCKED', 'REFUNDED']);
  // Event names read from the frozen ABI (packages/contracts/abi/*.json), not copied.
  const dir = join(ROOT, 'packages', 'contracts', 'abi');
  const names = new Set();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    for (const item of JSON.parse(readFileSync(join(dir, f), 'utf8'))) if (item.type === 'event') names.add(item.name);
  }
  for (const e of DEMO_TIMELINE) assert.ok(names.has(e.event), `${e.id}: ${e.event} missing from the frozen ABI`);
});

test('buildScriptTimeline: shorter budget → schedule compressed under the budget; invalid inputs rejected', () => {
  assert.deepEqual(buildScriptTimeline(DEMO_SECONDS), DEMO_TIMELINE);
  const short = buildScriptTimeline(30);
  assert.equal(short.length, DEMO_TIMELINE.length);
  assert.ok(short[0].atMs < 2000);
  assert.ok(short.at(-1).atMs <= 30_000);
  assert.deepEqual(short.map((e) => e.id), DEMO_TIMELINE.map((e) => e.id));
  assert.throws(() => buildScriptTimeline(0), TypeError);
});

// ---------- Steady pace ----------

test('steady pace: no interval > 2 × median or > 12 s; the last step stays on screen for a comparable time', () => {
  const gaps = intervals(DEMO_TIMELINE);
  assert.ok(gaps.length >= 4);
  const med = median(gaps);
  for (const g of gaps) {
    assert.ok(g > 0);
    assert.ok(g <= 2 * med, `interval ${g} ms > 2 × median ${med} ms`);
    assert.ok(g <= 12_000, `interval ${g} ms > 12 s`);
  }
  assert.ok(DEMO_END_MS - DEMO_TIMELINE.at(-1).atMs <= 2 * med, 'no final dead time');
});

test('mutation: a 9 s initial dead time or a 20 s gap is detected', () => {
  const late = DEMO_TIMELINE.map((e) => ({ ...e, atMs: e.atMs + 9000 }));
  assert.ok(!(late[0].atMs < 2000), 'late start detected');
  const holed = DEMO_TIMELINE.map((e, i) => ({ ...e, atMs: e.atMs + (i >= 3 ? 20_000 : 0) }));
  const gaps = intervals(holed);
  assert.ok(gaps.some((g) => g > 12_000 || g > 2 * median(gaps)), 'gap detected');
});

// ---------- Tour ----------

test('tour S1 then S2: event steps at the DEMO_TIMELINE times, end = DEMO_END_MS ≤ 90 s', () => {
  const tour = tourSchedule();
  assert.deepEqual(TOUR_CHAPTERS.map((c) => c.scenarioId), ['S1', 'S2'], 'playlist of two catalogue scenarios');
  assert.deepEqual(TOUR_CHAPTERS.map((c) => c.titleKey), ['chapter.tour.success', 'chapter.tour.refund']);
  const evented = tour.steps.filter((s) => s.step.event !== null);
  assert.deepEqual(evented.map((s) => s.step.event), DEMO_TIMELINE.map((e) => e.event));
  assert.deepEqual(evented.map((s) => s.atMs), DEMO_TIMELINE.map((e) => e.atMs), 'identical schedule');
  assert.deepEqual(evented.map((s) => s.chapter), DEMO_TIMELINE.map((e) => e.path));
  assert.deepEqual(evented.map((s) => s.step.state), DEMO_TIMELINE.map((e) => e.expectedState));
  assert.equal(tour.endMs, DEMO_END_MS);
  assert.ok(tour.endMs <= BUDGET_MS);
  // S2 waiting step (no event): between the lock and the refund, without lengthening the tour.
  const wait = tour.steps.find((s) => s.step.id === 'S2.deadline');
  const lock = tour.steps.find((s) => s.step.id === 'S2.lock');
  const refund = tour.steps.find((s) => s.step.id === 'S2.refund');
  assert.ok(lock.atMs < wait.atMs && wait.atMs < refund.atMs, `wait at ${wait.atMs} ms`);
  for (let i = 1; i < tour.steps.length; i += 1) assert.ok(tour.steps[i].atMs > tour.steps[i - 1].atMs, 'strictly sorted');
  // Invalid inputs rejected; a script with no matching step is rejected.
  assert.throws(() => chapterTimeline(null, TOUR_CHAPTERS[0].script), TypeError);
  assert.throws(() => chapterTimeline(scenarioById('S1'), []), TypeError);
  assert.throws(() => chapterTimeline(scenarioById('S1'), TOUR_CHAPTERS[1].script), TypeError);
});

test('real run with no step: switch after exactly 15 s; a received step re-arms the timeout; a single switch', () => {
  assert.equal(TOUR_STEP_TIMEOUT_MS, 15000);
  const h = harness();
  const timeouts = [];
  const dog = createLiveWatchdog({ schedule: h.schedule, clock: h.clock, onTimeout: (x) => timeouts.push({ ...x, at: h.clock() }) });
  assert.equal(dog.progress(0, 'S1.lock'), true);
  assert.equal(dog.progress(0, 'S1.lock'), false, 'same number of steps: the timeout is not re-armed');
  h.advance(14999);
  assert.deepEqual(timeouts, [], 'no switch before the timeout');
  assert.equal(dog.waitedMs(), 14999);
  assert.equal(dog.progress(1, 'S1.proof'), true, 'new step: timeout re-armed');
  h.advance(14999);
  assert.deepEqual(timeouts, []);
  h.advance(1);
  assert.deepEqual(timeouts, [{ stepId: 'S1.proof', reason: 'timeout', at: 29999 }]);
  assert.equal(dog.armed(), false);
  h.advance(60000);
  assert.equal(timeouts.length, 1, 'a single switch');
  // stop(): no more switch (end of the real run, manual switch, unmount).
  dog.progress(2, 'S1.release');
  dog.stop();
  h.advance(60000);
  assert.equal(timeouts.length, 1);
  assert.equal(h.pending(), 0);
  assert.throws(() => createLiveWatchdog({ schedule: h.schedule }), TypeError);
  assert.throws(() => createLiveWatchdog({ schedule: h.schedule, clock: h.clock, timeoutMs: 0 }), TypeError);
});

test('resume in Simulate: switch at the click → same schedule; after 15 s of waiting → pending step at once, budget kept', () => {
  const s1 = chapterTimeline(scenarioById('S1'), TOUR_CHAPTERS[0].script);
  assert.deepEqual(resumeSchedule(s1.at, 0, 0), [...s1.at], 'immediate switch: schedule unchanged');
  // Lock received in a real run, then 15 s without proof: lock at once, proof at once, release 12 s later.
  const resumed = resumeSchedule(s1.at, 1, TOUR_STEP_TIMEOUT_MS);
  assert.deepEqual(resumed, [0, 0, s1.at[2] - s1.at[1]]);
  // Time already spent on the step counts: the tour does not get longer.
  const elapsedLive = s1.at[0] + TOUR_STEP_TIMEOUT_MS;
  const end = elapsedLive + resumed.at(-1) + (s1.endMs - s1.at.at(-1));
  assert.ok(end <= s1.endMs + TOUR_STEP_TIMEOUT_MS, `chapter S1: ${end} ms`);
  assert.ok(end - s1.endMs + DEMO_END_MS <= BUDGET_MS, 'full tour ≤ 90 s even with a switch');
  // Manual switch 3 s after a step: the next one keeps the rest of its display time.
  assert.deepEqual(resumeSchedule(s1.at, 1, 3000), [0, s1.at[1] - s1.at[0] - 3000, s1.at[2] - s1.at[0] - 3000]);
  assert.deepEqual(resumeSchedule([], 0, 0), []);
});

test('pre-filled demo data (DAO, beneficiary, amount, signer) with no key and no input', () => {
  for (const k of ['dao', 'beneficiary', 'amount', 'signer']) assert.ok(DEMO_DATA[k], `${k} pre-filled`);
  for (const k of Object.keys(DEMO_DATA)) assert.doesNotMatch(k, /private|mnemonic|secret|seed|key/i, k);
  for (const v of Object.values(DEMO_DATA)) {
    if (typeof v === 'string') assert.doesNotMatch(v, /^(0x)?[0-9a-fA-F]{64}$/, 'no 32-byte value');
  }
  for (const rel of ['apps/web/src/logic/demo-data.js', 'apps/web/src/logic/demo-script.js', 'apps/web/src/logic/graph-fit.js']) {
    assert.deepEqual(scanText(rel, read(rel)), [], `${rel}: secret scan`);
  }
  // One-click start: no keyboard input in the tour or in the command bar.
  for (const f of ['TourScreen.jsx', 'CommandBar.jsx', 'ScenarioPicker.jsx']) {
    const src = read('apps', 'web', 'src', 'components', f);
    assert.doesNotMatch(src, /<input\b|<textarea\b|onKey(Down|Up|Press)/, f);
  }
});

// ---------- docs/DEMO.md ----------

test('docs/DEMO.md: script shots = schedule durations, sum ≤ 90 s, schedule documented', () => {
  const md = read('docs', 'DEMO.md');
  const start = md.search(/^## Demo script/m);
  const rest = md.slice(start + 3);
  const script = md.slice(start, start + 3 + rest.search(/^## /m));
  const rows = script.split('\n')
    .filter((l) => /^\|/.test(l.trim()))
    .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
    .filter((c) => /^\d+$/.test(c[1] ?? ''));
  const total = rows.reduce((s, c) => s + Number(c[1]), 0);
  assert.ok(total <= DEMO_SECONDS, `script: ${total} s`);
  assert.equal(total * 1000, INTRO_MS + DEMO_END_MS + OUTRO_MS, 'opening + run + closing');
  for (const step of DEMO_STEPS) {
    const row = rows.find((c) => c[2] === `\`${step.id}\``);
    assert.ok(row, step.id);
    assert.equal(Number(row[1]) * 1000, step.durationMs, `${step.id}: shot duration`);
  }
  // Schedule table: each step at its time (s).
  for (const e of DEMO_TIMELINE) {
    assert.match(md, new RegExp(`^\\| ${e.atMs / 1000} \\| \`${e.id}\``, 'm'), `${e.id} at ${e.atMs / 1000} s`);
  }
  assert.match(md, new RegExp(`^\\| ${DEMO_END_MS / 1000} \\| end of the run`, 'm'));
  assert.match(md, /from the click/);
});

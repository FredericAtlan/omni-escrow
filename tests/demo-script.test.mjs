// Demo script: calibration, no keyboard input, key-free data, docs/DEMO.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { scanSecrets, scanText } from '../scripts/check-repo.mjs';
import { ethers } from '../scripts/paid-on-merge/proof.mjs';
import {
  DEMO_SECONDS, DEMO_STEPS, INTRO_MS, OUTRO_MS, REFUND_STEPS, SUCCESS_STEPS, shortestStepMs, totalDurationMs,
} from '../apps/web/src/logic/demo-script.js';
import { DEMO_DATA, demoAddress, demoDataFor, formatDemoAmount } from '../apps/web/src/logic/demo-data.js';
import { DEFAULT_DURATION, REPLAY_STEP_MS } from '../apps/web/src/logic/animation.js';
import { DEFAULT_STEP_MS } from '../apps/web/src/logic/sources/sim-source.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const WEB_SRC = ['apps', 'web', 'src'];
const STATES = ['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED'];

/** Event names read from the frozen ABI files (packages/contracts/abi/*.json), no copied list. */
function abiEventNames() {
  const dir = join(ROOT, 'packages', 'contracts', 'abi');
  const names = new Set();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    for (const e of JSON.parse(readFileSync(join(dir, file), 'utf8'))) if (e.type === 'event') names.add(e.name);
  }
  return names;
}

// ---------- Calibration ----------

test('demoSeconds = 90 and total duration of both paths ≤ 90,000 ms', () => {
  assert.equal(DEMO_SECONDS, 90);
  const total = totalDurationMs(SUCCESS_STEPS) + totalDurationMs(REFUND_STEPS);
  assert.ok(total <= 90_000, `step duration ${total} ms`);
  assert.ok(total + INTRO_MS + OUTRO_MS <= DEMO_SECONDS * 1000, 'opening + steps + closing ≤ 90 s');
  assert.equal(totalDurationMs(DEMO_STEPS), total);
  assert.equal(totalDurationMs([]), 0);
  assert.throws(() => totalDurationMs(null), TypeError);
});

test('success path: LOCKED → VERIFIED → RELEASED in order; refund path: reaches REFUNDED', () => {
  assert.deepEqual(SUCCESS_STEPS.map((s) => s.expectedState), ['LOCKED', 'VERIFIED', 'RELEASED']);
  assert.equal(REFUND_STEPS[0].expectedState, 'LOCKED');
  assert.equal(REFUND_STEPS.at(-1).expectedState, 'REFUNDED');
  assert.ok(!REFUND_STEPS.some((s) => s.expectedState === 'RELEASED'), 'a refunded escrow is never released');
  for (const s of DEMO_STEPS) {
    assert.ok(STATES.includes(s.expectedState), `${s.id}: state ${s.expectedState}`);
    assert.equal(typeof s.id, 'string');
    assert.ok(s.label.length > 0);
    assert.ok(Number.isInteger(s.durationMs) && s.durationMs > 0, `${s.id}: duration`);
  }
  assert.equal(new Set(DEMO_STEPS.map((s) => s.id)).size, DEMO_STEPS.length, 'unique ids');
  assert.deepEqual(DEMO_STEPS.map((s) => s.phase), [...SUCCESS_STEPS.map(() => 'success'), ...REFUND_STEPS.map(() => 'refund')]);
});

test('every script event exists in packages/contracts/abi/*.json (read from the files)', () => {
  const names = abiEventNames();
  assert.ok(names.size > 0);
  for (const s of DEMO_STEPS) assert.ok(names.has(s.event), `${s.id}: ${s.event} missing from the frozen ABI`);
  assert.deepEqual(SUCCESS_STEPS.map((s) => s.event), ['FundsLocked', 'MilestoneVerified', 'FundsReleased']);
  assert.deepEqual(REFUND_STEPS.map((s) => s.event), ['FundsLocked', 'FundsRefunded']);
});

test('animation durations derived from the script (no scattered constants)', () => {
  assert.equal(DEFAULT_DURATION, Math.round(shortestStepMs() * 0.15));
  assert.equal(DEFAULT_STEP_MS, REPLAY_STEP_MS);
  // A step leaves time for all its edge animations (FundsReleased: two chained edges).
  for (const s of DEMO_STEPS) assert.ok(2 * DEFAULT_DURATION < s.durationMs, `${s.id}: animation longer than the step`);
  const anim = read(...WEB_SRC, 'logic', 'animation.js');
  assert.match(anim, /from '\.\/demo-script\.js'/);
  assert.doesNotMatch(anim, /DEFAULT_DURATION = \d/);
  assert.doesNotMatch(read(...WEB_SRC, 'logic', 'sources', 'sim-source.js'), /DEFAULT_STEP_MS = \d/);
});

// ---------- No keyboard input ----------

const UI_FILES = ['App.jsx', ...[
  'TourScreen.jsx', 'TourTimer.jsx', 'ScenarioPicker.jsx', 'ScenarioCard.jsx', 'ScenarioScreen.jsx', 'CommandBar.jsx',
  'StepsLevel.jsx', 'ProofLevel.jsx', 'StoryLevel.jsx', 'LiveUnavailable.jsx', 'ModeSwitch.jsx',
].map((f) => join('components', f))];

test('tour, home, scenario screen and App: no <input>, no <textarea>, no keyboard input', () => {
  for (const rel of UI_FILES) {
    const src = read(...WEB_SRC, rel);
    assert.doesNotMatch(src, /<input\b/i, `${rel}: <input>`);
    assert.doesNotMatch(src, /<textarea\b/i, `${rel}: <textarea>`);
    assert.doesNotMatch(src, /contentEditable/i, `${rel}: contentEditable`);
    assert.doesNotMatch(src, /onKey(Down|Up|Press)/, `${rel}: keyboard handler`);
    assert.doesNotMatch(src, /\bprompt\(/, `${rel}: prompt()`);
  }
});

// "Play the demo" (home) starts the tour in one click; the mode switch (Simulate / Real run) picks the data source
// and Play runs the scenario in that mode.
test('the tour starts with no further input on #/tour (no button in the header: everything starts from the cards); Play / Replay run the scenario in the chosen mode', () => {
  const picker = read(...WEB_SRC, 'components', 'ScenarioPicker.jsx');
  assert.doesNotMatch(picker, /onPlayTour/);
  // The tour replays the scenario screen (S1 then S2): starts with no further input, each chapter plays on mount,
  // one-click Replay, tour timer.
  const tour = read(...WEB_SRC, 'components', 'TourScreen.jsx');
  assert.match(tour, /useEffect\(\(\) => \{\s*launch\(\);\s*\}, \[launch\]\);/, 'starts with no further input');
  assert.match(tour, /<ScenarioScreen\b[\s\S]*tour=\{tourProps\}/, 'the tour replays the scenario screen');
  assert.match(tour, /onReplay: launch/, 'Replay restarts the whole tour');
  const screenSrc = read(...WEB_SRC, 'components', 'ScenarioScreen.jsx');
  assert.match(screenSrc, /if \(view\.mode !== 'live'\) playSimulate\(\);\s*else if \(liveDisabled !== null\) autoSwitch\('no_url'\);\s*else startLive\(true\);/,
    'each chapter plays on mount');
  assert.match(screenSrc, /onClick=\{tour\.onReplay\}>\s*<Icon name="replay"/, 'one-click Replay');
  assert.match(screenSrc, /\{inTour && <TourTimer timer=\{tour\.timer\} \/>\}/, 'tour timer only');
  assert.match(read(...WEB_SRC, 'components', 'TourTimer.jsx'), /formatTimer\(timerElapsedMs\(timer, now\)\)/);
  const bar = read(...WEB_SRC, 'components', 'CommandBar.jsx');
  assert.match(bar, /<ModeSwitch\b/);
  assert.match(bar, /onClick=\{onPlay\}/);
  assert.match(bar, /t\(done \? 'run\.replay' : 'run\.play'\)/);
  const screen = read(...WEB_SRC, 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /const play = useCallback\(\(\) => \(view\.mode === 'live' \? startLive\(true\) : playSimulate\(\)\)/);
});

// ---------- Key-free data ----------

const HEX64 = /(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const BIP39 = ethers.wordlists.en;

/** True if the text contains 12 consecutive words of the English BIP-39 list (shape of a mnemonic). */
function hasMnemonic(text) {
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let run = 0;
  for (const w of words) {
    run = BIP39.getWordIndex(w) >= 0 ? run + 1 : 0;
    if (run >= 12) return true;
  }
  return false;
}

test('mnemonic detector: a generated BIP-39 phrase is detected (mutation)', () => {
  const phrase = ethers.Wallet.createRandom().mnemonic.phrase;
  assert.ok(hasMnemonic(`const seed = '${phrase}';`));
  assert.ok(!hasMnemonic('The DAO locks the funds and then the proof is submitted.'));
});

test('demo-data.js and paid-on-merge.yml: no 64-character hex string, no mnemonic', () => {
  for (const rel of [join(...WEB_SRC, 'logic', 'demo-data.js'), join('.github', 'workflows', 'paid-on-merge.yml')]) {
    const text = read(rel);
    assert.deepEqual(text.match(HEX64) ?? [], [], `${rel}: 32-byte value`);
    assert.ok(!hasMnemonic(text), `${rel}: mnemonic`);
    assert.deepEqual(scanText(rel, text), [], `${rel}: secret scan`);
  }
});

test('local-sim.json: the only 32-byte values are public hashes (txHash, proofHash)', () => {
  const rel = join('packages', 'subgraph', 'mock', 'fixtures', 'local-sim.json');
  const text = read(rel);
  assert.deepEqual(scanText(rel, text), []);
  assert.ok(!hasMnemonic(text));
  const offenders = [];
  (function walk(node, key) {
    if (Array.isArray(node)) node.forEach((v) => walk(v, key));
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, k);
    else if (typeof node === 'string' && /^(0x)?[0-9a-fA-F]{64}$/.test(node) && !['txHash', 'proofHash'].includes(key)) offenders.push(key);
  })(JSON.parse(text), null);
  assert.deepEqual(offenders, []);
  assert.doesNotMatch(text, /private|mnemonic|secret/i);
});

test('DEMO_DATA: fictitious public addresses, no key property; repository secret scan green', () => {
  for (const k of Object.keys(DEMO_DATA)) assert.doesNotMatch(k, /private|mnemonic|secret|seed|key/i, k);
  for (const k of ['dao', 'beneficiary', 'signer', 'amount', 'deadlineOffsetSec', 'escrowLabel']) assert.ok(k in DEMO_DATA, k);
  for (const k of ['dao', 'beneficiary', 'signer']) assert.match(DEMO_DATA[k], /^0x0{20,}[0-9a-f]{1,20}$/, `${k} fictitious and readable`);
  assert.equal(new Set([DEMO_DATA.dao, DEMO_DATA.beneficiary, DEMO_DATA.signer]).size, 3);
  assert.ok(DEMO_DATA.refundDeadlineOffsetSec < DEMO_DATA.deadlineOffsetSec, 'accelerated deadline for the refund');
  assert.equal(formatDemoAmount(), '50,000 USDC', 'English format');
  assert.equal(demoAddress('da0a').length, 42);
  assert.throws(() => demoAddress('xyz'), TypeError);
  assert.equal(demoDataFor('sim'), DEMO_DATA);
  assert.equal(demoDataFor('live', null), null);
  const live = demoDataFor('live', { name: 'FundsLocked', args: { dao: demoAddress('d1'), beneficiary: demoAddress('b1'), amount: '7' } });
  assert.equal(live.dao, demoAddress('d1'));
  assert.equal(live.signer, null);
});

/** Demo files (scanned even if not yet tracked by git). */
const DEMO_FILES = [
  'apps/web/src/logic/demo-data.js', 'apps/web/src/logic/demo-script.js', 'apps/web/src/logic/tour.js',
  'apps/web/src/logic/relative-time.js', 'apps/web/src/logic/animation.js', 'apps/web/src/logic/sources/sim-source.js',
  'apps/web/src/components/CockpitGraph.jsx', 'apps/web/src/components/TourScreen.jsx', 'apps/web/src/components/TourTimer.jsx',
  'apps/web/src/components/ScenarioScreen.jsx', 'apps/web/src/App.jsx', 'apps/web/src/styles.css',
  'packages/subgraph/mock/fixtures/local-sim.json', 'packages/contracts/test/ProofDigestVector.t.sol',
  'scripts/paid-on-merge/proof.mjs', 'scripts/paid-on-merge/submit-proof.mjs', '.github/workflows/paid-on-merge.yml',
  'tests/fixtures/proof-digest-vector.json', 'docs/DEMO.md', 'docs/RUNBOOK.md',
];

test('existing secret scan (rules and baseline of scripts/check-repo.mjs): no detection in the demo files', () => {
  const baseline = JSON.parse(read('config', 'secret-scan-baseline.json'));
  assert.deepEqual(baseline, [], 'baseline unchanged: no exemption added');
  const TEMPLATE = /^export [A-Z_]+=<[^>]+>$/;
  for (const rel of DEMO_FILES) {
    const lines = read(rel).split('\n');
    const found = scanText(rel, lines.join('\n'))
      .filter((f) => !(f.rule === 'sponsor-env-assignment' && TEMPLATE.test(lines[f.line - 1].trim())));
    assert.deepEqual(found, [], `${rel}: secret scan detection`);
  }
  // Tracked files: the only tolerated detections are the `export NAME=<...>` templates of the runbook live loop
  // (locked by tests/runbook-live-loop.test.mjs); none targets a private key or a demo file.
  const tracked = scanSecrets({ cwd: ROOT });
  for (const f of tracked) {
    assert.equal(f.rule, 'sponsor-env-assignment', `${f.file}:${f.line} ${f.rule}`);
    assert.equal(f.file, 'docs/RUNBOOK.md', `${f.file}:${f.line}`);
    const line = read('docs', 'RUNBOOK.md').split('\n')[f.line - 1];
    assert.match(line.trim(), /^export [A-Z_]+=<[^>]+>$/, `template expected, not a value: line ${f.line}`);
  }
});

// ---------- docs/DEMO.md ----------

function section(md, title) {
  const start = md.search(new RegExp(`^## ${title}`, 'm'));
  if (start < 0) return null;
  const rest = md.slice(start + 3);
  const next = rest.search(/^## /m);
  return md.slice(start, next < 0 ? md.length : start + 3 + next);
}

/** Markdown table rows whose 2nd column is a duration in seconds: [{ cells, seconds }]. */
function timedRows(text) {
  return text.split('\n')
    .filter((l) => /^\|/.test(l.trim()))
    .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
    .filter((cells) => /^\d+$/.test(cells[1] ?? ''))
    .map((cells) => ({ cells, seconds: Number(cells[1]) }));
}

test('docs/DEMO.md: success, refund, Simulate, video shot list, live procedure sections', () => {
  const md = read('docs', 'DEMO.md');
  for (const title of ['Demo script', 'Simulate mode', 'Video shot list', 'Live procedure']) {
    assert.ok(section(md, title), `section "${title}" missing`);
  }
  const script = section(md, 'Demo script');
  assert.match(script, /^### Success path/m);
  assert.match(script, /^### Refund path/m);
  assert.match(script, /paid on merge/);
  assert.match(script, /timer/i);
  assert.match(script, /CRON/);
  const simulate = section(md, 'Simulate mode');
  assert.match(simulate, /Simulate\*\* then \*\*Play/);
  assert.match(simulate, /(one|a single) click/i);
  const live = section(md, 'Live procedure');
  for (const name of ['VITE_SUBGRAPH_URL', 'PROOF_SIGNER_PRIVATE_KEY', 'RPC_URL', 'PROOF_VERIFIER_ADDRESS', 'ESCROW_ID']) {
    assert.ok(live.includes(name), `${name} missing from the live procedure`);
  }
  assert.doesNotMatch(md, /0x[0-9a-fA-F]{40}/, 'no hard-coded address');
  assert.match(md, /keccak256/);
});

test('durations per shot: script ≤ 90 s (aligned with demo-script.js), video < 180 s', () => {
  const md = read('docs', 'DEMO.md');
  const script = timedRows(section(md, 'Demo script'));
  assert.ok(script.length >= DEMO_STEPS.length, 'at least one shot per step');
  const scriptTotal = script.reduce((s, r) => s + r.seconds, 0);
  assert.ok(scriptTotal <= DEMO_SECONDS, `script: ${scriptTotal} s`);
  // Each step of the timed script has its shot, with the same duration (column 3 = step id).
  for (const step of DEMO_STEPS) {
    const row = script.find((r) => r.cells[2] === `\`${step.id}\``);
    assert.ok(row, `shot of step ${step.id} missing`);
    assert.equal(row.seconds * 1000, step.durationMs, `${step.id}: shot duration ≠ demo-script.js`);
  }
  const video = timedRows(section(md, 'Video shot list'));
  assert.ok(video.length >= 5);
  const videoTotal = video.reduce((s, r) => s + r.seconds, 0);
  assert.ok(videoTotal < 180, `video: ${videoTotal} s`);
});

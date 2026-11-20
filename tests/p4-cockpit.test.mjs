// P4 "I buy the kit and hire the trades" in the cockpit and the 3D page, with and without a recorded run P4R.
// Without P4R (today: deployments/testnet.json has none), P4 stays in Simulate. With the synthetic fixture
// (tests/fixtures/p4r-sample.json, made-up hashes generated at run time), P4 switches to Real run: no 'Simulated'
// mention, proof links built by logic/explorers.js, no 0x address in any displayed text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { p4Mode, p4RecordOf, p4RealRunView } from '../apps/web/src/logic/p4-real-run.js';
import { buildP4Run, p4Run } from '../apps/web/src/pool3d/run-data.js';
import { P4_MARK } from '../apps/web/src/pool3d/streams-3d.js';
import { txUrl } from '../apps/web/src/logic/explorers.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const CONFIG = JSON.parse(read('config/live-scenarios.json'));
const DEPLOYMENT = JSON.parse(read('deployments/testnet.json'));
const ADDRESS = /0x[0-9a-fA-F]{40}/;

/** Fixture with every "fixture-…" transaction label replaced by a synthetic, deterministic 32-byte hash. */
function fixtureWithHashes() {
  const rec = JSON.parse(read('tests/fixtures/p4r-sample.json'));
  let n = 0;
  const hashes = new Map();
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    if (typeof v === 'string' && v.startsWith('fixture-')) {
      if (!hashes.has(v)) hashes.set(v, `0x${(++n).toString(16).padStart(2, '0').repeat(32)}`);
      return hashes.get(v);
    }
    return v;
  };
  return walk(rec);
}

/** Every displayed string of a view (link targets excluded: they are hrefs, not text). */
function displayed(v, out = []) {
  if (Array.isArray(v)) v.forEach((x) => displayed(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k !== 'url') displayed(x, out); }
  else if (typeof v === 'string') out.push(v);
  return out;
}

test('config/live-scenarios.json declares P4 with its title, pointing to liveScenarios.P4R', () => {
  assert.deepEqual(CONFIG.P4, { title: 'I buy the kit and hire the trades', run: 'P4R' });
});

// Run 9 on Sepolia (17/11) recorded liveScenarios.P4R: the deployment now shows the real run.
test('with the recorded P4R, P4 is a Real run in the cockpit and in the 3D page', () => {
  assert.ok(DEPLOYMENT.liveScenarios?.P4R, 'P4R recorded by scripts/live-p4.sh');
  assert.equal(p4Mode(DEPLOYMENT, CONFIG), 'real');
  const view = p4RealRunView(p4RecordOf(DEPLOYMENT, CONFIG));
  assert.equal(view.badge, 'Real run');
  assert.equal(view.steps.length, 8);
  assert.equal(p4Run.simulated, false);
  assert.equal(P4_MARK, 'Real run');
});

test('without P4R, P4 stays in Simulate in the cockpit and in the 3D page', () => {
  const none = { ...DEPLOYMENT, liveScenarios: {} };
  assert.equal(p4Mode(none, CONFIG), 'simulate');
  assert.equal(p4RecordOf(none, CONFIG), null);
  assert.equal(p4RealRunView(null), null);
  const sim = buildP4Run({ deployments: { liveScenarios: {} }, scenarios: CONFIG });
  assert.equal(sim.simulated, true);
  assert.equal(sim.marker, 'Simulated');
  // A P4R without the config entry is not read either.
  assert.equal(p4Mode({ liveScenarios: { P4R: fixtureWithHashes() } }, {}), 'simulate');
});

test('with the P4R fixture, P4 is a Real run: 8 steps, no "Simulated", proof links from explorers.js, no 0x shown', () => {
  const rec = fixtureWithHashes();
  const deployment = { liveScenarios: { P4R: rec } };
  assert.equal(p4Mode(deployment, CONFIG), 'real');
  const view = p4RealRunView(p4RecordOf(deployment, CONFIG));
  assert.equal(view.mode, 'real');
  assert.equal(view.badge, 'Real run');
  assert.equal(view.steps.length, 8);
  const texts = displayed(view);
  assert.ok(!texts.some((s) => /Simulated/.test(s)), 'no Simulated mention');
  assert.ok(!texts.some((s) => ADDRESS.test(s)), 'no 0x string displayed');
  // Landscaper paused by Reactive, then the second landscaper.
  const garden = view.steps[7];
  assert.equal(garden.streams.length, 2);
  assert.equal(garden.streams[0].pausedText, 'Paused by Reactive · no check-in');
  assert.equal(garden.streams[1].label, 'Second landscaper');
  // Every link is the explorers.js link of a recorded hash.
  const links = [...view.steps.flatMap((s) => [...s.proofs, ...s.streams.flatMap((x) => x.proofs)]), ...view.materials.map((m) => m.proof)];
  assert.ok(links.length >= 8 + 6 * 3);
  for (const l of links) {
    const hash = l.url.split('/tx/')[1];
    assert.equal(l.url, txUrl('sepolia', hash));
  }
  // The 3D page uses the recorded run and drops the Simulated marker.
  const p4 = buildP4Run({ deployments: deployment, scenarios: CONFIG });
  assert.equal(p4.simulated, false);
  assert.equal(p4.marker, null);
  assert.equal(p4.view.steps.length, 8);
});

test('a label that looks like an address is never displayed', () => {
  const rec = fixtureWithHashes();
  rec.streams[1].beneficiaryLabel = `0x${'1'.repeat(40)}`;
  const view = p4RealRunView(p4RecordOf({ liveScenarios: { P4R: rec } }, CONFIG));
  assert.equal(view.steps[7].streams[0].label, 'Landscaper', 'falls back on the role');
  assert.ok(!displayed(view).some((s) => ADDRESS.test(s)));
});

test('cockpit screen switches to the recorded run when P4R exists; the 3D page reads run-data.js', () => {
  const screen = read('apps/web/src/components/StreamPlanScreen.jsx');
  // One decision (audit, M13): logic/stream-plan.js streamPlanShown reads P4R (p4RecordOf, p4RealRunView).
  assert.match(screen, /const shown = useMemo\(\(\) => streamPlanShown\(\{ deployment, config \}\)/);
  assert.match(read('apps/web/src/logic/stream-plan.js'), /const record = p4RecordOf\(deployment, config\);\n  const view = record \? p4RealRunView\(record\) : null;/);
  assert.match(screen, /if \(!shown\.simulated\) return <StreamPlanRecorded /);
  assert.doesNotMatch(screen.slice(screen.indexOf('function StreamPlanRecorded'), screen.indexOf('export default')), /Simulated|plan\.P4\.badge'/);
  const streams3d = read('apps/web/src/pool3d/streams-3d.js');
  assert.match(streams3d, /import \{ p4Run \} from '\.\/run-data\.js'/);
  assert.doesNotMatch(streams3d, /\$\{SIMULATED\}/, 'every 3D text goes through P4_MARK');
});

// Run 9 (17/11): the pause for absence is recorded as a stream event and as a Reactive callback, with one transaction.
test('the recorded run shows each transaction once: the Reactive pause replaces the event with the same hash', () => {
  const view = p4RealRunView(p4RecordOf(DEPLOYMENT, CONFIG));
  for (const st of view.steps) {
    const urls = [...st.proofs, ...st.streams.flatMap((s) => s.proofs)].map((p) => p.url);
    assert.equal(new Set(urls).size, urls.length, `step ${st.n}: one link per transaction`);
  }
  const landscaper = view.steps.find((s) => s.n === 8).streams.find((s) => s.pausedText);
  assert.ok(landscaper.proofs.some((p) => p.kind === 'pauseForAbsence'));
  assert.ok(!landscaper.proofs.some((p) => p.kind === 'paused'));
});

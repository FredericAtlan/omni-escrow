// Cockpit polish at 1280×720: relative dates, no date before 2026, fitView with margin,
// Push toast on release and on refund.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { formatAbsoluteUtc, formatRelative } from '../apps/web/src/logic/relative-time.js';
import { fixtureToEvents, simulateScenario } from '../apps/web/src/logic/sources/sim-source.js';
import { DEMO_DATA } from '../apps/web/src/logic/demo-data.js';
import { DEMO_SECONDS } from '../apps/web/src/logic/demo-script.js';
import { initialState, reducer } from '../apps/web/src/logic/cockpit-reducer.js';
import { initialToastState, notificationsByStep, pushToastReducer } from '../apps/web/src/logic/push-toast.js';
import { stepAnimation } from '../apps/web/src/logic/scenario-run.js';
import { scenarioById } from '../apps/web/src/logic/scenarios.js';
import { chapterTimeline, TOUR_CHAPTERS } from '../apps/web/src/logic/tour.js';
import { STATE } from '../apps/web/src/logic/escrow-states.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const FIXTURE_PATH = ['packages', 'subgraph', 'mock', 'fixtures', 'local-sim.json'];
const fixture = JSON.parse(read(...FIXTURE_PATH));
/** 2026-11-12 10:00:00 UTC (injected clock). */
const NOW_MS = Date.UTC(2026, 10, 12, 10, 0, 0);
const NOW_SEC = NOW_MS / 1000;
const Y2026 = Date.UTC(2026, 0, 1) / 1000;
const DEC2026 = Date.UTC(2026, 11, 1) / 1000;

// English texts (copy keys time.justNow, time.ago, time.in, time.unit.day).
test('formatRelative(now − 120 s, now) = "2 min ago"; other steps', () => {
  assert.equal(formatRelative(NOW_SEC - 120, NOW_MS), '2 min ago');
  assert.equal(formatRelative(NOW_SEC - 3, NOW_MS), 'just now');
  assert.equal(formatRelative(NOW_SEC - 45, NOW_MS), '45 s ago');
  assert.equal(formatRelative(NOW_SEC - 3 * 3600 - 10, NOW_MS), '3 h ago');
  assert.equal(formatRelative(NOW_SEC - 2 * 86400, NOW_MS), '2 d ago');
  assert.equal(formatRelative(NOW_SEC + 15, NOW_MS), 'in 15 s');
  assert.equal(formatRelative(NOW_SEC + 7 * 86400, NOW_MS), 'in 7 d');
  assert.equal(formatRelative(0, NOW_MS), '—');
  assert.equal(formatRelative('abc', NOW_MS), '—');
  assert.equal(formatAbsoluteUtc(NOW_SEC), '2026-11-12 10:00:00 UTC');
});

/** Every timestamp of the fixture: event timestamps and time arguments. */
function fixtureTimes() {
  const out = [];
  for (const e of fixture.events) {
    out.push(['timestamp', e.timestamp]);
    for (const k of ['deadline', 'verifiedAt', 'oldDeadline', 'newDeadline']) if (e.args?.[k] !== undefined) out.push([k, Number(e.args[k])]);
  }
  return out;
}

test('local-sim.json: no date before 2026 (November 2026), structure unchanged', () => {
  const times = fixtureTimes();
  assert.ok(times.length > fixture.events.length);
  for (const [k, t] of times) {
    assert.ok(Number.isInteger(t) && t >= Y2026, `${k} = ${t} before 2026`);
    assert.ok(new Date(t * 1000).getUTCFullYear() === 2026, `${k} = ${t} outside 2026`);
  }
  for (const e of fixture.events) assert.ok(e.timestamp < DEC2026, 'events of November 2026');
  assert.doesNotMatch(read(...FIXTURE_PATH), /\b2023\b|\b1700\d{6}\b/);
  assert.deepEqual(Object.keys(fixture), ['description', 'source', 'v1Source', 'simulated', 'fallbackDelay', 'events']);
  for (const e of fixture.events) assert.deepEqual(Object.keys(e), ['contract', 'event', 'args', 'txHash', 'blockNumber', 'logIndex', 'timestamp']);
  // The fallback claim stays after verifiedAt + fallbackDelay (uniform shift).
  const verified = fixture.events.find((e) => e.event === 'EscrowVerified' && e.args.escrowId === '6');
  const claim = fixture.events.find((e) => e.event === 'FallbackClaimed');
  assert.ok(claim.timestamp >= Number(verified.args.verifiedAt) + Number(fixture.fallbackDelay));
});

// The tour replays the typed fixtures of S1 and S2 (local-sim.json, escrows 1 and 2) on the scenario screen.
const tourReplay = (chapter) => simulateScenario(scenarioById(chapter.scenarioId), { [scenarioById(chapter.scenarioId).fixture]: fixture });

test('tour: simulated observations of S1 and S2 dated November 2026, never before 2026; S2 deadline passed at refund', () => {
  for (const chapter of TOUR_CHAPTERS) {
    const replay = tourReplay(chapter);
    assert.equal(replay.available, true, chapter.scenarioId);
    const obs = Object.values(replay.observations).filter((o) => o && o.event); // wait step: no event
    assert.ok(obs.length > 0);
    for (const o of obs) assert.ok(o.timestamp >= Y2026 && o.timestamp < DEC2026, `${chapter.scenarioId} ${o.event}: ${o.timestamp}`);
  }
  const s2 = tourReplay(TOUR_CHAPTERS[1]).observations;
  const terms = fixture.events.find((e) => e.event === 'EscrowTermsSet' && e.args.escrowId === s2['S2.lock'].escrowId);
  assert.ok(Number(terms.args.deadline) <= s2['S2.refund'].timestamp, 'refund after the deadline');
  for (const ev of fixtureToEvents(fixture)) assert.ok(ev.blockTimestamp >= Y2026, `${ev.name}#${ev.escrowId}`);
});

// Framing: the XYFlow fitView (relative margin, observed left overflow) is replaced by the
// explicit viewport of computeFit (logic/graph-fit.js), margin in px > 0 and bounded zoom; same requirements.
test('CockpitGraph.jsx: framing with margin > 0, bounded zoom, re-framing on resize', async () => {
  const src = read('apps', 'web', 'src', 'components', 'CockpitGraph.jsx');
  const { FIT_MARGIN_PX, GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM } = await import('../apps/web/src/logic/graph-fit.js');
  assert.doesNotMatch(src, /^\s*fitView\s*$/m, 'no fitView prop competing with the computed viewport');
  assert.match(src, /defaultViewport=\{defaultViewport\}/);
  assert.ok(FIT_MARGIN_PX > 0, `marge ${FIT_MARGIN_PX}`);
  assert.ok(GRAPH_MIN_ZOOM >= 0.5 && GRAPH_MIN_ZOOM <= GRAPH_MAX_ZOOM, 'readable nodes: minimal zoom ≥ 0.5');
  assert.match(src, /minZoom=\{GRAPH_MIN_ZOOM\}/);
  assert.match(src, /maxZoom=\{GRAPH_MAX_ZOOM\}/);
  assert.match(src, /useNodesInitialized\(\)/);
  assert.match(src, /setViewport\(viewport, /);
  const css = read('apps', 'web', 'src', 'styles.css');
  assert.match(css, /@media \(max-width: 1280px\)/, 'mise en page 1280×720');
  assert.match(css, /\.command-bar\s*\{/);
  assert.match(css, /\.tour-chapter\s*\{/);
  assert.match(css, /\.step-row\s*\{/);
});

test('tour: graph and notification on release (S1) then on refund (S2), no hash in Simulate', () => {
  let cockpit = initialState('sim');
  let toasts = initialToastState();
  const seenToasts = [];
  let elapsed = 0;
  for (const chapter of TOUR_CHAPTERS) {
    const scenario = scenarioById(chapter.scenarioId);
    const { observations } = tourReplay(chapter);
    const timeline = chapterTimeline(scenario, chapter.script);
    scenario.steps.forEach((step, i) => {
      const action = stepAnimation(step, observations[step.id]);
      if (!action) return;
      // Same action as ScenarioScreen.playSimulate: the fixture hash never reaches the graph.
      const sim = action.event ? { ...action, event: { ...action.event, txHash: null }, now: elapsed + timeline.at[i] } : action;
      cockpit = reducer(cockpit, sim);
      const before = toasts.toasts;
      toasts = pushToastReducer(toasts, sim);
      if (toasts.toasts !== before && toasts.toasts[0]) seenToasts.push({ event: sim.event.name, toast: toasts.toasts[0] });
    });
    elapsed += timeline.endMs;
  }
  assert.ok(elapsed <= DEMO_SECONDS * 1000, `tour: ${elapsed} ms`);
  assert.equal(cockpit.escrows['1'].state, STATE.RELEASED);
  assert.equal(cockpit.escrows['2'].state, STATE.REFUNDED);
  assert.ok(cockpit.log.every((e) => !e.txHash), 'no transaction hash on the graph in Simulate');
  assert.deepEqual(seenToasts.map((x) => x.event).filter((n) => n === 'FundsReleased' || n === 'FundsRefunded'), ['FundsReleased', 'FundsRefunded']);
  const released = seenToasts.find((x) => x.event === 'FundsReleased').toast.notification;
  const refunded = seenToasts.find((x) => x.event === 'FundsRefunded').toast.notification;
  assert.equal(released.kind, 'released');
  assert.match(released.title, /Grant Funds Released/);
  assert.match(released.body, /50000 USDC/);
  assert.deepEqual(released.recipients, [DEMO_DATA.beneficiary]);
  assert.equal(refunded.kind, 'refunded');
  assert.deepEqual(refunded.recipients, [DEMO_DATA.dao]);
  assert.equal(released.cta, null, 'simulation: no fabricated explorer link');
  assert.equal(refunded.cta, null);
  // Step annotation: the scenario screen, replayed by the tour, computes the per-step preview.
  const [s1, s2] = TOUR_CHAPTERS.map((c) => scenarioById(c.scenarioId));
  const notes1 = notificationsByStep(s1.steps, tourReplay(TOUR_CHAPTERS[0]).observations, { simulated: true });
  const notes2 = notificationsByStep(s2.steps, tourReplay(TOUR_CHAPTERS[1]).observations, { simulated: true });
  assert.ok(notes1['S1.release'], 'preview on release');
  assert.ok(notes2['S2.refund'], 'preview on refund');
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /notificationsByStep\(scenario\.steps\.slice\(0, sim\.revealed\), sim\.observations, \{ simulated: true \}\)/);
  assert.match(screen, /notifications=\{notifications\}/);
  assert.match(read('apps', 'web', 'src', 'components', 'TourScreen.jsx'), /<ScenarioScreen\b/);
});

test('proof: UTC block time at level 3 (the log and the separate step trail of the tour are removed)', () => {
  assert.ok(!existsSync(join(ROOT, 'apps', 'web', 'src', 'components', 'StepTrail.jsx')), 'the tour replays the scenario screen');
  const proof = read('apps', 'web', 'src', 'components', 'ProofLevel.jsx');
  assert.match(proof, /formatAbsoluteUtc\(obs\?\.timestamp\)/, 'UTC block time at level 3');
});

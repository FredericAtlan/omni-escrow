// "Play the demo" tour unified with the scenario screen:
// playlist of two catalog scenarios (S1 then S2) played as two chapters on ScenarioScreen, one click,
// no keyboard; timer and automatic switch to Simulate in the tour only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';
import { HOME, parseRoute, routeHash, TOUR } from '../apps/web/src/logic/routes.js';
import { scenarioById } from '../apps/web/src/logic/scenarios.js';
import { COMPARISON } from '../apps/web/src/logic/comparison.js';
import { firstUnsettled, settledCount } from '../apps/web/src/logic/scenario-run.js';
import { resolveLiveEscrow } from '../apps/web/src/logic/live-scenarios.js';
import {
  currentChapter, formatTimer, hasTimer, initialTourState, liveHoldMs, switchBannerKey, timerElapsedMs, TOUR_CHAPTERS,
  TOUR_SEQUENCE, tourReducer,
} from '../apps/web/src/logic/tour.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const WEB = ['apps', 'web', 'src'];
const component = (f) => read(...WEB, 'components', f);

test('#/tour route: tour; hash round trip', () => {
  assert.equal(parseRoute('#/tour'), TOUR);
  assert.equal(routeHash(TOUR), '#/tour');
  assert.equal(parseRoute('#/tours'), HOME);
});

test('chapters: S1 then S2 of the catalog, chapter.tour.* titles, Live escrows from config/live-scenarios.json', () => {
  assert.deepEqual([...TOUR_SEQUENCE], ['S1', 'S2']);
  for (const chapter of TOUR_CHAPTERS) {
    assert.ok(scenarioById(chapter.scenarioId), `${chapter.scenarioId} in the catalog`);
    assert.ok(t(chapter.titleKey) && t(chapter.titleKey) !== chapter.titleKey, chapter.titleKey);
    assert.ok(Object.isFrozen(chapter));
  }
  assert.equal(t('chapter.tour.success'), 'Success path: paid on approval');
  // Run live of the tour = Run live of the scenario screen: each chapter reads the escrow of its scenario.
  const mapping = JSON.parse(read('config', 'live-scenarios.json'));
  for (const chapter of TOUR_CHAPTERS) {
    const plan = resolveLiveEscrow(chapter.scenarioId, mapping);
    assert.equal(plan.status, 'mapped', `${chapter.scenarioId} played on testnet`);
  }
  assert.equal(liveHoldMs(TOUR_CHAPTERS[0].script), TOUR_CHAPTERS[0].script.at(-1).durationMs);
  assert.equal(liveHoldMs([]), 0);
});

test('tourReducer: start, next chapter, end; timer frozen at the end', () => {
  let s = initialTourState();
  assert.equal(hasTimer(s), false);
  assert.equal(currentChapter(s), null);
  assert.equal(tourReducer(s, { type: 'chapterDone', now: 5 }), s, 'without a tour: no effect');
  s = tourReducer(s, { type: 'start', now: 1000, mode: 'simulate', liveAvailable: true });
  assert.equal(s.active, true);
  assert.equal(s.mode, 'simulate');
  assert.equal(s.switched, null);
  assert.equal(currentChapter(s).scenarioId, 'S1');
  assert.equal(hasTimer(s), true);
  assert.equal(timerElapsedMs(s.timer, 3500), 2500);
  s = tourReducer(s, { type: 'chapterDone', now: 37000 });
  assert.equal(s.index, 1);
  assert.equal(s.scenarioId, 'S2');
  assert.equal(s.done, false);
  s = tourReducer(s, { type: 'chapterDone', now: 63000 });
  assert.equal(s.done, true);
  assert.equal(s.index, 1);
  assert.equal(s.timer.endedAt, 63000);
  assert.equal(timerElapsedMs(s.timer, 999999), 62000, 'timer stopped at the end');
  assert.equal(formatTimer(62000), '01:02');
  assert.equal(tourReducer(s, { type: 'chapterDone', now: 70000 }), s, 'a single end');
  assert.equal(tourReducer(s, { type: 'unknown' }), s);
  assert.equal(tourReducer(s, null), s);
  assert.ok(Object.isFrozen(s));
});

test('tourReducer: automatic switch announced (banner), Simulate for the rest of the tour', () => {
  // Live requested but unavailable from the start (no VITE_SUBGRAPH_URL).
  const noUrl = tourReducer(initialTourState(), { type: 'start', now: 0, mode: 'live', liveAvailable: false });
  assert.equal(noUrl.mode, 'simulate');
  assert.deepEqual({ ...noUrl.switched }, { reason: 'no_url', stepId: null, bannerKey: 'live.switched' });
  // Live available, then subgraph late: switch on timeout.
  let s = tourReducer(initialTourState(), { type: 'start', now: 0, mode: 'live', liveAvailable: true });
  assert.equal(s.mode, 'live');
  s = tourReducer(s, { type: 'liveUnavailable', reason: 'timeout', stepId: 'S1.proof' });
  assert.equal(s.mode, 'simulate');
  assert.deepEqual({ ...s.switched }, { reason: 'timeout', stepId: 'S1.proof', bannerKey: 'live.late.autoSwitched' });
  assert.equal(tourReducer(s, { type: 'liveUnavailable', reason: 'network' }), s, 'a single switch');
  s = tourReducer(s, { type: 'chapterDone', now: 40000 });
  assert.equal(s.mode, 'simulate', 'S2 starts in Simulate after the switch');
  assert.equal(switchBannerKey('network'), 'live.switched');
  assert.equal(switchBannerKey('manual'), 'live.switched');
  assert.equal(t('live.late.autoSwitched'), 'Subgraph late: switched to Simulate automatically');
});

test('Live rows: number of settled steps and first pending step (tour timeout, resumed in Simulate)', () => {
  const rows = [
    { stepId: 'a', status: COMPARISON.MATCHED },
    { stepId: 'b', status: COMPARISON.PENDING },
    { stepId: 'c', status: COMPARISON.NOT_RUN },
  ];
  assert.equal(settledCount(rows), 1);
  assert.equal(firstUnsettled(rows), 1);
  assert.equal(firstUnsettled(rows.slice(0, 1)), 1);
  assert.equal(settledCount([]), 0);
});

test('App: #/tour renders TourScreen, which replays ScenarioScreen (same graph, same levels, same texts)', () => {
  const app = read(...WEB, 'App.jsx');
  assert.match(app, /<TourScreen liveUrl=\{LIVE_URL\} liveScenarios=\{LIVE_SCENARIOS\} scenarioTests=\{SCENARIO_TESTS\} mode=\{mode\} onExit=\{goHome\} \/>/);
  const tour = component('TourScreen.jsx');
  assert.match(tour, /<ScenarioScreen\b/);
  assert.match(tour, /scenario=\{scenario\}/);
  assert.match(tour, /initialMode=\{tour\.mode\}/);
  assert.match(tour, /tour=\{tourProps\}/);
  // Reading level kept from one chapter to the next (steps panel open in S1 → open in S2).
  assert.match(tour, /onShowSteps: setShowSteps/);
  assert.match(component('ScenarioScreen.jsx'), /tour && tour\.showSteps \? viewReducer\(start, \{ type: 'setLevel', level: LEVELS\.STEPS \}\) : start/);
  // No more second cockpit: no graph, runner or step trail specific to the tour.
  assert.doesNotMatch(tour, /<CockpitGraph\b|createDemoRunner|StepTrail|useReducer\(reducer/);
  for (const dead of ['StepTrail.jsx', 'DemoBar.jsx', 'EventLog.jsx', 'PushToast.jsx']) {
    assert.ok(!existsSync(join(ROOT, ...WEB, 'components', dead)), `${dead} removed`);
  }
  assert.ok(!existsSync(join(ROOT, ...WEB, 'logic', 'demo-runner.js')), 'demo-runner.js removed');
});

test('ScenarioScreen: timer and automatic switch in the tour only', () => {
  const screen = component('ScenarioScreen.jsx');
  // Timer: only with the tour prop.
  assert.match(screen, /\{inTour && <TourTimer timer=\{tour\.timer\} \/>\}/);
  assert.match(screen, /const inTour = tour !== null;/);
  // Live timeout: watchdog created only in the tour.
  assert.match(screen, /const watchdog = useMemo\(\(\) => \(inTour\s*\?\s*createLiveWatchdog\(/);
  // Live error: the tour switches on its own; outside the tour, the screen keeps Run live and offers 'Continue in Simulate'.
  const live = screen.slice(screen.indexOf('const startLive = useCallback'), screen.indexOf('const play = useCallback'));
  assert.match(live, /if \(tourRef\.current\) \{[\s\S]*?autoSwitchRef\.current\('network'\);[\s\S]*?return;\s*\}\s*setLiveError\(err\);/);
  assert.match(live, /viewDispatch\(\{ type: 'liveUnavailable', reason: /);
  // The switch keeps the Actual cells received in Live (useSimulate) and plays the rest of the chapter in Simulate.
  const sw = screen.slice(screen.indexOf('const autoSwitch = useCallback'), screen.indexOf('autoSwitchRef.current = autoSwitch;'));
  assert.match(sw, /viewDispatch\(\{ type: 'useSimulate' \}\);/);
  assert.match(sw, /current\.onSwitched\(/);
  assert.match(sw, /playSimulate\(\{ from, waitedMs \}\);/);
  assert.doesNotMatch(sw, /onModeChange/, 'the tour switch does not change the mode chosen elsewhere');
  // Simulate (tour included) never shows a transaction hash on the graph.
  assert.match(screen, /event: \{ \.\.\.action\.event, txHash: null \}/);
  // Tour chapter bar: chapter.tour.* label (caption.chapter), no keyboard input.
  assert.match(screen, /t\('caption\.chapter', \{ n: tour\.number, total: tour\.total, title: t\(tour\.chapter\.titleKey\) \}\)/);
  assert.match(screen, /\{inTour && tour\.banner && <p className="tour-banner" role="status">\{tour\.banner\}<\/p>\}/);
  // The scenario screen alone (without tour) creates neither a timer nor a switch: scenario-view.js keeps that rule.
  const view = read(...WEB, 'logic', 'scenario-view.js');
  assert.match(view, /A Live failure never switches the mode on its own: only the user's 'useSimulate' does\./);
});

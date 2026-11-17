import { useCallback, useEffect, useState } from 'react';
import BoardsBar from './components/BoardsBar.jsx';
import HomeHero from './components/HomeHero.jsx';
import { MeasuredHero } from './components/MeasuredLine.jsx';
import PlanBuilder from './components/PlanBuilder.jsx';
import PlanScreen from './components/PlanScreen.jsx';
import ScenarioScreen from './components/ScenarioScreen.jsx';
import StreamPlanScreen from './components/StreamPlanScreen.jsx';
import { streamPlanById } from './logic/stream-plan.js';
import { SIMULATED_LABEL, sourceLabel } from './logic/stream-scenarios.js';
import './stream-plan.css';
import WhatIfSection from './components/WhatIfSection.jsx';
import TopBar from './components/TopBar.jsx';
import TourScreen from './components/TourScreen.jsx';
import { t } from './copy/en.js';
import { ABI_PROBLEMS } from './logic/abi.js';
import { liveUrlFrom } from './logic/live-availability.js';
import { WalletProvider } from './hooks/wallet-connection.jsx';
import { HOME, parseRoute, PLAN_NEW, planNewRoute, planRoute, routeHash, scenarioRoute, streamPlanRoute } from './logic/routes.js';
import { MAIN_PLAN_ID, planById, scenarioById } from './logic/scenarios.js';
// HUD layer ('Obsidian Telemetry'): loaded after styles.css (main.jsx), same tokens, layout heights unchanged.
import './hud.css';

// Public scenario → testnet escrow association (no URL, no hash): each scenario reads only its own escrow in Real run.
import LIVE_SCENARIOS from '../../../config/live-scenarios.json';
// Public scenario → Foundry tests table (level 3, 'Prove' line): names of tests that exist in packages/contracts/test.
import SCENARIO_TESTS from '../../../config/scenario-tests.json';

// Subgraph URL: only from the environment (VITE_SUBGRAPH_URL), never a value in the code. Empty = Live unavailable.
const LIVE_URL = liveUrlFrom({ VITE_SUBGRAPH_URL: import.meta.env.VITE_SUBGRAPH_URL });

function currentRoute() {
  if (typeof window === 'undefined') return HOME;
  const route = parseRoute(window.location.hash);
  // #/try stays an entry link: it opens S1 in 'Your wallet', and the address bar shows that scenario route.
  if (window.location.hash === '#/try') window.history.replaceState(null, '', routeHash(route));
  return route;
}

/**
 * Cockpit shell: home = scenario picker; /scenario/{id} = scenario screen (levels 1 to 3);
 * /tour = 'Play the demo' (catalog scenarios S1 then S2, played as two chapters on the scenario screen). The route
 * lives in the URL hash (browser Back returns to the picker); a scenario route may name its mode
 * (#/scenario/S1/wallet, logic/routes.js), and #/try opens S1 in 'Your wallet'.
 * The selected mode (Simulate / Real run) is kept when moving between scenarios; 'Your wallet' is only entered on
 * purpose (mode control, 'Test with your wallet'), never carried to another scenario or to the tour. The level
 * restarts at 1. The wallet connection is one state for the whole app (WalletProvider, top bar button).
 */
export default function App() {
  return (
    <WalletProvider>
      <Cockpit />
    </WalletProvider>
  );
}

function Cockpit() {
  const [route, setRoute] = useState(currentRoute);
  const [mode, setMode] = useState('simulate');
  // Last scenario opened: the home page brings its card back into view (fluid navigation for a recording).
  const [lastId, setLastId] = useState(null);
  // Scenario selected in 'What if…?' (its detail panel and loop animation); back from a scenario, that one.
  const [heroId, setHeroId] = useState('S1');
  useEffect(() => {
    if (route.screen === 'scenario') {
      setLastId(route.id);
      setHeroId(route.id);
    }
  }, [route]);

  useEffect(() => {
    const onHash = () => setRoute(currentRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = useCallback((next) => {
    setRoute(next);
    const hash = routeHash(next);
    if (window.location.hash !== hash) window.location.hash = hash;
  }, []);
  const goHome = useCallback(() => go(HOME), [go]);
  const openScenario = useCallback((id, scenarioMode) => go(scenarioRoute(id, scenarioMode)), [go]);
  // Previous / next scenario: same mode as the screen being left (read from the address, kept up to date by
  // changeMode), except 'Your wallet', which is played one scenario at a time.
  const navigate = useCallback((id) => {
    const here = parseRoute(window.location.hash).mode;
    go(scenarioRoute(id, here && here !== 'wallet' ? here : mode));
  }, [go, mode]);
  // Mode chosen on the scenario screen: remembered for the next scenarios (except 'Your wallet') and written in the
  // address without reloading the screen (replaceState fires no hashchange).
  const changeMode = useCallback((next) => {
    if (next !== 'wallet') setMode(next);
    const here = parseRoute(window.location.hash);
    if (here.screen === 'scenario') window.history.replaceState(null, '', routeHash(scenarioRoute(here.id, next)));
    if (here.screen === 'plan') window.history.replaceState(null, '', routeHash(planRoute(here.id, next)));
  }, []);
  const watchPlan = useCallback(() => go(planRoute(MAIN_PLAN_ID, mode === 'live' ? 'live' : 'simulate')), [go, mode]);
  // 'Plan your own': the form, then the page of the locked plan (its tracking address).
  const planOwn = useCallback(() => go(PLAN_NEW), [go]);
  // 'Your wallet' of P1 and 'Test with your wallet' of the home page: the same form, pre-filled with the pool plan.
  const planWithPreset = useCallback((id) => go(planNewRoute(id)), [go]);
  const openYourPlan = useCallback((hash) => go(parseRoute(hash)), [go]);

  const abiAlert = ABI_PROBLEMS.length > 0
    ? <p className="error" role="alert">{t('error.abi', { problems: ABI_PROBLEMS.join(' ; ') })}</p>
    : null;

  if (route.screen === 'tour') {
    return (
      <>
        {abiAlert}
        <TourScreen liveUrl={LIVE_URL} liveScenarios={LIVE_SCENARIOS} scenarioTests={SCENARIO_TESTS} mode={mode} onExit={goHome} />
      </>
    );
  }
  if (route.screen === 'planNew') {
    return (
      <>
        {abiAlert}
        <PlanBuilder key={route.preset ?? 'empty'} preset={route.preset ?? null} onBack={goHome} onLocked={openYourPlan} />
      </>
    );
  }
  if (route.screen === 'planYours') {
    return (
      <>
        {abiAlert}
        <PlanScreen key={route.hash} yours={route.plan} liveUrl={LIVE_URL} onBack={goHome} />
      </>
    );
  }
  // Stream plan (P4 'I buy the kit and hire the trades'): Simulate only, its own screen.
  const streamPlan = route.screen === 'streamPlan' ? streamPlanById(route.id) : null;
  if (streamPlan) {
    return (
      <>
        {abiAlert}
        <StreamPlanScreen key={streamPlan.id} plan={streamPlan} onBack={goHome} />
      </>
    );
  }
  const plan = route.screen === 'plan' ? planById(route.id) : null;
  if (plan) {
    return (
      <>
        {abiAlert}
        <PlanScreen
          key={plan.id}
          plan={plan}
          liveUrl={LIVE_URL}
          liveScenarios={LIVE_SCENARIOS}
          initialMode={route.mode ?? (mode === 'live' ? 'live' : 'simulate')}
          onModeChange={changeMode}
          onOpenWallet={planWithPreset}
          onBack={goHome}
        />
      </>
    );
  }
  const scenario = route.screen === 'scenario' ? scenarioById(route.id) : null;
  if (scenario) {
    return (
      <>
        {abiAlert}
        <ScenarioScreen
          key={`${scenario.id}-${route.mode ?? ''}`}
          scenario={scenario}
          liveUrl={LIVE_URL}
          liveScenarios={LIVE_SCENARIOS}
          scenarioTests={SCENARIO_TESTS}
          initialMode={route.mode ?? mode}
          onModeChange={changeMode}
          onBack={goHome}
          onNavigate={navigate}
        />
      </>
    );
  }
  // Home: the pool hero (main scenario P1), 'What if…?' (the existing scenarios in a list, with the detail panel and
  // its loop animation) and 'Under the hood' (architecture boards and measured loop figures only).
  return (
    <div className="home">
      <TopBar />
      {abiAlert}
      <main className="launchpad home-main">
        <HomeHero liveScenarios={LIVE_SCENARIOS} onWatch={watchPlan} onPlanOwn={planOwn} />
        <section className="home-stream" aria-label={t('plan.P4.name')}>
          <button type="button" onClick={() => go(streamPlanRoute('P4'))}>
            <strong>{t('plan.P4.open')}</strong>
            <br />
            <small>{t(sourceLabel('P4') === SIMULATED_LABEL ? 'plan.P4.openNote' : 'plan.P4.openNoteReal')}</small>
          </button>
        </section>
        <div className="lp-inner">
          <WhatIfSection liveScenarios={LIVE_SCENARIOS} onOpen={openScenario} onSelect={setHeroId} selectedId={heroId} focusId={lastId} />
        </div>
        <section className="home-hood" aria-labelledby="home-hood-title">
          <h2 id="home-hood-title" className="hood-title">{t('home.hood.title')}</h2>
          <p className="hood-lead">{t('home.hood.lead')}</p>
          <div className="home-hood-row">
            <BoardsBar />
            <MeasuredHero />
          </div>
        </section>
      </main>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BudgetVault from './BudgetVault.jsx';
import Icon from './Icon.jsx';
import LiveUnavailable, { RecordedNote } from './LiveUnavailable.jsx';
import { RECORDED_SNAPSHOT } from '../data/recorded-snapshot.js';
import { recordedDate } from '../logic/subgraph-snapshot.js';
import ModeSwitch from './ModeSwitch.jsx';
import PlanGraph from './PlanGraph.jsx';
import { PlanProofLevel, PlanStepsLevel } from './PlanLevels.jsx';
import PlanStepCard from './PlanStepCard.jsx';
import PlanSummary from './PlanSummary.jsx';
import PlanTimeline from './PlanTimeline.jsx';
import ReplayControls from './ReplayControls.jsx';
import TopBar from './TopBar.jsx';
import { axisProgress, createReplay, replayReducer, timedSteps } from '../logic/replay.js';
import { t } from '../copy/en.js';
import { FIXTURES } from '../logic/fixture-data.js';
import { NOT_RUN_ON_TESTNET } from '../logic/live-availability.js';
import { escrowIdsFor, liveRunStages } from '../logic/live-scenarios.js';
import { MAIN_PLAN_ID } from '../logic/scenarios.js';
import DEPLOYMENT from '../../../../deployments/testnet.json';
import {
  compressedTimeline, createPlanLiveSource, cursorTime, isSettled, narrationAt, planEscrows, planEscrowsFromFixture,
  planRealTimeline, planView, replayTimeLabel,
} from '../logic/plan.js';
import { tokenOptions } from '../logic/token-amount.js';
import { relockOffer, yourPlanCatalog } from '../logic/plan-builder.js';
import PlanBuilder from './PlanBuilder.jsx';
import { planGraphFromEscrows, planGraphKey } from '../logic/plan-graph.js';
import { planProofRows, planStepsRows } from '../logic/plan-proof.js';
import { mergeStepStatus, yourPlanRows } from '../logic/plan-wallet.js';
import { planCronNoteKey } from '../logic/deadline-wait.js';
import { vaultEvents, vaultLines } from '../logic/budget-labels.js';
import { createLiveSource } from '../logic/sources/live-source.js';
import { usePlanWallet } from '../hooks/usePlanWallet.js';
import RunAudit from './RunAudit.jsx';
import '../plan.css';

// Time on screen of one step of the replay (one event of the plan's timeline) while it plays.
const STEP_MS = 1200;
const POLL_MS = 15000;
const schedule = (fn, ms) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

/**
 * Screen of a plan (P1 'Pool project'): budget vault on the left, building timeline in weeks with the compressed
 * time cursor, one card per step, narration at the bottom and the final summary. Two modes: Simulate (typed fixture
 * of the subgraph mock, no network) and Real run (the plan's own testnet escrows, config/live-scenarios.json; without
 * association: 'Not run on testnet yet' and nothing is read). Everything works with a pointer, no keyboard needed.
 */
export default function PlanScreen(props) {
  // A visitor plan ('Plan your own', #/plan/yours?…) or a catalog plan (P1).
  return props.yours ? <YourPlan {...props} /> : <CatalogPlan {...props} />;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Page of a visitor plan (mode 'Your wallet'): the escrows of the URL (labels and ids only), followed on
 * chain through the wallet (escrowState) and in the subgraph (events, deadlines, proof links) when it is configured.
 * Same parts as P1: budget vault, the Real run timeline, one card per step, the final summary. A LOCKED step offers
 * 'Approve' (the proof path of the wallet scenarios); nothing is signed without that click.
 */
function YourPlan({ yours, liveUrl, onBack }) {
  const plan = useMemo(() => yourPlanCatalog(yours), [yours]);
  const ids = plan.escrowIds;
  const { account, chainOk, switchToSepolia, token, busy, error, chain, approve } = usePlanWallet({ escrowIds: ids });
  // 'Re-lock for another trade': a one-step plan prepared from a refunded step, locked only on the visitor's click.
  const [relock, setRelock] = useState(null);
  const [events, setEvents] = useState([]);
  const [liveError, setLiveError] = useState(null);
  useEffect(() => {
    if (!liveUrl || ids.length === 0) return undefined;
    setEvents([]);
    setLiveError(null);
    const source = createLiveSource({
      url: liveUrl, fetch: (...args) => window.fetch(...args), intervalMs: POLL_MS, schedule, escrowId: ids[0], escrowIds: [...ids],
    });
    source.start((ev) => setEvents((list) => [...list, ev]), (err) => setLiveError(err));
    return () => source.stop();
  }, [liveUrl, ids]);
  const [nowSec, setNowSec] = useState(nowSeconds);
  useEffect(() => {
    const id = setInterval(() => setNowSec(nowSeconds()), POLL_MS / 3);
    return () => clearInterval(id);
  }, []);
  const escrows = useMemo(() => planEscrows(events, ids), [events, ids]);
  const real = useMemo(() => planRealTimeline({ plan, escrows }), [plan, escrows]);
  // A visitor plan is followed live: the needle stays at the latest time of the run.
  const progress = 1;
  const cursor = real ? cursorTime({ start: real.startedAt, end: real.endedAt }, progress) : nowSec;
  const view = useMemo(() => planView(plan, escrows, nowSec), [plan, escrows, nowSec]);
  const rows = yourPlanRows(yours, chain, { nowSec, connected: Boolean(account) });
  const steps = view.steps.map((s, i) => ({ ...s, status: mergeStepStatus(s.status, rows[i]?.status ?? null) }));
  // A step past its deadline, not refunded yet: the honest delay of the cron (browser clock, refreshed with nowSec).
  const cronNoteKey = planCronNoteKey(steps, nowSec);

  if (relock) {
    return (
      <PlanBuilder
        initial={relock}
        onBack={() => setRelock(null)}
        onLocked={(hash) => {
          setRelock(null);
          window.location.hash = hash;
        }}
      />
    );
  }

  return (
    <div className="plan-page">
      <TopBar title={yours.name || t('plan.yours.title')} onBack={onBack} />
      <main className="plan-screen">
        <div className="plan-head">
          <p className="plan-lead">{t('plan.yours.lead')}</p>
        </div>
        <div className="plan-body">
          <BudgetVault total={view.vault.total} remaining={view.vault.remaining} live lines={vaultLines({ events: vaultEvents(escrows), cursor: nowSec })} />
          <div className="plan-main">
            {real && (
              <PlanTimeline
                plan={plan}
                escrows={escrows}
                progress={progress}
                real={real}
              />
            )}
            <ol className="plan-cards">
              {steps.map((s, i) => {
                const offer = relockOffer(s, { decimals: token?.decimals, approver: account ?? '' });
                return (
                  <li key={s.key} className="plan-card-wrap">
                    <PlanStepCard
                      as="div"
                      step={s}
                      index={i}
                      live
                      real={real}
                      nowSec={nowSec}
                      canApprove={Boolean(rows[i]?.canApprove) && s.status === 'LOCKED' && chainOk}
                      approving={busy === `approve-${s.escrowId}`}
                      onApprove={approve}
                    />
                    {offer && (
                      <button
                        type="button"
                        className="ghost plan-relock"
                        title={t(offer.hintKey)}
                        onClick={() => setRelock(offer.prepare())}
                      >
                        {t(offer.labelKey)}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
        <section className="story-area plan-story" aria-label={yours.name || t('plan.yours.title')} aria-live="polite">
          {!account && <p className="story-note"><Icon name="wallet" size={14} /> {t('plan.yours.connect')}</p>}
          {account && !chainOk && (
            <button type="button" className="ghost plan-switch" onClick={switchToSepolia}>{t('plan.yours.switch')}</button>
          )}
          {cronNoteKey && <p className="story-note plan-cron-delay"><Icon name="clock" size={14} /> {t(cronNoteKey)}</p>}
          <p className="story-note"><Icon name="bolt" size={14} /> {t('plan.yours.note')}</p>
          {!liveUrl && <LiveUnavailable availability={{ available: false, reason: 'no_url' }} />}
          {liveError && <LiveUnavailable availability={{ available: false, reason: 'network' }} error={liveError} />}
          {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}
        </section>
        <PlanSummary totals={view.totals} live settled={isSettled({ steps })} cronRefund={steps.some((s) => s.status === 'REFUNDED' && s.manualRefunds === 0)} />
      </main>
    </div>
  );
}

const LEVELS = Object.freeze([
  Object.freeze({ n: 1, key: 'plan.level.story' }),
  Object.freeze({ n: 2, key: 'plan.level.steps' }),
  Object.freeze({ n: 3, key: 'plan.level.proof' }),
]);

function CatalogPlan({ plan, liveUrl, liveScenarios, initialMode = 'simulate', onModeChange, onOpenWallet, onBack }) {
  const [level, setLevel] = useState(1);
  const [mode, setMode] = useState(initialMode === 'live' ? 'live' : 'simulate');
  const live = mode === 'live';
  const liveIds = useMemo(() => escrowIdsFor(plan.id, liveScenarios), [plan.id, liveScenarios]);

  // Real run: events of the plan's escrows only (createPlanLiveSource never reads another escrow).
  const [liveEvents, setLiveEvents] = useState([]);
  const [liveError, setLiveError] = useState(null);
  const [liveOrigin, setLiveOrigin] = useState(null);
  const [liveTick, setLiveTick] = useState(0);
  useEffect(() => {
    if (!live || liveIds === null || !liveUrl) return undefined;
    setLiveEvents([]);
    setLiveError(null);
    const source = createPlanLiveSource(plan.id, liveScenarios, {
      url: liveUrl, fetch: (...args) => window.fetch(...args), intervalMs: POLL_MS, schedule, snapshot: RECORDED_SNAPSHOT,
    });
    source.start(
      (ev) => setLiveEvents((list) => [...list, ev]),
      (err) => setLiveError(err),
      (info) => setLiveOrigin(info?.origin ?? null),
    );
    return () => source.stop();
  }, [live, liveIds, liveUrl, plan.id, liveScenarios, liveTick]);

  // Full records (end of the story): they fix the timeline; the cursor then cuts them at its time.
  const fixture = FIXTURES[plan.fixture] ?? null;
  // Stage facts of the recorded run (re-locked escrow, refunds by the cron, Lasna callbacks), as recorded.
  const liveStages = useMemo(() => (liveIds ? liveRunStages(DEPLOYMENT, liveIds) : null), [liveIds]);
  const fullEscrows = useMemo(() => {
    if (!live) return fixture ? planEscrowsFromFixture(plan, fixture) : [];
    return liveIds ? planEscrows(liveEvents, liveIds, { stages: liveStages }) : [];
  }, [live, fixture, plan, liveIds, liveEvents, liveStages]);
  const timeline = useMemo(() => compressedTimeline(plan, fullEscrows), [plan, fullEscrows]);
  // Real run: the true times and deadlines, at the scale of the real run (a few minutes on testnet).
  const real = useMemo(() => (live ? planRealTimeline({ plan, escrows: fullEscrows }) : null), [live, plan, fullEscrows]);
  const axis = useMemo(() => (real ? { start: real.startedAt, end: real.endedAt } : timeline), [real, timeline]);

  // Replay cursor shared with every scenario (logic/replay.js, components/ReplayControls.jsx): one step per event of
  // the plan's timeline. Simulate plays from the first step; Real run opens on the last step of the real run.
  const replaySteps = useMemo(() => timedSteps(timeline.events), [timeline]);
  const [cursor, setCursor] = useState(() => ({ ...createReplay(0), playing: !live }));
  const touched = useRef(false);
  useEffect(() => {
    setCursor((c) => {
      const sized = replayReducer(c, { type: 'resize', count: replaySteps.length });
      return live && !touched.current && replaySteps.length > 0 ? replayReducer(sized, { type: 'seek', index: replaySteps.length - 1 }) : sized;
    });
  }, [replaySteps.length, live]);
  useEffect(() => {
    if (!cursor.playing) return undefined;
    return schedule(() => setCursor((c) => replayReducer(c, { type: 'tick' })), STEP_MS);
  }, [cursor]);
  const onReplay = useCallback((action) => {
    touched.current = true;
    setCursor((c) => replayReducer(c, action));
  }, []);

  const nowSec = replaySteps.length > 0 ? replaySteps[Math.min(cursor.index, replaySteps.length - 1)].at : cursorTime(axis, live ? 1 : 0);
  const progress = axisProgress(axis, nowSec);
  const escrowsAt = useMemo(() => {
    if (nowSec === null) return fullEscrows;
    if (!live) return fixture ? planEscrowsFromFixture(plan, fixture, { until: nowSec }) : [];
    return liveIds ? planEscrows(liveEvents, liveIds, { until: nowSec, stages: liveStages }) : [];
  }, [nowSec, live, fixture, plan, liveIds, liveEvents, fullEscrows, liveStages]);
  const view = useMemo(() => planView(plan, escrowsAt, nowSec ?? 0), [plan, escrowsAt, nowSec]);
  const story = narrationAt(timeline, view, nowSec, { live, ...(live ? tokenOptions() : {}) });
  // Graph at the cursor: rebuilt only when a state changes (the needle moving alone keeps the same objects).
  const graphKey = planGraphKey(escrowsAt);
  const graphIds = live ? liveIds : plan.fixtureEscrowIds;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const graph = useMemo(() => planGraphFromEscrows(plan, escrowsAt, { escrowIds: graphIds ?? plan.fixtureEscrowIds }), [plan, graphKey, graphIds]);
  const stepsRows = useMemo(() => planStepsRows(plan, fullEscrows), [plan, fullEscrows]);
  const proofRows = useMemo(() => (live ? planProofRows(plan, fullEscrows) : []), [live, plan, fullEscrows]);

  const changeMode = useCallback((next) => {
    if (next === 'wallet') {
      onOpenWallet?.(plan.id);
      return;
    }
    if (next !== 'simulate' && next !== 'live') return;
    setMode(next);
    touched.current = false;
    setCursor({ ...createReplay(0), playing: next !== 'live' });
    onModeChange?.(next);
  }, [onModeChange, onOpenWallet, plan.id]);

  let liveLine = null;
  if (live && liveIds === null) {
    liveLine = <LiveUnavailable availability={{ available: false, reason: NOT_RUN_ON_TESTNET, label: t('live.notRunOnTestnet') }} />;
  } else if (live && !liveUrl) {
    liveLine = <LiveUnavailable availability={{ available: false, reason: 'no_url' }} />;
  } else if (live && liveError) {
    liveLine = (
      <LiveUnavailable
        availability={{ available: false, reason: liveError.code === 'GRAPHQL_ERROR' || liveError.code === 'BAD_RESPONSE' ? 'graphql' : 'network' }}
        error={liveError}
        onRetry={() => setLiveTick((n) => n + 1)}
        onUseSimulate={() => changeMode('simulate')}
      />
    );
  } else if (live && liveEvents.length === 0) {
    liveLine = <p className="story-note"><Icon name="bolt" size={14} /> {t('plan.live.loading')}</p>;
  }

  return (
    <div className="plan-page">
      <TopBar title={t(plan.titleKey)} onBack={onBack} />
      <main className="plan-screen">
        <div className="plan-head">
          <p className="plan-lead">{t(plan.summaryKey)}</p>
          {/* Real run stays selectable without association: it then says 'Not run on testnet yet' and reads nothing. */}
          <ModeSwitch mode={mode} onChange={changeMode} showWallet={Boolean(onOpenWallet)} />
        </div>
        <div className="plan-levels" role="tablist" aria-label={t('plan.level.aria')}>
          {LEVELS.map((l) => (
            <button
              key={l.n}
              type="button"
              role="tab"
              aria-selected={level === l.n}
              className={`ghost plan-level-tab${level === l.n ? ' is-on' : ''}`}
              onClick={() => setLevel(l.n)}
            >
              {t(l.key)}
            </button>
          ))}
        </div>
        <div className="plan-body">
          <BudgetVault total={view.vault.total} remaining={view.vault.remaining} live={live} lines={vaultLines({ events: vaultEvents(fullEscrows), cursor: nowSec })} />
          <div className="plan-main">
            <PlanTimeline
              plan={plan}
              escrows={fullEscrows}
              progress={progress}
              real={real}
            />
            <ReplayControls
              count={replaySteps.length}
              index={cursor.index}
              playing={cursor.playing}
              onAction={onReplay}
              label={story}
              timeLabel={replayTimeLabel({ real, timeline, nowSec })}
              disabled={replaySteps.length === 0}
            />
            {level === 1 && <PlanGraph graph={graph} />}
            {level === 2 && <PlanStepsLevel steps={stepsRows} live={live} />}
            {level === 3 && <PlanProofLevel rows={proofRows} live={live} />}
            {level === 3 && live && plan.id === MAIN_PLAN_ID && <RunAudit scenarioId="P1" />}
            <ol className="plan-cards">
              {view.steps.map((s, i) => <PlanStepCard key={s.key} step={s} index={i} live={live} timeline={timeline} real={real} nowSec={nowSec} />)}
            </ol>
          </div>
        </div>
        <section className="story-area plan-story" aria-label={t(plan.titleKey)} aria-live="polite">
          <p className="story">{story}</p>
          {!live && <p className="story-note"><Icon name="dot" size={14} /> {t('plan.sim.note')}</p>}
          {live && !liveLine && <p className="story-note"><Icon name="bolt" size={14} /> {t('plan.live.note')}</p>}
          {live && liveOrigin === 'recorded' && <RecordedNote date={recordedDate(RECORDED_SNAPSHOT)} />}
          {liveLine}
          {live && plan.id === MAIN_PLAN_ID && liveIds !== null && (
            <p className="story-note"><Icon name="bolt" size={14} /> <a className="plan-see3d" href="./pool-3d.html">{t('home.hero.see3d')}</a></p>
          )}
        </section>
        {/* Outside the live region: the audit window is not announced as the story changes. */}
        {live && plan.id === MAIN_PLAN_ID && <div className="run-audit-bar"><RunAudit scenarioId="P1" /></div>}
        <PlanSummary
          totals={view.totals}
          live={live}
          settled={isSettled(view)}
          cronRefund={view.steps.some((s) => s.status === 'REFUNDED' && s.manualRefunds === 0)}
        />
      </main>
    </div>
  );
}

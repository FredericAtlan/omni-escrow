import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import BudgetVault from './BudgetVault.jsx';
import Icon from './Icon.jsx';
import LiveUnavailable, { RecordedNote } from './LiveUnavailable.jsx';
import { RECORDED_SNAPSHOT } from '../data/recorded-snapshot.js';
import { recordedIndexStack } from '../data/recorded-registry.js';
import { recordedDate } from '../logic/subgraph-snapshot.js';
import ModeSwitch from './ModeSwitch.jsx';
import PlanGraph from './PlanGraph.jsx';
import { PlanProofLevel, PlanStepsLevel } from './PlanLevels.jsx';
import PlanStepCard from './PlanStepCard.jsx';
import PlanGuide from './PlanGuide.jsx';
import { planGuide } from '../logic/plan-guide.js';
import { planApproverFor } from '../logic/plan-approver.js';
import PlanSummary from './PlanSummary.jsx';
import PlanTimeline from './PlanTimeline.jsx';
import { HomeownerColumn, TradeColumn, useFollowNowCard } from './TrustColumns.jsx';
import ReplayControls from './ReplayControls.jsx';
import TopBar from './TopBar.jsx';
import { axisProgress, createReplay, replayReducer, timedSteps } from '../logic/replay.js';
import { t } from '../copy/en.js';
import { FIXTURES } from '../logic/fixture-data.js';
import { NOT_RUN_ON_TESTNET } from '../logic/live-availability.js';
import { escrowIdsFor, liveRunStages } from '../logic/live-scenarios.js';
import { MAIN_PLAN_ID } from '../logic/scenarios.js';
import DEPLOYMENT from '../../../../deployments/testnet.json';
import { WALLET_DEPLOYMENTS } from '../hooks/stack-contracts.js';
import { contractsFor } from '../hooks/stack-contracts.js';
import { indexedEscrowId, shownEscrowId } from '../logic/stacks.js';
import {
  compressedTimeline, createPlanLiveSource, cursorTime, isSettled, narrationAt, planEscrows, planEscrowsFromFixture,
  planRealTimeline, planView, replayTimeLabel,
} from '../logic/plan.js';
import { tokenOptions } from '../logic/token-amount.js';
import { relockOffer, yourPlanCatalog } from '../logic/plan-builder.js';
import PlanBuilder from './PlanBuilder.jsx';
import { WalletRunActions } from './WalletHistory.jsx';
import { lockedBy, runOfEscrows, runRecord, walletHistory } from '../logic/wallet-history.js';
import { presetIdOfLabels } from '../logic/plan-preset.js';
import { walletRunAudit } from '../logic/wallet-run-audit.js';
import { planGraphFromEscrows, planGraphKey } from '../logic/plan-graph.js';
import { planProofRows, planStepsRows, proofRowsFocus } from '../logic/plan-proof.js';
import { mergeStepStatus, yourPlanRows } from '../logic/plan-wallet.js';
import { planCronNoteKey } from '../logic/deadline-wait.js';
import { vaultEvents, vaultLines } from '../logic/budget-labels.js';
import { createLiveSource } from '../logic/sources/live-source.js';
import { usePlanWallet } from '../hooks/usePlanWallet.js';
import ProjectTrio from './ProjectTrio.jsx';
import { PLAN_NEW, planNewRoute, planRoute, routeHash, trackingBase } from '../logic/routes.js';
import SignedPlanBanner from './SignedPlanBanner.jsx';
import { agreementFromTracking } from '../logic/signed-plan-link.js';
import { bannerView } from '../logic/signed-plan-banner.js';
import { planHash as signedPlanHash } from '../logic/signed-plan.js';
import { ladderEscrows } from '../logic/signed-plan-ladder.js';
import { planCursorForStep } from '../logic/step-cursor.js';
import { escrowsSettled } from '../logic/subgraph-lag.js';
import { ruleOf, stepAtCursor, tradeAtCursor, tradeLedger, walletLinks } from '../logic/trust-view.js';
import '../plan.css';
import { cockpitRunHash } from '../pool3d/cockpit-links.js';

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
function YourPlan({ yours, hash = null, liveUrl, onBack }) {
  const plan = useMemo(() => yourPlanCatalog(yours), [yours]);
  // Tracking address of the page, and the signed plan it may carry (the a parameter): the banner, and 'Approve' that
  // settles every escrow of a step with the plan fingerprint as proof. The history keeps the address without it.
  const pageHash = hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  const agreement = useMemo(() => agreementFromTracking(pageHash), [pageHash]);
  // Contract ids (the URL, escrowState, Approve) and subgraph ids (events, kept run): the v3 main stack is indexed
  // under its offset, so a plain '88' read in the subgraph would be the v2 escrow #88, another plan's lock and refund.
  const chainIds = plan.escrowIds;
  const ids = useMemo(() => {
    const { indexStack } = contractsFor(null);
    return Object.freeze(chainIds.map((id) => indexedEscrowId(id, indexStack)));
  }, [chainIds]);
  const { account, chainOk, switchToSepolia, token, busy, error, chain, approved, chainReadAt, chainPollMs, approve: approveOne, approveLadder, ladderNote } = usePlanWallet({ escrowIds: chainIds });
  // Last index read (ms) and whether the reads stopped (every escrow closed): the guide counts down to the next read.
  const [indexReadAt, setIndexReadAt] = useState(null);
  const [indexDone, setIndexDone] = useState(false);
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
    // Reads stop once every escrow of the plan is closed in the index (logic/subgraph-lag.js: Studio quota).
    const seen = [];
    source.start(
      (ev) => { seen.push(ev); setEvents((list) => [...list, ev]); },
      (err) => setLiveError(err),
      () => {
        setIndexReadAt(Date.now());
        if (escrowsSettled(seen, ids)) { source.stop(); setIndexDone(true); }
      },
    );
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
  const steps = view.steps.map((s, i) => ({
    ...s, escrowId: s.escrowId == null ? s.escrowId : shownEscrowId(s.escrowId),
    // The wallet of the trade, read at the lock: the card names it.
    tradeAddress: escrows.find((e) => shownEscrowId(e.escrowId) === shownEscrowId(s.escrowId))?.beneficiary ?? null,
    // An approval confirmed from this tab counts at once (the index follows a few blocks later).
    status: mergeStepStatus(mergeStepStatus(s.status, rows[i]?.status ?? null), approved[String(chainIds[i])] ? 'APPROVED' : null),
  }));
  // 'What to do now': the approver of each step (designated at the lock, read from the subgraph) and the wallet in use.
  const approvers = steps.map((s) => escrows.find((e) => shownEscrowId(e.escrowId) === String(s.escrowId))?.approver ?? null);
  const guide = planGuide({
    steps, approvers, account, chainOk, busy: Boolean(busy), nowSec, tabKeyFor: (a) => Boolean(planApproverFor(a)),
  });
  // A step past its deadline, not refunded yet: the honest delay of the cron (browser clock, refreshed with nowSec).
  const cronNoteKey = planCronNoteKey(steps, nowSec);

  // Signed plan: one row per escrow of its ladder (blocking order). With a plan that matches the rows, 'Approve' on a
  // row settles every escrow of that step (tranches first, the principal last), each anchored with the fingerprint.
  const decimals = token?.decimals;
  const signedView = useMemo(() => {
    if (!agreement || !Number.isInteger(decimals)) return null;
    try {
      return bannerView({ agreement, decimals, escrows: steps.map((s) => ({ escrowId: s.escrowId, status: s.status ?? null })) });
    } catch {
      return null;
    }
  }, [agreement, decimals, steps]);
  const ladder = useMemo(() => {
    if (!signedView?.matches) return null;
    try {
      return ladderEscrows(agreement.plan, decimals);
    } catch {
      return null;
    }
  }, [signedView?.matches, agreement, decimals]);
  const approve = useCallback((escrowId) => {
    const at = chainIds.findIndex((id) => String(id) === String(escrowId));
    if (!ladder || at < 0) return approveOne(escrowId);
    const step = ladder[at].stepIndex;
    const entries = ladder.flatMap((e, j) => (e.stepIndex === step
      ? [{ escrowId: chainIds[j], kind: e.kind, status: steps[j]?.status ?? null }]
      : []));
    return approveLadder(entries, signedPlanHash(agreement.plan), escrowId);
  }, [agreement, approveOne, approveLadder, chainIds, ladder, steps]);

  // The run of this plan (logic/wallet-history.js): the one its form saved in this tab gets the events read here, so
  // the list of runs can audit it later. A plan locked by the connected wallet but not kept yet (locked in another tab
  // or before runs were kept) is kept too, under P1 when its labels are the pool's. Anyone else's link is audited
  // without being kept.
  const history = useSyncExternalStore(walletHistory.subscribe, walletHistory.getSnapshot, walletHistory.getSnapshot);
  // A plan kept before its ids carried the v3 offset (plain contract ids, audited on v2): replaced by the right run.
  const stale = ids.some((id, i) => id !== String(chainIds[i])) ? runOfEscrows(history, chainIds) : null;
  const legacy = stale && stale.scenarioId === 'PLAN' ? stale : null;
  const kept = runOfEscrows(history, ids) ?? legacy;
  const mine = !kept && lockedBy(events, ids, account);
  const runNow = useMemo(() => runRecord({
    scenarioId: kept?.scenarioId ?? presetIdOfLabels(yours.steps.map((s) => s.label)) ?? 'PLAN',
    account: kept?.account ?? account ?? null, escrowIds: [...ids], events,
    txs: kept?.txs ?? [], track: kept?.track ?? trackingBase(pageHash), now: kept?.startedAt ?? nowSeconds(),
    extra: kept?.extra ?? (agreement ? { planHash: signedPlanHash(agreement.plan) } : {}),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [kept?.key, kept?.account, account, ids, events, yours, agreement]);
  useEffect(() => {
    if ((kept || mine) && runNow) walletHistory.save(runNow);
    if (legacy && runNow && legacy.key !== runNow.key) walletHistory.forget(legacy.key);
  }, [kept, mine, runNow, legacy]);
  const audit = useMemo(() => (runNow ? walletRunAudit({ ...runNow, n: kept?.n ?? 1 }, WALLET_DEPLOYMENTS) : null), [runNow, kept?.n]);

  if (relock) {
    return (
      <PlanBuilder
        runScenario={kept?.scenarioId ?? null}
        initial={relock}
        trail={[
          { label: t('app.back'), onClick: onBack },
          { label: t('crumbs.projects'), onClick: () => { window.location.hash = routeHash(PLAN_NEW); } },
          { label: yours.name || t('plan.yours.title'), onClick: () => setRelock(null) },
          { label: t('crumbs.relock') },
        ]}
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
      <TopBar
        title={yours.name || t('plan.yours.title')}
        onBack={onBack}
        crumbs={[
          { label: t('app.back'), onClick: onBack },
          { label: t('crumbs.projects'), onClick: () => { window.location.hash = routeHash(PLAN_NEW); } },
          { label: yours.name || t('plan.yours.title') },
        ]}
      />
      <main className="plan-screen">
        <div className="plan-head">
          <p className="plan-lead">{t('plan.yours.lead')}</p>
          {events.length > 0 && <WalletRunActions audit={audit} />}
        </div>
        <PlanGuide
          guide={guide}
          reads={{ chainReadAt, chainMs: chainPollMs, indexReadAt, indexMs: POLL_MS, indexDone, connected: Boolean(account) }}
        />
        {account && !chainOk && (
          <button type="button" className="primary plan-switch" onClick={switchToSepolia}>{t('plan.yours.switch')}</button>
        )}
        {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}
        {ladderNote && (ladderNote.skipped.length > 0 || ladderNote.late.length > 0) && (
          <p className="story-note" role="status">
            <Icon name="clock" size={14} />{' '}
            {ladderNote.skipped.length > 0 && t('plan.sign.approve.skipped', { ids: ladderNote.skipped.map((id) => `#${id}`).join(', ') })}
            {ladderNote.skipped.length > 0 && ladderNote.late.length > 0 && ' '}
            {ladderNote.late.length > 0 && t('plan.sign.approve.late', { ids: ladderNote.late.map((id) => `#${id}`).join(', ') })}
          </p>
        )}
        <SignedPlanBanner view={signedView} decimals={decimals} symbol={token?.symbol ?? ''} />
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
            <ol className="plan-cards is-yours">
              {steps.map((s, i) => {
                // Who approves of the relock is left to fill: never the wallet that locks (SignerIsPayer).
                const offer = relockOffer(s, { decimals: token?.decimals, approver: '' });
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
          {cronNoteKey && <p className="story-note plan-cron-delay"><Icon name="clock" size={14} /> {t(cronNoteKey)}</p>}
          <p className="story-note"><Icon name="bolt" size={14} /> {t('plan.yours.note')}</p>
          {!liveUrl && <LiveUnavailable availability={{ available: false, reason: 'no_url' }} />}
          {liveError && <LiveUnavailable availability={{ available: false, reason: 'network' }} error={liveError} />}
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

function CatalogPlan({ plan, liveUrl, liveScenarios, initialMode = 'simulate', initialStep = null, initialAudit = false, onModeChange, onOpenWallet, onBack }) {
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
    // Without VITE_SUBGRAPH_URL the recorded snapshot is served (snapshotWithoutUrl): the run still replays.
    if (!live || liveIds === null) return undefined;
    setLiveEvents([]);
    setLiveError(null);
    const source = createPlanLiveSource(plan.id, liveScenarios, {
      url: liveUrl, fetch: (...args) => window.fetch(...args), intervalMs: POLL_MS, schedule, snapshot: RECORDED_SNAPSHOT,
      snapshotWithoutUrl: true, indexStack: recordedIndexStack(plan.id),
    });
    // A recorded run is closed: one read is enough, the reads stop once every escrow is closed (Studio quota).
    const seen = [];
    source.start(
      (ev) => { seen.push(ev); setLiveEvents((list) => [...list, ev]); },
      (err) => setLiveError(err),
      (info) => {
        setLiveOrigin(info?.origin ?? null);
        if (escrowsSettled(seen, liveIds)) source.stop();
      },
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
      if (!live || touched.current || replaySteps.length === 0) return sized;
      // Opened from the 3D page on a step (#/scenario/P1/real-run?step=3): its last recorded event; otherwise the end.
      return replayReducer(sized, { type: 'seek', index: planCursorForStep(plan, timeline.events, initialStep) ?? replaySteps.length - 1 });
    });
  }, [replaySteps.length, live, plan, timeline, initialStep]);
  useEffect(() => {
    if (!cursor.playing) return undefined;
    return schedule(() => setCursor((c) => replayReducer(c, { type: 'tick' })), STEP_MS);
  }, [cursor]);
  const onReplay = useCallback((action) => {
    touched.current = true;
    if (action?.type === 'play' || action?.type === 'toggle') setPinnedTrade(null);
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
  // Transactions of the step being replayed, highlighted in the Proof level (the one of the moment in bold).
  const proofFocus = useMemo(() => proofRowsFocus(proofRows, replaySteps[cursor.index]?.observation ?? null), [proofRows, replaySteps, cursor.index]);

  // Three columns (audit of 18 Nov, part 7 ter): the homeowner, the rule applied by Reactive, one trade at a time.
  // The trade shown follows the replay cursor until a pill is clicked; Play gives the choice back to the cursor.
  const observation = replaySteps[cursor.index]?.observation ?? null;
  const ledger = useMemo(() => tradeLedger(view), [view]);
  const wallets = useMemo(() => (live ? walletLinks(DEPLOYMENT, plan.id) : new Map()), [live, plan.id]);
  const [pinnedTrade, setPinnedTrade] = useState(null);
  const [pane, setPane] = useState('rule');
  const shownTrade = pinnedTrade ?? tradeAtCursor(view, observation) ?? ledger[0]?.trade ?? null;
  const nowStep = stepAtCursor(view, observation);
  const shownSteps = new Set((ledger.find((x) => x.trade === shownTrade)?.entries ?? []).map((e) => e.n));
  // Height of the sticky story band, so the two side columns stick just under it.
  useFollowNowCard(nowStep, cursor.playing);
  const band = useRef(null);
  useEffect(() => {
    const el = band.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const set = () => el.parentElement?.style.setProperty('--trust-band-h', `${Math.ceil(el.getBoundingClientRect().height) + 8}px`);
    const ro = new ResizeObserver(set);
    ro.observe(el);
    set();
    return () => ro.disconnect();
  }, []);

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
  } else if (live && !liveUrl && liveError) {
    // No URL and no recorded snapshot for these escrows: Real run unavailable (with one, the snapshot replays the run).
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
          {/* Story · Proof · Try: one audit window per screen (the Proof door), 'Try it yourself' instead of a wallet mode. */}
          {plan.id === MAIN_PLAN_ID && (
            <ProjectTrio scenarioId={plan.id} live={live && liveIds !== null} realRunHref={routeHash(planRoute(plan.id, 'live'))}
              walletHref={onOpenWallet ? routeHash(planNewRoute(plan.id)) : null} autoOpen={live && initialAudit} focusStep={initialStep} />
          )}
          {/* Real run stays selectable without association: it then says 'Not run on testnet yet' and reads nothing. */}
          <ModeSwitch mode={mode} onChange={changeMode} showWallet={false} />
        </div>
        {/* The story band (audit of 18 Nov, part 7 ter): the replay cursor and the sentence of the moment, kept in view
            above the three columns it drives; on a phone it carries the Homeowner · Rule · Trade tabs. */}
        <div className="trust-band" ref={band}>
          <ReplayControls
            count={replaySteps.length}
            index={cursor.index}
            playing={cursor.playing}
            onAction={onReplay}
            label={story}
            timeLabel={replayTimeLabel({ real, timeline, nowSec })}
            disabled={replaySteps.length === 0}
          />
          <p className="trust-story" aria-hidden="true">{story}</p>
          {/* Phone: the three columns become three tabs, opened on the rule. */}
          <div className="trust-tabs" role="tablist" aria-label={t('trust.tabs.aria')}>
            {['home', 'rule', 'trade'].map((p) => (
              <button key={p} type="button" role="tab" aria-selected={pane === p} className={`ghost trust-tab${pane === p ? ' is-on' : ''}`} onClick={() => setPane(p)}>
                {t(`trust.tab.${p}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="plan-body plan-trust" data-pane={pane}>
          <HomeownerColumn view={view} live={live} wallets={wallets}>
            <BudgetVault total={view.vault.total} remaining={view.vault.remaining} live={live} lines={vaultLines({ events: vaultEvents(fullEscrows), cursor: nowSec })} />
          </HomeownerColumn>
          <section className="trust-col is-rule plan-main" aria-labelledby="trust-rule-title">
            <h2 id="trust-rule-title" className="trust-title"><span aria-hidden="true">⚙️ </span>{t('trust.rule.title')}</h2>
            <p className="trust-sub">{t('trust.rule.lead')}</p>
            <ol className="plan-cards">
              {view.steps.map((s, i) => (
                <PlanStepCard key={s.key} step={s} index={i} live={live} timeline={timeline} real={real} nowSec={nowSec}
                  rule={ruleOf(s)} focus={nowStep === i + 1 ? 'now' : shownSteps.has(i + 1) ? 'trade' : null}
                  auditHref={live && plan.id === 'P1' ? cockpitRunHash('P1', { step: i + 1, audit: true }) : null} />
              ))}
            </ol>
          </section>
          <TradeColumn ledger={ledger} selected={shownTrade} onSelect={setPinnedTrade} live={live} wallets={wallets} />
        </div>
        {/* Details of the rule, full width under the three columns: the schedule, then the graph, steps or proofs. */}
        <section className="plan-details" aria-labelledby="plan-details-title">
          <h2 id="plan-details-title" className="trust-title">{t('trust.details.title')}</h2>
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
          <PlanTimeline
            plan={plan}
            escrows={fullEscrows}
            progress={progress}
            real={real}
          />
          {level === 1 && <PlanGraph graph={graph} />}
          {level === 2 && <PlanStepsLevel steps={stepsRows} live={live} />}
          {level === 3 && <PlanProofLevel rows={proofRows} live={live} focus={proofFocus} />}
        </section>
        <section className="story-area plan-story" aria-label={t(plan.titleKey)} aria-live="polite">
          <p className="story">{story}</p>
          {!live && <p className="story-note"><Icon name="dot" size={14} /> {t('plan.sim.note')}</p>}
          {live && !liveLine && <p className="story-note"><Icon name="bolt" size={14} /> {t('plan.live.note')}</p>}
          {live && liveOrigin === 'recorded' && <RecordedNote date={recordedDate(RECORDED_SNAPSHOT)} />}
          {liveLine}
          {live && plan.id === MAIN_PLAN_ID && liveIds !== null && (
            <p className="story-note"><Icon name="bolt" size={14} /> <a className="plan-see3d" href="./pool-3d.html?scenario=P1&amp;view=3d">{t('home.hero.see3d')}</a></p>
          )}
        </section>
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

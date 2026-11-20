import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import CockpitGraph from './CockpitGraph.jsx';
import CommandBar from './CommandBar.jsx';
import Icon from './Icon.jsx';
import ReplayControls from './ReplayControls.jsx';
import { RecordedNote } from './LiveUnavailable.jsx';
import { observationsAtCursor, replayReducer } from '../logic/replay.js';
import { recordedDate } from '../logic/subgraph-snapshot.js';
import { indexedPlan, stackOf } from '../logic/stacks.js';
import RunAudit from './RunAudit.jsx';
import { RECORDED_SNAPSHOT } from '../data/recorded-snapshot.js';
import StepsLevel from './StepsLevel.jsx';
import StoryLevel from './StoryLevel.jsx';
import TopBar from './TopBar.jsx';
import TourTimer from './TourTimer.jsx';
import WalletPanel from './WalletPanel.jsx';
import WalletHistory, { WalletRunActions } from './WalletHistory.jsx';
import { runOpen, runRecord, runsOf, walletHistory } from '../logic/wallet-history.js';
import { walletRunAudit } from '../logic/wallet-run-audit.js';
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import OUTAGE_DEPLOYMENT from '../../../../deployments/testnet-outage.json' with { type: 'json' };
import DRY_DEPLOYMENT from '../../../../deployments/testnet-dry.json' with { type: 'json' };
import { t } from '../copy/en.js';
import { signatureOf } from '../logic/abi.js';
import { initialState, reducer } from '../logic/cockpit-reducer.js';
import { buildRows, firstDiverged, liveStatusOf } from '../logic/comparison.js';
import { scenarioVerdict } from '../logic/verdict.js';
import ResultBanner from './ResultBanner.jsx';
import ScenarioNav from './ScenarioNav.jsx';
import { neighbours } from '../logic/scenario-nav.js';
import { FIXTURES } from '../logic/fixture-data.js';
import { emptyLiveRun, getLiveAvailability, scenarioLiveAvailability } from '../logic/live-availability.js';
import { proveLine } from '../logic/prove-map.js';
import { formatAbsoluteUtc } from '../logic/relative-time.js';
import { scenarioById, STEP_TYPES } from '../logic/scenarios.js';
import { notificationsByStep } from '../logic/push-toast.js';
import { freshNotifications } from '../logic/browser-notify.js';
import { announce } from '../logic/notification-center.js';
import {
  captionFor, firstUnsettled, liveCurrent, liveRunPlan, liveSettled, RUN_STATUS, SCENARIO_STEP_MS, settledCount, simSchedule,
  annotateLiveEvent, liveStepAnimation, playingRow, stepAnimation, stepMarks, statusText, withPlaying,
} from '../logic/scenario-run.js';
import { dataModeOf, initialView, LEVELS, openingLevel, stepViewRows, viewReducer } from '../logic/scenario-view.js';
import { createLiveSource, liveObservations } from '../logic/sources/live-source.js';
import { chainOnlyEvents, hasChainOnly, isActiveWait, rereadIntervalMs } from '../logic/subgraph-lag.js';
import { simulateScenario } from '../logic/sources/sim-source.js';
import { chapterTimeline, createLiveWatchdog, liveHoldMs, resumeSchedule } from '../logic/tour.js';
import { walletRunPlan, walletScriptFor } from '../logic/wallet-scripts.js';
import { autoPane, nextStepKey, walletHereNode, walletNeedsYou, withHere } from '../logic/compact-pane.js';
import { chainCheckpoints } from '../logic/wallet.js';
import { useWalletRun } from '../hooks/useWalletRun.js';


// Contract stacks of the 'Your wallet' runs, for their audit (logic/wallet-run-audit.js): public records only.
const WALLET_STACKS = Object.freeze({ main: TESTNET_DEPLOYMENT, e1: OUTAGE_DEPLOYMENT, e4: DRY_DEPLOYMENT });
const clock = () => performance.now();
const schedule = (fn, ms) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};
const NOT_RUN_SIM = Object.freeze({ ran: false, revealed: 0, observations: Object.freeze({}) });
/** Your wallet: after the on-chain close, the subgraph is still read this long at most (indexing lag), then stops. */
const WALLET_GRAPH_GRACE_MS = 120_000;
// Flight recorder (hud.css): run status chip and the word of each step mark.
const REC_KEY = Object.freeze({ running: 'hud.recorder.rec', done: 'hud.recorder.done', idle: 'hud.recorder.ready' });
const MARK_KEY = Object.freeze({ done: 'steps.mark.done', current: 'steps.mark.current', next: 'steps.mark.next' });

/** Latest block time (Unix seconds) among the Live observations of this escrow, or null: real indexed data only. */
function lastBlockTime(observations) {
  let last = null;
  for (const o of Object.values(observations ?? {})) {
    const ts = Number(o?.timestamp);
    if (Number.isFinite(ts) && ts > 0 && (last === null || ts > last)) last = ts;
  }
  return last;
}

/** Scenario data of the proof panel: DAO, beneficiary and amount of the lock, signer of the verified proof. */
function scenarioData(steps, observations) {
  const obs = steps.map((s) => observations[s.id]).filter(Boolean);
  const lock = obs.find((o) => o.event === 'FundsLocked');
  if (!lock) return null;
  const proof = obs.find((o) => o.event === 'MilestoneVerified');
  return { dao: lock.args.dao ?? null, beneficiary: lock.args.beneficiary ?? null, amount: lock.args.amount ?? null, signer: proof?.args?.signer ?? null };
}

/**
 * Scenario screen: level 1 story + graph, level 2 steps Expected / Actual, level 3 proof of
 * one step. Three modes, independent of the level (logic/scenario-view.js):
 * - Simulate replays the typed fixture of the scenario (packages/subgraph/mock/fixtures);
 * - Real run (internal mode 'live') replays OUR run of the scenario on testnet: the escrow(s) of
 *   config/live-scenarios.json, read in the subgraph set by VITE_SUBGRAPH_URL; this screen only reads;
 * - Your wallet (internal mode 'wallet', only for a scenario with a wallet script, logic/wallet-scripts.js): the
 *   visitor plays the scenario with their own wallet (WalletPanel + hooks/useWalletRun.js, connection shared with the
 *   top bar); once their escrow is locked, the graph and the Actual column follow THAT escrow through the same Live
 *   source, so their own transactions are checked against the expected steps.
 * The Actual column is never filled with simulated data, and a Live failure never switches the mode on its own here
 * by design: the user picks 'Continue in Simulate'.
 *
 * Tour 'Play the demo' (`tour` prop, set by TourScreen.jsx only): the same screen plays one chapter of the tour (S1,
 * then S2) on its own at mount, with the timings of demo-script.js (logic/tour.js), the tour chapter bar, the timer
 * and the banner. Only there, Live switches to Simulate on its own after TOUR_STEP_TIMEOUT_MS with no new
 * step or on a Live error; the Live cells already received stay, the rest of the chapter is simulated.
 * tour: { chapter (TOUR_CHAPTERS entry), number, total, timer, banner, done, showSteps, onSwitched({ reason, stepId }),
 *         onChapterDone(), onReplay(), onShowSteps(shown) }.
 */
/**
 * Window under 1024 px: one side drawer at a time. From 1024 px the Steps and Wallet drawers fit side by side
 * (300 to 340 px each, styles.css) and the graph keeps at least about 420 px: a wallet run can be followed in its steps.
 */
export const ONE_DRAWER_MAX_PX = 1023;
function isNarrow() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(`(max-width: ${ONE_DRAWER_MAX_PX}px)`).matches;
}

export default function ScenarioScreen({
  scenario, liveUrl, liveScenarios = null, scenarioTests = null, initialMode = 'simulate', onModeChange, onBack, onNavigate = null, tour = null,
}) {
  const inTour = tour !== null;
  // Following scenario in home order, offered by the result banner (fluid recording, logic/scenario-nav.js).
  const nextScenario = useMemo(() => {
    const id = neighbours(scenario.id).next;
    const s = id ? scenarioById(id) : null;
    return s ? { id, name: t(s.titleKey) } : null;
  }, [scenario.id]);
  // Your wallet: the scenario's wallet script, never in the tour.
  const walletScript = useMemo(() => (tour ? null : walletScriptFor(scenario)), [scenario, tour]);
  // Latest tour callbacks, read by timers and Live callbacks without restarting them.
  const tourRef = useRef(tour);
  tourRef.current = tour;
  const tourScript = tour ? tour.chapter.script : null;
  // Simulate schedule of a tour chapter (demo-script.js timings), null outside the tour.
  const timeline = useMemo(() => (tourScript ? chapterTimeline(scenario, tourScript) : null), [scenario, tourScript]);
  // Prove line of level 3: Foundry tests of this scenario (config/scenario-tests.json), resolved once per scenario.
  const prove = useMemo(() => proveLine(scenario.id, scenarioTests), [scenario.id, scenarioTests]);
  // Testnet escrow of this scenario (config/live-scenarios.json): resolved once per scenario, never per frame.
  // Ids as the subgraph indexes them: a dedicated stack's escrows (E1, E4) carry its offset (logic/stacks.js).
  const plan = useMemo(() => indexedPlan(liveRunPlan(scenario, liveScenarios), stackOf(scenario.id)), [scenario, liveScenarios]);
  const notRunOnTestnet = plan.status === 'not-run';
  // In the tour, the next chapter opens at the reading level left by the previous one (steps shown or not).
  const [view, viewDispatch] = useReducer(viewReducer, undefined, () => {
    // Steps panel open on arrival on a computer, closed on a phone (openingLevel); the tour drives it itself.
    const opening = tour ? LEVELS.STORY : openingLevel(typeof window === 'undefined' ? 0 : window.innerWidth);
    const start = initialView(scenario.id, initialMode === 'wallet' && !walletScript ? 'simulate' : initialMode, { level: opening });
    return tour && tour.showSteps ? viewReducer(start, { type: 'setLevel', level: LEVELS.STEPS }) : start;
  });
  const [graph, graphDispatch] = useReducer(reducer, 'sim', initialState);
  const [fitKey, setFitKey] = useState(0);
  const replay = useMemo(() => simulateScenario(scenario, FIXTURES), [scenario]);
  const [sim, setSim] = useState(NOT_RUN_SIM);
  const [simStatus, setSimStatus] = useState(RUN_STATUS.IDLE);
  // Replay cursor (logic/replay.js): null = the screen follows the run as it plays; { index, playing, count } once the
  // visitor uses the replay controls (Play / Pause, previous / next, cursor): the graph, Steps, Proof and the narration
  // then show the state at the cursor.
  const [cursor, setCursor] = useState(null);
  const cursorRef = useRef(null);
  cursorRef.current = cursor;
  const [live, setLive] = useState(emptyLiveRun);
  const [liveStatus, setLiveStatus] = useState(RUN_STATUS.IDLE);
  const [liveError, setLiveError] = useState(null);
  // Origin of the Real run data: 'subgraph', or 'recorded' (snapshot of our testnet run, the subgraph did not answer).
  const [liveOrigin, setLiveOrigin] = useState(null);
  const timers = useRef([]);
  const sourceRef = useRef(null);
  const liveEvents = useRef([]);
  const autoSwitchRef = useRef(null);
  // Your wallet: the visitor's rejected attempts (receipts), read by the Live callbacks without restarting them.
  const attemptsRef = useRef([]);
  // Your wallet (S4): wait steps observed only at the engine's checkpoint (logic/comparison.js observeSteps `held`).
  const heldRef = useRef([]);
  // Your wallet (S5): transition steps whose caller (the visitor) is settled from the visitor's receipt.
  const callerRef = useRef([]);
  // Your wallet, run in play: what the direct chain read shows of the followed escrow (logic/subgraph-lag.js), and
  // whether the run is in an active wait (the only time the subgraph is read faster).
  const chainReadRef = useRef(null);
  const activeWaitRef = useRef(false);
  /** Events of the Actual column: the subgraph's, plus the steps the chain already shows and the index not yet. */
  const withChain = (events) => (chainReadRef.current
    ? [...events, ...chainOnlyEvents(events, { ...chainReadRef.current, nowS: Date.now() / 1000 })]
    : events);
  const availability = useMemo(() => getLiveAvailability({ VITE_SUBGRAPH_URL: liveUrl }), [liveUrl]);

  const clearTimers = useCallback(() => {
    for (const cancel of timers.current) cancel();
    timers.current = [];
  }, []);
  const stopLive = useCallback(() => {
    if (sourceRef.current) sourceRef.current.stop();
    sourceRef.current = null;
  }, []);
  useEffect(() => () => {
    clearTimers();
    stopLive();
  }, [clearTimers, stopLive]);

  // requestAnimationFrame loop only while an edge animates; a tick with no change returns the same state (60 fps).
  const animating = graph.activeAnimations.length > 0;
  useEffect(() => {
    if (!animating) return undefined;
    let frame = requestAnimationFrame(function loop(now) {
      graphDispatch({ type: 'tick', now });
      frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  }, [animating]);

  /**
   * Simulate: one click plays every expected step of the typed fixture, then Done. No network, no key.
   * In the tour, the steps follow the chapter timeline; after a switch from Live, `from` is the pending step and
   * `waitedMs` the time already spent waiting for it (logic/tour.js resumeSchedule).
   */
  const playSimulate = useCallback(({ from = 0, waitedMs = 0 } = {}) => {
    if (!replay.available) return;
    clearTimers();
    setCursor(null);
    graphDispatch({ type: 'reset' });
    setFitKey((k) => k + 1);
    setSim({ ran: true, revealed: 0, observations: replay.observations });
    setSimStatus(RUN_STATUS.RUNNING);
    const at = timeline ? resumeSchedule(timeline.at, from, waitedMs) : simSchedule(scenario);
    const last = at.length - 1;
    const hold = timeline ? timeline.endMs - timeline.at[last] : SCENARIO_STEP_MS;
    at.forEach((delay, i) => {
      timers.current.push(schedule(() => {
        setSim((s) => ({ ...s, revealed: i + 1 }));
        const step = scenario.steps[i];
        const action = stepAnimation(step, replay.observations[step.id]);
        // Simulate never shows a transaction hash on the graph: fixture hashes are not on-chain transactions.
        if (action) graphDispatch({ ...action, ...(action.event ? { event: { ...action.event, txHash: null } } : {}), now: clock() });
      }, delay));
    });
    timers.current.push(schedule(() => setSimStatus(RUN_STATUS.DONE), at[last] + hold));
  }, [clearTimers, replay, scenario, timeline]);

  /**
   * Real run (and Your wallet, with the plan of the visitor's escrow): reads the subgraph only. fresh = false (Retry)
   * keeps the Actual cells already received.
   */
  // Refused attempts of a Real run already shown on the graph (reset by a fresh run).
  const liveAttempted = useRef(new Set());
  const startLive = useCallback((fresh, target = plan) => {
    if (!scenario.live || target.status !== 'mapped' || !availability.available) return;
    stopLive();
    setLiveError(null);
    viewDispatch({ type: 'liveRecovered' });
    if (fresh) {
      setCursor(null);
      liveEvents.current = [];
      liveAttempted.current = new Set();
      graphDispatch({ type: 'reset' });
      setFitKey((k) => k + 1);
      setLive(liveObservations(scenario, withChain([]), { indexed: false, attempts: attemptsRef.current, held: heldRef.current, callerSteps: callerRef.current }));
    }
    setLiveStatus(RUN_STATUS.RUNNING);
    const source = createLiveSource({
      // Steady pace, faster only during an active wait of the visitor's run (quota of the Studio subgraph).
      url: liveUrl, fetch: (...args) => window.fetch(...args), intervalMs: () => rereadIntervalMs({ activeWait: activeWaitRef.current }), schedule, clock, escrowId: target.escrowId, escrowIds: target.escrowIds, until: target.until,
      // Our own runs only: if the subgraph does not answer, Real run replays its recorded response.
      snapshot: target === plan ? RECORDED_SNAPSHOT : null,
    });
    sourceRef.current = source;
    source.start(
      (event, now) => {
        liveEvents.current = [...liveEvents.current, event];
        // While the visitor holds the replay cursor, the graph shows the state at the cursor, not the latest event.
        if (cursorRef.current === null) graphDispatch({ type: 'event', event: annotateLiveEvent(scenario, event), now });
      },
      (err) => {
        if (sourceRef.current !== source) return;
        source.stop();
        sourceRef.current = null;
        // Tour only: a Live failure switches to Simulate on its own, announced by the banner.
        if (tourRef.current) {
          setLiveStatus(RUN_STATUS.IDLE);
          if (autoSwitchRef.current) autoSwitchRef.current('network');
          return;
        }
        setLiveError(err);
        setLiveStatus(RUN_STATUS.IDLE);
        viewDispatch({ type: 'liveUnavailable', reason: getLiveAvailability({ VITE_SUBGRAPH_URL: liveUrl }, { error: err }).reason });
      },
      (info) => {
        if (sourceRef.current === source) setLiveOrigin(info?.origin ?? null);
        if (sourceRef.current === source) setLive(liveObservations(scenario, withChain(liveEvents.current), { indexed: true, attempts: attemptsRef.current, held: heldRef.current, callerSteps: callerRef.current }));
      },
    );
  }, [availability.available, liveUrl, plan, scenario, stopLive]);

  const play = useCallback(() => (view.mode === 'live' ? startLive(true) : playSimulate()), [view.mode, startLive, playSimulate]);
  const stop = useCallback(() => {
    clearTimers();
    stopLive();
    if (view.mode === 'live') setLiveStatus(RUN_STATUS.IDLE);
    else setSimStatus(RUN_STATUS.IDLE);
  }, [clearTimers, stopLive, view.mode]);
  // Switching mode starts from a clean graph: the state of the other mode never shows under the new one.
  // Real run and Your wallet read different escrows: their Actual cells never show under each other.
  const setMode = useCallback((mode) => {
    clearTimers();
    stopLive();
    setCursor(null);
    graphDispatch({ type: 'reset' });
    setSimStatus(RUN_STATUS.IDLE);
    setLiveStatus(RUN_STATUS.IDLE);
    if (mode === 'wallet' || view.mode === 'wallet') {
      liveEvents.current = [];
      setLive(emptyLiveRun());
      setLiveError(null);
    }
    viewDispatch({ type: 'setMode', mode });
    if (onModeChange) onModeChange(mode);
  }, [clearTimers, onModeChange, stopLive, view.mode]);

  // Your wallet: the engine of the scenario's script (connection shared with the top bar), and the Live plan of the
  // visitor's escrow once it is locked.
  const inWallet = view.mode === 'wallet';
  const wallet = useWalletRun({ script: walletScript, active: inWallet });
  // Runs already played with the visitor's wallet in this tab (logic/wallet-history.js). Back on the scenario, nothing
  // starts again by itself: they are listed (WalletHistory.jsx), each one can be read again ('Read the proofs': its
  // escrows, from the subgraph, in the steps panel and on the graph), audited and downloaded; 'Play again' opens the
  // wallet panel for a new run. A run is saved as soon as its first escrow is locked, and updated until it closes.
  const history = useSyncExternalStore(walletHistory.subscribe, walletHistory.getSnapshot, walletHistory.getSnapshot);
  const myRuns = useMemo(() => runsOf(history, scenario.id), [history, scenario.id]);
  const runAudits = useMemo(() => new Map(myRuns.map((r) => [r.key, walletRunAudit(r, WALLET_STACKS)])), [myRuns]);
  const [playAgain, setPlayAgain] = useState(false);
  const [review, setReview] = useState(null);
  const runInPlay = wallet.escrowIds.length > 0;
  useEffect(() => { if (runInPlay) setPlayAgain(true); }, [runInPlay]);
  const showHistory = inWallet && !runInPlay && !playAgain && myRuns.length > 0;
  // A run still open on chain (left while Reactive had not acted yet) is followed live on the way back, without a click.
  // Once followed, it stays selected after it closes (its steps keep the refund or the payment just read).
  const openRun = useMemo(() => myRuns.find(runOpen) ?? null, [myRuns]);
  useEffect(() => { if (showHistory && !review && openRun) setReview(openRun); }, [showHistory, review, openRun]);
  const picked = review ? (myRuns.find((r) => r.key === review.key) ?? review) : openRun;
  const reviewRun = showHistory ? picked : null;
  const startAgain = useCallback(() => { setReview(null); setPlayAgain(true); wallet.restart(); }, [wallet]);
  // E2: both escrows of the run (chapter 1, then E2b), read together as Real run reads escrows 7 and 8.
  const walletEscrowKey = (reviewRun ? reviewRun.escrowIds : wallet.escrowIds).join(',');
  const walletPlan = useMemo(() => (walletEscrowKey === '' ? null : walletRunPlan(walletEscrowKey.split(','))), [walletEscrowKey]);
  // The forged attempt (S3, E6) emits no event: its step comes from the visitor's receipt. A new receipt refreshes the
  // Actual column at once and pulses the DAO → ProofVerifier edge once in --oe-danger (rejected attempt).
  // A run read again: its refused attempts as kept, and S4's check rebuilt from the chain (left before it, or kept
  // without it), never the engine's (it follows the run in play only).
  const reviewAttempts = useMemo(() => (reviewRun
    ? [...reviewRun.attempts.filter((a) => !a.checkpoint), ...chainCheckpoints(walletScript, liveEvents.current.length ? liveEvents.current : reviewRun.events, Date.now() / 1000)]
    : []), [reviewRun, walletScript, live]); // eslint-disable-line react-hooks/exhaustive-deps
  const walletAttempts = inWallet ? (reviewRun ? reviewAttempts : wallet.attempts) : [];
  attemptsRef.current = walletAttempts;
  heldRef.current = inWallet && walletScript ? walletScript.holdSteps : [];
  callerRef.current = inWallet && walletScript ? walletScript.callerSteps : [];
  const attemptKey = walletAttempts.filter((a) => !a.checkpoint && !a.caller).map((a) => a.txHash).join(',');
  // S4: the checkpoint after the old deadline refreshes the Actual column too (no edge pulse: nothing was sent); S5:
  // so does the settled caller of the refund (the visitor's transaction, or the CRON).
  const checkpointKey = walletAttempts.filter((a) => a.checkpoint || a.caller).map((a) => `${a.step}@${a.timestamp}@${a.txHash}`).join(',');
  useEffect(() => {
    if (!attemptKey && !checkpointKey) return;
    setLive((l) => (l.ran ? liveObservations(scenario, withChain(liveEvents.current), { indexed: l.indexed, attempts: attemptsRef.current, held: heldRef.current, callerSteps: callerRef.current }) : l));
  }, [attemptKey, checkpointKey, scenario]); // eslint-disable-line react-hooks/exhaustive-deps
  // Direct chain read of the run in play (escrowState through the wallet, hooks/useWalletRun.js): a step the chain
  // already shows is ticked at once, 'confirmed on-chain, details still indexing', before the subgraph has it. One
  // escrow followed (the last locked); never for a run read again, nor for the refund whose caller only the visitor's
  // receipt settles (S5), nor for E5's 25 escrows.
  const followedIndexed = wallet.escrowIds.at(-1) ?? null;
  const chainRead = inWallet && !reviewRun && walletScript && !walletScript.many && followedIndexed !== null && Number.isInteger(wallet.onchain)
    ? { escrowId: followedIndexed, onchain: wallet.onchain, verified: Boolean(wallet.chainFacts.verified), skip: walletScript.callerSteps?.length ? ['FundsRefunded'] : [] }
    : null;
  const chainKey = chainRead ? `${chainRead.escrowId}:${chainRead.onchain}:${chainRead.verified}` : '';
  chainReadRef.current = chainRead;
  useEffect(() => {
    setLive((l) => (l.ran ? liveObservations(scenario, withChain(liveEvents.current), { indexed: l.indexed, attempts: attemptsRef.current, held: heldRef.current, callerSteps: callerRef.current }) : l));
  }, [chainKey, scenario]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!attemptKey) return;
    graphDispatch({ type: 'attempt', now: clock() });
  }, [attemptKey]);
  useEffect(() => {
    if (!inWallet) return;
    if (walletPlan) {
      startLive(true, walletPlan);
      return;
    }
    // No escrow yet (or 'Start a new try'): clean graph, Actual 'Not run yet'.
    stopLive();
    liveEvents.current = [];
    graphDispatch({ type: 'reset' });
    setLive(emptyLiveRun());
    setLiveStatus(RUN_STATUS.IDLE);
  }, [inWallet, walletPlan, startLive, stopLive]);
  // Closed on chain: the subgraph may still be indexing the last event; stop reading it after a short grace.
  // E2: the run is closed after its second escrow (wallet.closed), not when chapter 1 is released.
  const walletClosed = inWallet && !reviewRun && wallet.closed;
  // The run in play, saved for the visit (public facts only: escrows, transactions, events read from the subgraph).
  const walletAccount = wallet.conn.account;
  useEffect(() => {
    if (!inWallet || reviewRun || wallet.escrowIds.length === 0) return;
    walletHistory.save(runRecord({
      scenarioId: scenario.id, stack: stackOf(scenario.id), account: walletAccount, escrowIds: wallet.escrowIds,
      txs: wallet.run.txs, attempts: wallet.attempts, events: liveEvents.current,
      extra: { faucetTx: wallet.run.faucetTx, topUpTx: wallet.run.toppedUp, resyncTx: wallet.run.resynced },
      now: Date.now() / 1000,
    }));
  }, [inWallet, reviewRun, live, scenario.id, walletAccount, wallet.escrowIds, wallet.run.txs, wallet.attempts,
    wallet.run.faucetTx, wallet.run.toppedUp, wallet.run.resynced]);
  // A run read again keeps its record up to date (an open run closes while it is followed: refund, release).
  const reviewKey = reviewRun?.key ?? null;
  useEffect(() => {
    if (!inWallet || !reviewRun || liveEvents.current.length === 0) return;
    walletHistory.save(runRecord({
      scenarioId: reviewRun.scenarioId, stack: reviewRun.stack, account: reviewRun.account, escrowIds: reviewRun.escrowIds,
      txs: reviewRun.txs, attempts: reviewAttempts, events: liveEvents.current, extra: reviewRun.extra, track: reviewRun.track,
      now: Date.now() / 1000,
    }));
  }, [inWallet, reviewKey, live]); // eslint-disable-line react-hooks/exhaustive-deps
  const currentRunKey = `${scenario.id}:${wallet.escrowIds.join(',')}`;
  const currentAudit = inWallet && (wallet.closed || wallet.ended)
    ? walletRunAudit(history.find((r) => r.key === currentRunKey) ?? null, WALLET_STACKS) : null;
  useEffect(() => {
    if (!walletClosed) return undefined;
    return schedule(() => {
      if (!sourceRef.current) return;
      stopLive();
      setLiveStatus(RUN_STATUS.DONE);
    }, WALLET_GRAPH_GRACE_MS);
  }, [walletClosed, stopLive]);
  const continueInSimulate = useCallback(() => {
    stopLive();
    setLiveStatus(RUN_STATUS.IDLE);
    viewDispatch({ type: 'useSimulate' });
    if (onModeChange) onModeChange('simulate');
  }, [onModeChange, stopLive]);

  // Mode of the pure helpers: Your wallet reads the chain like Real run, on the visitor's escrow (not the mapped one).
  const dataMode = dataModeOf(view.mode);
  const notRunHere = notRunOnTestnet && !inWallet;
  const liveUnavailable = scenario.live && !notRunHere && (availability.reason === 'no_url' || view.liveIssue !== null);
  // Replay cursor: Simulate reveals the steps up to the cursor; Real run keeps only the observations of those steps.
  const stepCount = scenario.steps.length;
  const lastStep = Math.max(0, stepCount - 1);
  const simView = useMemo(() => (cursor === null ? sim : { ...sim, revealed: cursor.index + 1 }), [cursor, sim]);
  const liveView = useMemo(() => (cursor === null || !live.ran
    ? live
    : { ...live, observations: observationsAtCursor(scenario.steps, live.observations, cursor.index) }), [cursor, live, scenario.steps]);
  const cursorAtEnd = cursor !== null && cursor.index >= lastStep;
  // Live status of the Actual column: no Live data, no match.
  const compareStatus = liveStatusOf(liveView, { unavailable: liveUnavailable, done: liveStatus === RUN_STATUS.DONE && (cursor === null || cursorAtEnd) });
  // Expected in Real run = the whole fixture, as in Simulate once Done; Actual = the subgraph of this escrow only.
  const expectedObservations = replay.available ? replay.observations : null;
  const rows = useMemo(
    () => buildRows(scenario, {
      mode: dataMode, sim: simView, live: liveView, liveStatus: compareStatus, expectedObservations, notRunOnTestnet: notRunHere, attemptsFromReceipts: inWallet,
    }),
    [scenario, dataMode, simView, liveView, compareStatus, expectedObservations, notRunHere, inWallet],
  );

  // View model of the step rows (Expected / Actual / Proof link per step): recomputed only when the rows change.
  const viewRows = useMemo(() => stepViewRows(rows, { mode: dataMode }), [rows, dataMode]);
  // Live status of this scenario: 'Not run on testnet yet' is distinct from 'Live is unavailable'.
  const scenarioAvailability = useMemo(
    () => (scenario.live && !inWallet ? scenarioLiveAvailability(plan, availability) : availability),
    [scenario.live, inWallet, plan, availability],
  );

  // A Live run ends when every step is settled.
  useEffect(() => {
    // A step seen on the chain only is not settled for the reads: the subgraph is read until it brings the event.
    if (liveStatus === RUN_STATUS.RUNNING && live.ran && liveSettled(rows) && !hasChainOnly(live.observations)) {
      stopLive();
      setLiveStatus(RUN_STATUS.DONE);
    }
  }, [liveStatus, live.ran, live.observations, rows, stopLive]);

  // The only automatic opening: a diverged row opens level 2 (never level 3).
  const diverged = firstDiverged(rows);
  useEffect(() => {
    if (diverged) viewDispatch({ type: 'diverged' });
  }, [diverged]);

  const simStatusView = cursor === null ? simStatus : cursorAtEnd ? RUN_STATUS.DONE : RUN_STATUS.RUNNING;
  const status = dataMode === 'live' ? liveStatus : simStatusView;
  // Explicit result once the scenario is over, in any mode (green, orange, amber, pink or red: logic/verdict.js).
  // Your wallet: over once the escrow is closed on chain, or at the scenario's own end before it (S3, S4); a lost
  // race (E2), an end reached with the funds not held, or E4 refunded before any top-up are not the expected result.
  const verdict = useMemo(() => scenarioVerdict(scenario, {
    mode: inWallet ? 'wallet' : dataMode === 'live' ? 'live' : 'simulate',
    rows,
    simDone: simStatusView === RUN_STATUS.DONE,
    liveDone: liveStatus === RUN_STATUS.DONE && (cursor === null || cursorAtEnd),
    walletOver: Boolean(wallet.closed || wallet.ended),
    walletFailed: Boolean(wallet.raceLost || (wallet.ended && !wallet.reached && !wallet.closed)
      || (walletScript?.dryStack && wallet.closed && !wallet.run.toppedUp)),
  }), [scenario, inWallet, dataMode, rows, simStatusView, liveStatus, cursor, cursorAtEnd, wallet.closed, wallet.ended, wallet.reached, wallet.raceLost, wallet.run.toppedUp, walletScript]);
  const current = dataMode === 'live' ? (live.ran ? liveCurrent(rows) : -1) : simView.revealed - 1;
  const captionStatus = dataMode === 'live' && live.ran && status === RUN_STATUS.IDLE ? RUN_STATUS.RUNNING : status;
  // Your wallet: the run is under way from the first action, before any event is indexed (first unsettled step current).
  const markStatus = inWallet && !wallet.closed && status === RUN_STATUS.IDLE && wallet.step !== null ? RUN_STATUS.RUNNING : status;
  const baseMarks = stepMarks(rows, { mode: dataMode, status: markStatus, revealed: simView.revealed });
  // Real run and Your wallet: while the graph plays the events, the current row is the one being played.
  const playing = dataMode === 'live' ? playingRow(rows, graph) : -1;
  const marks = withPlaying(baseMarks, playing);
  const notifications = useMemo(() => {
    // Simulate: the steps revealed at the replay cursor (or by the run as it plays).
    const sim = simView;
    return dataMode === 'live'
      ? notificationsByStep(scenario.steps, liveView.observations)
      : notificationsByStep(scenario.steps.slice(0, sim.revealed), sim.observations, { simulated: true });
  }, [dataMode, scenario, liveView.observations, simView]);
  // Real browser notifications in Real run, only for events that happen while the screen is open (never for a run
  // played days ago): logic/browser-notify.js. Your wallet notifies from the on-chain close (hooks/useWalletRun.js).
  const openedAtS = useRef(Math.floor(Date.now() / 1000));
  const notifiedTags = useRef(new Set());
  useEffect(() => {
    if (view.mode !== 'live') return;
    for (const note of freshNotifications(notifications, live.observations, { sinceS: openedAtS.current, sent: notifiedTags.current })) {
      notifiedTags.current.add(note.tag);
      announce(note);
    }
  }, [view.mode, notifications, live.observations]);
  const data = useMemo(() => (dataMode === 'live'
    ? scenarioData(scenario.steps, liveView.observations)
    : scenarioData(scenario.steps.slice(0, simView.revealed), simView.observations)),
  [dataMode, scenario, liveView.observations, simView]);

  // Replay controls: the cursor of the visitor, or else the position of the run being played.
  const runIndex = Math.min(lastStep, Math.max(0, current));
  const replayAction = useCallback((action) => {
    const held = cursorRef.current;
    if (held === null) {
      const ran = dataMode === 'live' ? live.ran : sim.ran;
      const running = status === RUN_STATUS.RUNNING;
      if (dataMode === 'live') {
        // Real run: Play reads the subgraph; the cursor moves over the steps once they are read.
        if (!ran) {
          if (action.type === 'toggle' || action.type === 'play') play();
          return;
        }
      } else if (!replay.available) return;
      // The visitor takes the cursor: automatic timers stop; Simulate keeps every step of the fixture at hand.
      clearTimers();
      if (dataMode !== 'live') {
        if (!ran) {
          graphDispatch({ type: 'reset' });
          setFitKey((k) => k + 1);
        }
        setSim({ ran: true, revealed: stepCount, observations: replay.observations });
        setSimStatus(RUN_STATUS.DONE);
      }
      const base = { index: ran ? runIndex : 0, playing: running, count: stepCount };
      setCursor(replayReducer(base, action));
      return;
    }
    setCursor((c) => replayReducer(c ?? held, action));
  }, [clearTimers, dataMode, live.ran, play, replay, runIndex, sim.ran, status, stepCount]);
  // Play: one step per SCENARIO_STEP_MS, as the run itself.
  useEffect(() => {
    if (!cursor || !cursor.playing) return undefined;
    return schedule(() => setCursor((c) => (c ? replayReducer(c, { type: 'tick' }) : c)), SCENARIO_STEP_MS);
  }, [cursor]);
  // Graph at the cursor: one step forward animates that step; any other move rebuilds the graph at once.
  const shownIndex = useRef(null);
  const cursorIndex = cursor === null ? null : cursor.index;
  useEffect(() => {
    if (cursorIndex === null) {
      shownIndex.current = null;
      return;
    }
    const obs = dataMode === 'live' ? live.observations : replay.observations;
    const forward = shownIndex.current !== null && cursorIndex === shownIndex.current + 1;
    if (!forward) graphDispatch({ type: 'reset' });
    const past = clock() - 1e7;
    for (let i = forward ? cursorIndex : 0; i <= cursorIndex; i += 1) {
      const step = scenario.steps[i];
      const action = !step ? null
        : dataMode === 'live' ? liveStepAnimation(step, obs?.[step.id], rowsRef.current?.[i]?.status) : stepAnimation(step, obs?.[step.id]);
      if (!action) continue;
      // Simulate never shows a transaction hash on the graph: fixture hashes are not on-chain transactions.
      const shown = dataMode !== 'live' && action.event ? { ...action, event: { ...action.event, txHash: null } } : action;
      graphDispatch({ ...shown, now: i === cursorIndex ? clock() : past });
    }
    shownIndex.current = cursorIndex;
  }, [cursorIndex, dataMode, live.observations, replay.observations, scenario.steps]);
  // Tour only: switch from Live to Simulate (timeout, Live error, 'Switch to Simulate'), announced by the banner. The
  // Live cells already received stay in Actual; the chapter goes on in Simulate from the pending step.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // Real run played without the cursor: a refused attempt settled as 'Not indexed' shows on ProofVerifier, once.
  useEffect(() => {
    if (dataMode !== 'live' || cursor !== null) return;
    for (const r of rows) {
      if (liveAttempted.current.has(r.stepId)) continue;
      const action = r.step.type === STEP_TYPES.REJECTED ? liveStepAnimation(r.step, null, r.status) : null;
      if (!action) continue;
      liveAttempted.current.add(r.stepId);
      graphDispatch({ ...action, now: clock() });
    }
  }, [rows, dataMode, cursor]);
  const watchdog = useMemo(() => (inTour
    ? createLiveWatchdog({ schedule, clock, onTimeout: ({ stepId }) => autoSwitchRef.current && autoSwitchRef.current('timeout', stepId) })
    : null), [inTour]);
  const autoSwitch = useCallback((reason, stepId = null) => {
    const current = tourRef.current;
    if (!current) return;
    const liveRows = rowsRef.current;
    const from = firstUnsettled(liveRows);
    const waitedMs = watchdog ? watchdog.waitedMs() : 0;
    if (watchdog) watchdog.stop();
    stopLive();
    setLiveStatus(RUN_STATUS.IDLE);
    viewDispatch({ type: 'useSimulate' });
    current.onSwitched({ reason, stepId: stepId ?? liveRows[from]?.stepId ?? null });
    playSimulate({ from, waitedMs });
  }, [playSimulate, stopLive, watchdog]);
  autoSwitchRef.current = autoSwitch;

  // Tour watchdog: re-armed by each new settled Live step, stopped outside a Live run.
  const settled = settledCount(rows);
  const pendingStepId = rows[firstUnsettled(rows)]?.stepId ?? null;
  useEffect(() => {
    if (!watchdog) return;
    if (view.mode === 'live' && liveStatus === RUN_STATUS.RUNNING) watchdog.progress(settled, pendingStepId);
    else watchdog.stop();
  }, [watchdog, view.mode, liveStatus, settled, pendingStepId]);
  useEffect(() => () => {
    if (watchdog) watchdog.stop();
  }, [watchdog]);

  // Tour: the reading level is kept from one chapter to the next.
  const showSteps = view.level >= LEVELS.STEPS;
  // Your wallet: the wallet panel is a right drawer, open by default. Under 1280 px only one drawer is open at a time
  // (steps on the left, wallet on the right), so the graph keeps a readable width; the wallet wins at first.
  const [walletOpen, setWalletOpen] = useState(true);
  // Compact screens (900 px or less, e.g. a window at half width or a phone): one pane at a time, chosen with a
  // segmented control (Graph | Steps | Wallet), iOS style, instead of drawers stacked under the graph.
  const [pane, setPane] = useState(inWallet ? 'wallet' : 'graph');
  useEffect(() => {
    if (!inWallet && pane === 'wallet') setPane('graph');
  }, [inWallet, pane]);
  const choosePane = (next) => {
    setPane(next);
    if (next === 'steps' && view.level < LEVELS.STEPS) viewDispatch({ type: 'toggleSteps' });
    if (next === 'wallet') setWalletOpen(true);
  };
  const panes = inWallet ? ['graph', 'steps', 'wallet'] : ['graph', 'steps'];
  // Your wallet on a compact screen: the run leads the visitor (logic/compact-pane.js). A new action to do in the
  // wallet opens the Wallet pane; once only Reactive is left to act (or the run is over), back to the Graph.
  const walletNow = { step: inWallet ? wallet.step : null, closed: Boolean(wallet.closed), busy: wallet.busy };
  const needsYou = inWallet && !showHistory && walletNeedsYou(walletNow);
  // Active wait of the run in play: the subgraph is read faster, for this run only, until it is settled.
  const chainAhead = dataMode === 'live' && hasChainOnly(liveView.observations);
  const activeWait = isActiveWait({
    inWallet, reviewing: Boolean(reviewRun), locked: runInPlay, needsYou, closed: Boolean(wallet.closed), indexing: chainAhead,
  });
  useEffect(() => {
    if (activeWaitRef.current === activeWait) return;
    activeWaitRef.current = activeWait;
    if (sourceRef.current && sourceRef.current.reschedule) sourceRef.current.reschedule();
  }, [activeWait]);
  // Your wallet: while the next action is the visitor's, the turning halo sits on the node it lands on (the graph only
  // moves once the subgraph has indexed the transaction).
  const youHere = inWallet && !showHistory ? walletHereNode(walletNow) : null;
  const graphNodes = useMemo(() => withHere(graph.nodes, youHere), [graph.nodes, youHere]);
  const walletPrev = useRef(null);
  useEffect(() => {
    if (!inWallet) { walletPrev.current = null; return; }
    const target = walletPrev.current === null ? null : autoPane(walletPrev.current, walletNow);
    walletPrev.current = walletNow;
    if (target) choosePane(target);
  }, [inWallet, walletNow.step, walletNow.closed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (inWallet && isNarrow()) {
      setWalletOpen(true);
      if (view.level >= LEVELS.STEPS) viewDispatch({ type: 'toggleSteps' });
    }
  }, [inWallet]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (tourRef.current && tourRef.current.onShowSteps) tourRef.current.onShowSteps(showSteps);
  }, [showSteps]);

  // Tour: end of the chapter. In Live the last step stays on screen for its script duration, like in Simulate.
  useEffect(() => {
    if (!inTour || status !== RUN_STATUS.DONE) return undefined;
    const hold = view.mode === 'live' ? liveHoldMs(tourScript) : 0;
    return schedule(() => {
      if (tourRef.current) tourRef.current.onChapterDone();
    }, hold);
  }, [inTour, status, view.mode, tourScript]);

  // Caption: in Real run, the step label never announces an amount that is not the real escrow's.
  // Your wallet has no Play: before the visitor's escrow is read, the caption points to the wallet panel.
  const caption = inWallet && !live.ran ? t('wallet.caption.idle') : captionFor(scenario, { status: captionStatus, current, mode: dataMode, escrow: data });

  const liveDisabled = !scenario.live
    ? t('live.unavailable.simOnly')
    : notRunOnTestnet ? t('live.notRunOnTestnet')
      : availability.reason === 'no_url' ? t('live.unavailable.missingUrl') : null;
  const simulateDisabled = replay.available ? null : t('picker.card.noFixture');
  const canPlay = view.mode === 'live' ? liveDisabled === null : replay.available;
  // Replay controls in Simulate and Real run (not in the tour, which plays itself, nor in Your wallet, which is live).
  const showReplay = !inTour && !inWallet && canPlay;
  const useSimulateNow = inTour ? () => autoSwitch('manual') : continueInSimulate;

  // Tour: the chapter plays on its own at mount, started by the 'Play the demo' click (nothing else to press).
  // Mount only: TourScreen remounts this screen for each chapter and for Replay.
  useEffect(() => {
    if (!tourRef.current) return;
    if (view.mode !== 'live') playSimulate();
    else if (liveDisabled !== null) autoSwitch('no_url');
    else startLive(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // HUD header: scenario id in a mono pill, then its name (tour: 'Play the demo' tag first).
  const screenTitle = (
    <>
      {inTour && <span className="hud-tour-tag">{t('tour.cta')}</span>}
      <span className="hud-id">{scenario.id}</span>
      <span className="hud-title-name">{t(scenario.titleKey)}</span>
    </>
  );
  // Flight recorder: steps done, latest real block time (Real run only; Simulate has no on-chain time).
  const doneCount = marks.filter((m) => m === 'done').length;
  const lastBlock = view.mode === 'live' ? lastBlockTime(live.observations) : null;
  // Your wallet: the command bar status is the next action of the script (or the wait, or Done once closed).
  const walletStatus = !inWallet ? null
    : walletClosed ? t('run.status.done')
      : wallet.step === 'hold' ? t('wallet.status.hold')
      : wallet.step === 'release' || wallet.step === 'expire' ? t(`wallet.status.${wallet.step}`)
      : wallet.step === 'watch' ? t(walletScript?.endsBeforeClose ? walletScript.watchKey : 'wallet.status.watch')
        : t('wallet.status.next', { action: t(wallet.step === 'connect' ? 'wallet.connect' : wallet.step === 'switch' ? 'wallet.switch' : `wallet.step.${wallet.step}`) });
  // Level 2: steps Expected / Actual, in the left drawer (the wallet panel has the right drawer in Your wallet).
  const stepsPanel = view.level >= LEVELS.STEPS ? (
    <StepsLevel
      scenario={scenario}
      rows={rows}
      viewRows={viewRows}
      marks={marks}
      mode={dataMode}
      liveRan={live.ran}
      liveUnavailable={liveUnavailable}
      liveStatus={compareStatus}
      selectedStep={view.selectedStep}
      onSelectStep={(stepId) => viewDispatch({ type: 'selectStep', stepId })}
      onCloseProof={() => viewDispatch({ type: 'closeProof' })}
      proofProps={{ signatureOf, data, prove }}
      notifications={notifications}
    />
  ) : null;

  return (
    <div className={`cockpit level-${view.level}`}>
      <TopBar title={screenTitle} onBack={onBack}>
        <span className={`pill${dataMode === 'live' ? ' is-live' : ''}`}>
          {t(inWallet ? 'run.dataSource.wallet' : view.mode === 'live' ? 'run.dataSource.live' : 'run.dataSource.sim')}
        </span>
        {inTour && <TourTimer timer={tour.timer} />}
        {!inTour && onNavigate && <ScenarioNav id={scenario.id} onGo={onNavigate} onHome={onBack} />}
      </TopBar>
      {/* The run and replay bars and the live notes in a named region (axe 20/11: no content outside a landmark); display: contents keeps
          the cockpit grid as it was. */}
      <section className="run-bars" aria-label={t('run.region.aria')}>
      {inTour ? (
        <div className="command-bar hud-command" role="group" aria-label={t('run.controls.aria')}>
          <span className="tour-chapter">{t('caption.chapter', { n: tour.number, total: tour.total, title: t(tour.chapter.titleKey) })}</span>
          {tour.chapter.noteKey && <span className="tour-note">{t(tour.chapter.noteKey)}</span>}
          {status === RUN_STATUS.RUNNING && view.mode === 'live' && (
            <button type="button" className="ghost" onClick={useSimulateNow}>{t('run.switchToSimulate')}</button>
          )}
          {tour.done && (
            <button type="button" className="cta" onClick={tour.onReplay}>
              <Icon name="replay" size={14} /> {t('run.replay')}
            </button>
          )}
          <span className="status run-status">{tour.done ? t('run.status.done') : statusText(scenario, { status, current })}</span>
        </div>
      ) : (
        <CommandBar
          mode={view.mode}
          onModeChange={setMode}
          status={status}
          statusText={walletStatus ?? statusText(scenario, { status, current })}
          canPlay={canPlay}
          playBlockedReason={view.mode === 'live' ? liveDisabled : simulateDisabled}
          onPlay={play}
          onStop={stop}
          simulateDisabled={simulateDisabled}
          liveDisabled={liveDisabled}
          onSwitchToSimulate={continueInSimulate}
          showWallet={walletScript !== null}
          withPlay={!showReplay}
        />
      )}
      {showReplay && (
        <ReplayControls
          count={stepCount}
          index={cursor === null ? runIndex : cursor.index}
          playing={cursor === null ? status === RUN_STATUS.RUNNING && dataMode !== 'live' : cursor.playing}
          onAction={replayAction}
          label={caption}
        />
      )}
      {inTour && tour.banner && <p className="tour-banner" role="status">{tour.banner}</p>}
      {view.mode === 'live' && plan.status === 'mapped' && plan.until !== null && (
        <p className="live-cutoff">{t('live.until', { time: new Date(plan.until * 1000).toISOString().slice(0, 16).replace('T', ' ') })}</p>
      )}
      {view.mode === 'live' && plan.status === 'mapped' && !tour && <div className="run-audit-bar live-cutoff"><RunAudit scenarioId={scenario.id} /></div>}
      {view.mode === 'live' && liveOrigin === 'recorded' && <RecordedNote date={recordedDate(RECORDED_SNAPSHOT)} />}
      {chainAhead && (
        <p className="story-note live-indexing" role="status" data-key="live.chainAhead">
          <Icon name="dot" size={14} /> <strong>{t('live.chainAhead')}</strong>
          <span className="live-recorded-detail"> · {t('live.chainAhead.detail')}</span>
        </p>
      )}
      </section>
      <div className="pane-switch" role="tablist" aria-label={t('pane.aria')}>
        {panes.map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={pane === p}
            className={`pane-switch-option${pane === p ? ' is-on' : ''}`}
            onClick={() => choosePane(p)}
          >
            {t(`pane.${p}`)}
            {p === 'wallet' && needsYou && pane !== 'wallet' && (
              <span className="pane-badge" aria-label={t('pane.wallet.needs')}>!</span>
            )}
          </button>
        ))}
      </div>
      {needsYou && pane !== 'wallet' && (
        <button type="button" className="pane-next" onClick={() => choosePane('wallet')}>
          <span className="pane-next-badge" aria-hidden="true">!</span>
          <span className="pane-next-text">{t('pane.next', { step: t(nextStepKey(wallet.step)) })}</span>
          <Icon name="next" size={14} />
        </button>
      )}
      <main className={`layout pane-${pane}${stepsPanel ? ' has-steps' : ''}${inWallet && walletOpen ? ' has-wallet' : ''}${inWallet ? ' is-wallet' : ''}`}>
        {stepsPanel}
        <div className="stage">
          <StoryLevel
            scenario={scenario}
            mode={view.mode}
            walletFollowing={walletPlan !== null}
            simAvailable={replay.available}
            availability={scenarioAvailability}
            liveIssue={view.liveIssue}
            liveError={liveError}
            onRetry={() => startLive(false, inWallet && walletPlan ? walletPlan : plan)}
            onUseSimulate={useSimulateNow}
            escrow={dataMode === 'live' ? data : null}
          />
          <ResultBanner verdict={verdict} scenarioId={scenario.id} mode={inWallet ? 'wallet' : dataMode === 'live' ? 'live' : 'simulate'} next={!inTour && onNavigate ? nextScenario : null} onNext={onNavigate} />
          <CockpitGraph nodes={graphNodes} edges={graph.edges} fitKey={fitKey} />
          <div className="caption-bar hud-recorder" role="group" aria-label={t('hud.recorder.aria')}>
            <span className={`hud-rec is-${status}`}>{t(REC_KEY[status] ?? REC_KEY.idle)}</span>
            <p className="caption" aria-live="polite">{caption}</p>
            <ol className="hud-track" aria-hidden="true">
              {marks.map((mark, i) => (
                <li
                  key={rows[i].step.id}
                  className={`hud-tick is-${mark}${rows[i].step.type === STEP_TYPES.REJECTED ? ' is-rejected' : ''}`}
                  title={t('hud.recorder.step', { n: i + 1, mark: t(MARK_KEY[mark] ?? MARK_KEY.next) })}
                />
              ))}
            </ol>
            <span className="hud-count">{t('hud.recorder.count', { current: doneCount, total: scenario.steps.length })}</span>
            {lastBlock !== null && <span className="hud-time">{t('hud.recorder.lastBlock', { time: formatAbsoluteUtc(lastBlock) })}</span>}
          </div>
          {/* Edge tab of the steps panel, on the LEFT edge of the stage: it hangs on the panel's right edge when the
              panel is open, on the left edge of the screen when it is closed; the same button shows and hides it. */}
          <button
            type="button"
            className={`steps-tab${showSteps ? ' is-open' : ''}`}
            aria-expanded={showSteps}
            aria-controls="steps-panel"
            aria-label={t(showSteps ? 'level.hideSteps' : 'level.showSteps')}
            title={t(showSteps ? 'level.hideSteps' : 'level.showSteps')}
            onClick={() => { if (!showSteps && inWallet && walletOpen && isNarrow()) setWalletOpen(false); viewDispatch({ type: 'toggleSteps' }); }}
          >
            <Icon name={showSteps ? 'back' : 'next'} size={16} />
            <span className="steps-tab-label" aria-hidden="true">{t('level.tab')}</span>
          </button>
          {/* Your wallet: edge tab of the wallet panel, on the RIGHT edge of the stage (same behaviour, mirrored). */}
          {inWallet && (
            <button
              type="button"
              className={`wallet-tab${walletOpen ? ' is-open' : ''}`}
              aria-expanded={walletOpen}
              aria-controls="wallet-panel"
              aria-label={t(walletOpen ? 'wallet.tab.hide' : 'wallet.tab.show')}
              title={t(walletOpen ? 'wallet.tab.hide' : 'wallet.tab.show')}
              onClick={() => { if (!walletOpen && showSteps && isNarrow()) viewDispatch({ type: 'toggleSteps' }); setWalletOpen((o) => !o); }}
            >
              <Icon name={walletOpen ? 'next' : 'back'} size={16} />
              <span className="steps-tab-label" aria-hidden="true">{t('wallet.tab')}</span>
            </button>
          )}
        </div>
        {inWallet && walletOpen && (showHistory
          ? <WalletHistory scenario={scenario} runs={myRuns} auditOf={(r) => runAudits.get(r.key) ?? null} reviewing={reviewRun?.key ?? null} onReview={setReview} onPlayAgain={startAgain} />
          : <WalletPanel scenario={scenario} script={walletScript} w={wallet} after={currentAudit && <WalletRunActions audit={currentAudit} />} />)}
      </main>
    </div>
  );
}

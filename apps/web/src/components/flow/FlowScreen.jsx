// Signed plan, one step at a time (#/plan/flow). The shell around the four steps: header (breadcrumb, help, wallet pill: the state only),
// step bar, the step on screen (left), the "Your plan at a glance" panel (right, sticky; under the content below 900 px)
// and the one main button (logic/flow-state.js). The agreement, signature, block and funds logic is that of
// components/SignedPlanScreen.jsx (useSignedPlan, usePlanWallet, useWalletBalances), used here as it is.
// Copy: copy/signed/flowscreen.js (prefix signed.flowscreen.).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TopBar from '../TopBar.jsx';
import Icon from '../Icon.jsx';
import SignedPlanHowTo from '../SignedPlanHowTo.jsx';
import WalletChooser from '../WalletChooser.jsx';
import FlowPlanStep from './FlowPlanStep.jsx';
import FlowWalletsStep from './FlowWalletsStep.jsx';
import FlowGlance from './FlowGlance.jsx';
import FlowStepNav from './FlowStepNav.jsx';
import FlowWalletPill from './FlowWalletPill.jsx';
import FlowActionBar from './FlowActionBar.jsx';
import './flow-screen.css';
import { t } from '../../copy/en.js';
import { useWalletConnection } from '../../hooks/wallet-connection.jsx';
import { useSignedPlan } from '../../hooks/useSignedPlan.js';
import { useWalletBalances } from '../../hooks/useWalletBalances.js';
import { usePlanWallet } from '../../hooks/usePlanWallet.js';
import { contractsFor, DEPLOYMENTS } from '../../hooks/stack-contracts.js';
import { prefillPlan } from '../../logic/flow-prefill.js';
import { canonicalJson, emptySignedPlan, normalizeSignedPlan, reviseSignedPlan, validateSignedPlan } from '../../logic/signed-plan.js';
import { ROLES } from '../../logic/signed-plan-sign.js';
import { actionsModel } from '../../logic/signed-plan-actions.js';
import { fundsNeeds, fundsReport } from '../../logic/signed-plan-funds.js';
import { ladderEscrows, ladderToBuilderPlan } from '../../logic/signed-plan-ladder.js';
import { withAgreement } from '../../logic/signed-plan-link.js';
import { formatBaseUnits } from '../../logic/signed-plan-banner.js';
import { flowState } from '../../logic/flow-state.js';
import { PLAN_CAP_BASE_UNITS, planFromHash } from '../../logic/plan-builder.js';
import { SEPOLIA_CHAIN_ID } from '../../logic/wallet.js';
import { PLAN_SCENARIO_ID, runPlanName, runRecord, walletHistory } from '../../logic/wallet-history.js';
import { indexedEscrowId } from '../../logic/stacks.js';
import { PLAN_NEW, routeHash, trackingBase } from '../../logic/routes.js';
import { readToken } from '../../logic/token-amount.js';

const nowSeconds = () => Math.floor(Date.now() / 1000);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PARTY_FIELDS = new Set(['homeowner', 'trade', 'approver', 'parties']);
const SIGNATURE_ICON = Object.freeze({ valid: 'check', missing: 'pending', invalid: 'cross' });
// Callback fee of one lock on the deployed contract (0.0005 ETH, read on-chain once a wallet is connected): the funds
// are counted with it as long as no wallet could read it, so the ETH needed is never understated.
const FALLBACK_CALLBACK_FEE_WEI = 500_000_000_000_000n;

/** Why the lock is refused (a copy key), or null when the connected wallet may lock this agreement. */
function lockRefusal({ valid, complete, role, sameContract }) {
  if (!valid) return 'plan.sign.lock.invalid';
  if (!complete) return 'plan.sign.lock.incomplete';
  if (role !== 'homeowner') return 'plan.sign.lock.notHomeowner';
  if (!sameContract) return 'plan.sign.otherContract';
  return null;
}

/** A role in the params of a copy key becomes its visible name (the flow state passes the role, never the word). */
const withRoleName = (params) => (params && params.role ? { ...params, roleName: t(`signed.actions.role.${params.role}`) } : params);
const textOf = (item) => t(item.labelKey, withRoleName(item.params));

/** The plan as the validator reads it: a blank number counts as 0, which the rules refuse. */
function zeroBlanks(plan) {
  const zero = (v) => (v === '' ? 0 : v);
  return {
    ...plan,
    steps: plan.steps.map((s) => ({ ...s, plannedMinutes: zero(s.plannedMinutes), finalMinutes: zero(s.finalMinutes) })),
    penalty: { ...plan.penalty, percent: zero(plan.penalty.percent), everyMinutes: zero(plan.penalty.everyMinutes) },
  };
}

/** A made-up address (distinct for each n) standing in where a real one is missing and only the schedule is read. */
const standIn = (n) => `0x${String(n + 1).repeat(40)}`;

/** The same plan with three distinct addresses: the real ones when they are valid, made-up ones otherwise. */
function withStandIns(plan) {
  const next = { ...plan };
  const used = new Set();
  ROLES.forEach((role, i) => {
    const own = plan[role];
    next[role] = ADDRESS.test(own) && !used.has(own) ? own : standIn(i);
    used.add(next[role]);
  });
  return normalizeSignedPlan(next);
}

/**
 * Agreement the signature hook starts from while no agreement exists yet (it needs a plan it can fingerprint and encode):
 * never shown, never signed, replaced by the agreement made at 'Review and sign'.
 */
function placeholderAgreement(escrow, chainId) {
  const plan = normalizeSignedPlan({
    v: 1,
    chainId,
    escrow: ADDRESS.test(escrow) ? escrow : standIn(3),
    name: 'Plan',
    homeowner: standIn(0),
    trade: standIn(1),
    approver: standIn(2),
    steps: [{ label: 'Step', amount: '1', plannedMinutes: 3, finalMinutes: 10 }],
    penalty: { tranches: 0, percent: 1, everyMinutes: 1 },
    revision: 1,
    previous: null,
  });
  return Object.freeze({ plan, signatures: Object.freeze({}) });
}

const clonePlan = (plan) => ({ ...plan, steps: plan.steps.map((s) => ({ ...s })), penalty: { ...plan.penalty } });
/** Same plan whatever its version number: what the signatures cover, for the comparison with the plan being edited. */
const contentKey = (plan) => canonicalJson({ ...plan, revision: 1, previous: null });

/**
 * Props: { agreement (agreement of a received link, or null for a new plan), onBack, onLocked (receives the tracking
 * hash once the funds are locked) }.
 */
export default function FlowScreen({ agreement = null, onBack, onLocked }) {
  const conn = useWalletConnection();
  const { account, chainOk, wallets, chosen, busy: connecting, error: connError } = conn;
  const { escrow } = useMemo(() => contractsFor(null), []);
  const token = useMemo(() => readToken(), []);
  const decimals = token?.decimals ?? 0;
  const symbol = token?.symbol ?? '';
  const helpRef = useRef(null);
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  // The plan being written (free fields may be blank, so the grey typical values show) and the agreement made from it.
  const [draft, setDraft] = useState(() => (agreement
    ? clonePlan(agreement.plan)
    : (prefillPlan({
      registry: DEPLOYMENTS.main,
      existingNames: walletHistory.getSnapshot().map(runPlanName).filter(Boolean),
      escrow: String(escrow ?? ''),
      chainId: SEPOLIA_CHAIN_ID,
      homeowner: account ?? '',
    }) ?? {
      ...emptySignedPlan({ escrow: String(escrow ?? ''), chainId: SEPOLIA_CHAIN_ID, homeowner: account ?? '' }),
      steps: [{ label: '', amount: '', plannedMinutes: '', finalMinutes: '' }],
      penalty: { tranches: 2, percent: 5, everyMinutes: 2 },
    })));
  const [started, setStarted] = useState(Boolean(agreement));
  const initial = useMemo(() => agreement ?? placeholderAgreement(String(escrow ?? ''), SEPOLIA_CHAIN_ID), []); // eslint-disable-line react-hooks/exhaustive-deps
  const state = useSignedPlan(initial);
  const { agreement: made, hash, role, busy: signing, propose, shareHash } = state;
  const { busy, error, progress, partialHash, lockPlan, lockFee } = usePlanWallet();

  const [view, setView] = useState(agreement ? 3 : 1);
  const [lockedHash, setLockedHash] = useState(null);
  const [chooser, setChooser] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [refusal, setRefusal] = useState(null);

  // The Homeowner of a new plan is the connected wallet, whatever the visitor typed.
  useEffect(() => {
    if (started) return;
    const me = String(account ?? '').toLowerCase();
    setDraft((p) => (p.homeowner === me ? p : { ...p, homeowner: me }));
  }, [account, started]);

  // What the plan on screen is worth: the schedule (step 1) and the three addresses (step 2) are checked apart.
  const settled = useMemo(() => normalizeSignedPlan(zeroBlanks(draft)), [draft]);
  const errors = useMemo(
    () => (settled ? validateSignedPlan(settled, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }).errors : []),
    [settled, decimals],
  );
  const planValid = Boolean(settled) && !errors.some((e) => !PARTY_FIELDS.has(e.field));
  const partiesValid = Boolean(settled) && !errors.some((e) => PARTY_FIELDS.has(e.field));
  // The signatures belong to the agreement; they count only while the plan on screen is that agreement.
  const inSync = started && planValid && partiesValid && contentKey(made.plan) === contentKey(settled);
  const status = inSync ? state.status : null;

  const { balances, refresh } = useWalletBalances(settled ?? draft);
  const report = useMemo(() => (planValid
    ? fundsReport(fundsNeeds(settled, { decimals, callbackFeeWei: lockFee ?? FALLBACK_CALLBACK_FEE_WEI }), balances, settled)
    : null), [planValid, settled, decimals, lockFee, balances]);
  const glancePlan = useMemo(() => (planValid ? withStandIns(settled) : null), [planValid, settled]);

  const busyNow = signing || Boolean(busy) || Boolean(connecting);
  const model = inSync
    ? actionsModel({ plan: made.plan, status, account, chainOk, locked: false, busy: busyNow, connected: Boolean(account) })
    : null;
  const flowInput = {
    plan: settled, planValid, partiesValid, status, locked: Boolean(lockedHash), account, connected: Boolean(account), chainOk,
    busy: busyNow, expected: model?.expected ?? null,
  };
  const reached = flowState(flowInput);
  const shown = Math.min(view, reached.current);
  const flow = shown === reached.current ? reached : flowState({ ...flowInput, view: shown });

  // The third signature moves the screen on to the lock.
  const complete = Boolean(status?.complete);
  useEffect(() => { if (complete) setView(4); }, [complete]);

  // Every signature or new version rewrites the address (no hashchange: the screen stays as it is).
  const flowHash = useMemo(() => shareHash.replace('#/plan/sign?', '#/plan/flow?'), [shareHash]);
  useEffect(() => {
    if (started && typeof window !== 'undefined' && window.location.hash !== flowHash) window.history.replaceState(null, '', flowHash);
  }, [started, flowHash]);
  const link = `${window.location.origin}${window.location.pathname}${flowHash}`;

  const sameContract = made.plan.chainId === SEPOLIA_CHAIN_ID && made.plan.escrow === String(escrow ?? '').toLowerCase();
  const madeValid = useMemo(() => validateSignedPlan(made.plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }).ok, [made.plan, decimals]);
  const blocked = inSync ? lockRefusal({ valid: madeValid, complete, role, sameContract }) : null;

  // A locked plan is kept under 'Your projects' with its tracking address (no agreement in it: never a signature in
  // the history) and the fingerprint of the signed plan, a public fact.
  const remember = useCallback((trackingHash) => {
    const { indexStack } = contractsFor(null);
    const ids = (planFromHash(trackingHash)?.steps ?? []).map((s) => indexedEscrowId(s.escrowId, indexStack));
    walletHistory.save(runRecord({
      scenarioId: PLAN_SCENARIO_ID, account, escrowIds: ids, track: trackingBase(trackingHash), now: nowSeconds(), extra: { planHash: hash },
    }));
  }, [account, hash]);
  useEffect(() => {
    if (partialHash) remember(partialHash);
  }, [partialHash, remember]);

  const onConnect = () => {
    setChooser(true);
    return wallets?.length === 1 ? conn.connect(wallets[0]) : conn.connect();
  };
  const onLock = async () => {
    setRefusal(null);
    if (blocked) { setRefusal(blocked); return; }
    const trackingHash = await lockPlan(ladderToBuilderPlan(made.plan, decimals));
    if (!trackingHash) return;
    remember(trackingHash);
    setLockedHash(trackingHash);
    onLocked?.(withAgreement(trackingHash, made));
  };
  const onFollow = () => {
    const trackingHash = lockedHash ?? partialHash;
    if (trackingHash) onLocked?.(withAgreement(trackingHash, made));
  };
  // 'Review and sign': the agreement is made from the plan on screen. A plan that changed after it was made is a new
  // version (the signatures are erased, after a confirmation when there are some).
  const onReview = () => {
    if (!planValid || !partiesValid || !settled) return;
    if (!started) {
      propose(settled);
      setStarted(true);
    } else if (!inSync) {
      const hasSignature = ROLES.some((r) => state.status[r] === 'valid');
      if (hasSignature && !window.confirm(t('signed.review.confirm.propose'))) return;
      const changes = Object.fromEntries(['name', ...ROLES, 'steps', 'penalty'].map((k) => [k, settled[k]]));
      const next = reviseSignedPlan(made.plan, changes);
      if (!next) return;
      propose(next);
    }
    setView(3);
  };
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setCopyFailed(false);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };
  const openHelp = () => helpRef.current?.querySelector('.signed-howto-open')?.click();
  const go = (n) => {
    if (n === 5) onFollow();
    else setView(n);
  };

  const PRIMARY = {
    connect: onConnect,
    switchChain: () => conn.switchChain(),
    switchAccount: () => conn.connect(),
    continue: () => go(shown + 1),
    review: onReview,
    sign: () => state.sign(),
    lock: onLock,
    follow: onFollow,
  };
  const SECONDARY = { back: () => go(shown - 1), copy: copyLink, help: openHelp };

  const crumbs = [
    { label: t('app.back'), onClick: onBack },
    { label: t('crumbs.projects'), onClick: () => { window.location.hash = routeHash(PLAN_NEW); } },
    { label: t('signed.flowscreen.crumb') },
  ];
  const next = { key: flow.next.key, params: withRoleName(flow.next.params) };
  const showChooser = !account && (chooser || shown >= 2);
  const escrows = planValid ? ladderEscrows(settled, decimals) : [];
  const total = escrows.reduce((sum, e) => sum + e.amountBaseUnits, 0n);

  return (
    <div className="plan-page">
      <TopBar title={t('signed.flowscreen.crumb')} onBack={onBack} crumbs={crumbs} />
      <main className="plan-screen signed-flowscreen">
        <div className="signed-flowscreen-head" ref={helpRef}>
          <SignedPlanHowTo />
          <FlowWalletPill state={flow.pill.state} label={textOf(flow.pill)} />
        </div>
        <FlowStepNav current={reached.current} shown={shown} done={reached.done} locked={Boolean(lockedHash)} onGo={go} />

        <div className="signed-flowscreen-layout">
          <div className="signed-flowscreen-main">
            {!escrow && <p className="wallet-alert" role="alert">{t('signed.flowscreen.noEscrow')}</p>}
            {started && !sameContract && <p className="story-note" role="status">{t('plan.sign.otherContract')}</p>}

            {shown === 1 && (
              <>
                <FlowPlanStep plan={draft} onChange={setDraft} decimals={decimals} symbol={symbol} onHelp={openHelp} />
                {errors.some((e) => e.code === 'OVER_CAP') && (
                  <p className="signed-flowscreen-error" role="alert">{t('signed.form.error.OVER_CAP')}</p>
                )}
              </>
            )}
            {shown === 2 && report && (
              <FlowWalletsStep plan={draft} onChange={setDraft} report={report} account={account} symbol={symbol} onRefresh={refresh} />
            )}
            {shown === 3 && (
              <SignStep
                plan={settled}
                status={status}
                outdated={started && !inSync}
                link={link}
                copied={copied}
                showLink={copyFailed && !complete}
              />
            )}
            {shown === 4 && (
              <LockStep
                total={formatBaseUnits(total, decimals)}
                symbol={symbol}
                count={escrows.length}
                complete={complete}
                locked={Boolean(lockedHash)}
              />
            )}

            {showChooser && (
              <WalletChooser wallets={wallets} chosenId={chosen?.id ?? null} disabled={Boolean(connecting)} onPick={(w) => conn.connect(w)} />
            )}
            {shown === 4 && complete && blocked && role === 'homeowner' && <p className="story-note" role="status">{t(blocked)}</p>}
            {refusal && <p className="wallet-alert" role="alert">{t(refusal)}</p>}
            {progress && busy && <p className="story-note" role="status">{t('plan.sign.locking', { sent: progress.sent, total: progress.total })}</p>}
            {state.error && <p className="wallet-alert" role="alert">{state.error}</p>}
            {connError && <p className="wallet-alert" role="alert">{t('wallet.error', { message: connError })}</p>}
            {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}
            {partialHash && !lockedHash && (
              <button type="button" className="ghost signed-flowscreen-partial" onClick={onFollow}>
                {t('plan.sign.partial', { n: planFromHash(partialHash)?.steps.length ?? 0 })}
              </button>
            )}

            <div className="signed-flowscreen-links" role="group" aria-label={t('signed.flowscreen.links.aria')}>
              {flow.secondary.map((b) => (
                <button key={b.id} type="button" className="signed-flowscreen-link" onClick={SECONDARY[b.id]}>{textOf(b)}</button>
              ))}
            </div>
            <FlowActionBar id={flow.primary.id} label={textOf(flow.primary)} disabled={flow.primary.disabled} onClick={PRIMARY[flow.primary.id]} />
          </div>

          <aside className="signed-flowscreen-side">
            <FlowGlance plan={glancePlan} decimals={decimals} symbol={symbol} report={report} next={next} />
          </aside>
        </div>
      </main>
    </div>
  );
}

/** Step 3: the three signatures (a mark, the word and the address), and the link to send to the others. */
function SignStep({ plan, status, outdated, link, copied, showLink }) {
  return (
    <section className="signed-flowsign" aria-labelledby="signed-flowsign-title">
      <h2 id="signed-flowsign-title" className="signed-flowsign-title">{t('signed.flowscreen.sign.title')}</h2>
      <p className="signed-flowsign-intro">{t('signed.flowscreen.sign.intro')}</p>
      {!status && <p className="story-note" role="status">{t(outdated ? 'signed.flowscreen.sign.outdated' : 'signed.flowscreen.sign.none')}</p>}
      <ul className="signed-flowsign-list">
        {ROLES.map((r, i) => {
          const s = status?.[r] ?? 'missing';
          return (
            <li key={r} className={`signed-flowsign-row is-${s}`}>
              <span className="signed-flowsign-who">
                <Icon name={SIGNATURE_ICON[s] ?? 'pending'} size={16} />
                <strong>{t('signed.flowwallets.card', { n: i + 1 })}</strong>
                <span>{t(`signed.actions.role.${r}`)}</span>
              </span>
              <span className="signed-flowsign-state">{t(`signed.flowscreen.sign.state.${s}`)}</span>
              <code className="signed-flowsign-address">{plan?.[r] || ''}</code>
            </li>
          );
        })}
      </ul>
      {copied && <p className="story-note" role="status">{t('signed.flowscreen.sign.copied')}</p>}
      {showLink && (
        <label className="signed-flowsign-linkbox">
          <span>{t('signed.flowscreen.sign.link')}</span>
          <input type="text" readOnly value={link} onFocus={(e) => e.target.select()} />
        </label>
      )}
    </section>
  );
}

/** Step 4: what the lock does, or why it is not possible yet. */
function LockStep({ total, symbol, count, complete, locked }) {
  let body = t('signed.flowscreen.lock.waiting');
  if (locked) body = t('signed.flowscreen.lock.done');
  else if (complete) body = t('signed.flowscreen.lock.text', { total, symbol, count });
  return (
    <section className="signed-flowlock" aria-labelledby="signed-flowlock-title">
      <h2 id="signed-flowlock-title" className="signed-flowlock-title">{t('signed.flowscreen.lock.title')}</h2>
      <p className="signed-flowlock-text">{body}</p>
    </section>
  );
}

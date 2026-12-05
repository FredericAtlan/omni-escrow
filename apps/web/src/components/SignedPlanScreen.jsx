import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TopBar from './TopBar.jsx';
import SignedPlanForm from './SignedPlanForm.jsx';
import SignedPlanHowTo from './SignedPlanHowTo.jsx';
import SignedPlanReview from './SignedPlanReview.jsx';
import SignedPlanStepBar from './SignedPlanStepBar.jsx';
import SignedPlanBlock from './SignedPlanBlock.jsx';
import SignedPlanFunds from './SignedPlanFunds.jsx';
import SignedPlanTimeline from './SignedPlanTimeline.jsx';
import SignedPlanActions from './SignedPlanActions.jsx';
import WalletChooser from './WalletChooser.jsx';
import { t } from '../copy/en.js';
import { useWalletConnection } from '../hooks/wallet-connection.jsx';
import { useSignedPlan } from '../hooks/useSignedPlan.js';
import { useWalletBalances } from '../hooks/useWalletBalances.js';
import { usePlanWallet } from '../hooks/usePlanWallet.js';
import { contractsFor } from '../hooks/stack-contracts.js';
import { emptySignedPlan, normalizeSignedPlan, planHash, reviseSignedPlan, validateSignedPlan } from '../logic/signed-plan.js';
import { signatureStatus } from '../logic/signed-plan-sign.js';
import { actionsModel } from '../logic/signed-plan-actions.js';
import { fundsNeeds, fundsReport } from '../logic/signed-plan-funds.js';
import { ladderToBuilderPlan } from '../logic/signed-plan-ladder.js';
import { signHash, withAgreement } from '../logic/signed-plan-link.js';
import { PLAN_CAP_BASE_UNITS, planFromHash } from '../logic/plan-builder.js';
import { SEPOLIA_CHAIN_ID } from '../logic/wallet.js';
import { PLAN_SCENARIO_ID, runRecord, walletHistory } from '../logic/wallet-history.js';
import { indexedEscrowId } from '../logic/stacks.js';
import { PLAN_NEW, routeHash, trackingBase } from '../logic/routes.js';
import { readToken } from '../logic/token-amount.js';
import '../plan.css';

const nowSeconds = () => Math.floor(Date.now() / 1000);
const PARTIES = Object.freeze(['homeowner', 'trade', 'approver']);
// Callback fee of one lock on the deployed contract (0.0005 ETH, read on-chain once a wallet is connected): the funds
// block uses it as long as no wallet could read it, so the ETH needed is never understated.
const FALLBACK_CALLBACK_FEE_WEI = 500_000_000_000_000n;

/** Why 'Lock the plan' is refused (a copy key), or null when the connected wallet may lock this agreement. */
function lockRefusal({ valid, complete, role, sameContract }) {
  if (!valid) return 'plan.sign.lock.invalid';
  if (!complete) return 'plan.sign.lock.incomplete';
  if (role !== 'homeowner') return 'plan.sign.lock.notHomeowner';
  if (!sameContract) return 'plan.sign.otherContract';
  return null;
}

/**
 * Signed plan screen (#/plan/sign): without an agreement, the homeowner drafts the plan (the connected wallet fills
 * the Homeowner field, locked; escrow and network are those of the deployment). With one (#/plan/sign?d=…), the
 * page: a step bar and four blocks (plan, wallets and funds, timeline, what to do now), the plan, the three signatures, 'Propose a change' (a new version, every signature dropped) and,
 * once the three parties signed, 'Lock the plan' for the homeowner: one lock per escrow of the penalty ladder, then
 * the tracking page carrying the agreement. After each signature or proposal the address becomes the share link
 * (history.replaceState), so a reload loses nothing.
 */
export default function SignedPlanScreen({ agreement = null, onBack, onLocked }) {
  const { account } = useWalletConnection();
  const { escrow } = useMemo(() => contractsFor(null), []);
  const token = useMemo(() => readToken(), []);
  const decimals = token?.decimals ?? 0;
  const symbol = token?.symbol ?? '';
  const [current, setCurrent] = useState(agreement);
  // A new draft starts with empty free fields, so the grey typical values (placeholders) of the form show for a quick test.
  const [draft, setDraft] = useState(() => ({
    ...emptySignedPlan({ escrow: String(escrow ?? ''), chainId: SEPOLIA_CHAIN_ID, homeowner: account ?? '' }),
    steps: [{ label: '', amount: '', plannedMinutes: '', finalMinutes: '' }],
    penalty: { tranches: 2, percent: '', everyMinutes: '' },
  }));
  // The homeowner of a draft is the connected wallet, whatever the visitor typed.
  useEffect(() => {
    if (current) return;
    const me = String(account ?? '').toLowerCase();
    setDraft((p) => (p.homeowner === me ? p : { ...p, homeowner: me }));
  }, [account, current]);

  const submitDraft = () => {
    const plan = normalizeSignedPlan(draft);
    if (!plan) return;
    const next = Object.freeze({ plan, signatures: Object.freeze({}) });
    try {
      window.history.replaceState(null, '', signHash(next));
    } catch { /* the address stays: the screen still holds the agreement */ }
    setCurrent(next);
  };

  const crumbs = [
    { label: t('app.back'), onClick: onBack },
    { label: t('crumbs.projects'), onClick: () => { window.location.hash = routeHash(PLAN_NEW); } },
    { label: t('plan.sign.title') },
  ];

  return (
    <div className="plan-page">
      <TopBar title={t('plan.sign.title')} onBack={onBack} crumbs={crumbs} />
      <main className="plan-screen builder signed-screen">
        <p className="plan-lead">{t('plan.sign.lead')}</p>
        <SignedPlanHowTo />
        {current ? (
          <AgreementView initial={current} escrow={escrow} decimals={decimals} symbol={symbol} onLocked={onLocked} />
        ) : (
          <>
            <SignedPlanStepBar current={1} done={[]} />
            {!account && <p className="story-note" role="status">{t('plan.sign.connect')}</p>}
            <p className="plan-lead">{t('signed.explain.block.1.intro')}</p>
            <SignedPlanForm
              plan={draft}
              onChange={setDraft}
              decimals={decimals}
              symbol={symbol}
              capBaseUnits={PLAN_CAP_BASE_UNITS}
              mode="draft"
              lockedFields={['homeowner']}
              onSubmit={submitDraft}
              onCancel={onBack}
            />
            <DraftFlow draft={draft} decimals={decimals} symbol={symbol} />
          </>
        )}
      </main>
    </div>
  );
}

/**
 * Blocks 2 to 4 of a draft, live from the plan being written: what each wallet needs, the timeline, and what to do
 * now (connect, switch to Sepolia). Signing and locking come after 'Review and sign'.
 */
function DraftFlow({ draft, decimals, symbol }) {
  const conn = useWalletConnection();
  const { account, chainOk, wallets, chosen, busy: connecting } = conn;
  const { lockFee } = usePlanWallet();
  const plan = useMemo(() => normalizeSignedPlan(draft), [draft]);
  const valid = useMemo(() => Boolean(plan && validateSignedPlan(plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }).ok), [plan, decimals]);
  const { balances } = useWalletBalances(plan ?? draft);
  const report = useMemo(() => (valid ? fundsReport(fundsNeeds(plan, { decimals, callbackFeeWei: lockFee ?? FALLBACK_CALLBACK_FEE_WEI }), balances, plan) : null), [valid, plan, decimals, lockFee, balances]);
  const model = useMemo(() => {
    if (!valid) return null;
    const m = actionsModel({ plan, status: signatureStatus(plan, planHash(plan), {}), account, chainOk, locked: false, busy: Boolean(connecting), connected: Boolean(account) });
    return { ...m, buttons: m.buttons.filter((b) => b.id === 'connect' || b.id === 'switchChain') };
  }, [valid, plan, account, chainOk, connecting]);
  const onConnect = () => conn.connect();
  return (
    <>
      <SignedPlanBlock n={2} title={t('signed.explain.bar.2')} summary={report?.allOk ? t('signed.funds.state.ok') : undefined} open done={Boolean(report?.allOk)}>
        <p className="plan-lead">{t('signed.explain.block.2.intro')}</p>
        {valid ? <SignedPlanFunds plan={plan} report={report} symbol={symbol} /> : <p className="story-note">{t('signed.explain.draft.fill')}</p>}
      </SignedPlanBlock>
      <SignedPlanBlock n={3} title={t('signed.explain.bar.3')} open done={false}>
        {valid ? <SignedPlanTimeline plan={plan} decimals={decimals} symbol={symbol} /> : <p className="story-note">{t('signed.explain.draft.fill')}</p>}
      </SignedPlanBlock>
      <SignedPlanBlock n={4} title={t('signed.explain.bar.4')} open done={false}>
        {model ? (
          <SignedPlanActions model={model} onConnect={onConnect} onSwitchChain={conn.switchChain} onSwitchAccount={() => conn.connect()} />
        ) : <p className="story-note">{t('signed.explain.draft.fill')}</p>}
        {!account && <WalletChooser wallets={wallets} chosenId={chosen?.id ?? null} disabled={connecting} onPick={(w) => conn.connect(w)} />}
        <p className="story-note">{t('signed.explain.draft.next')}</p>
      </SignedPlanBlock>
    </>
  );
}

/** Review of one agreement: signatures (useSignedPlan), proposals, and the lock (usePlanWallet). */
function AgreementView({ initial, escrow, decimals, symbol, onLocked }) {
  const state = useSignedPlan(initial);
  const { agreement, status, role, busy: signing, propose, shareHash } = state;
  const { plan } = agreement;
  const { account, busy, error, progress, partialHash, lockPlan, lockFee } = usePlanWallet();
  const conn = useWalletConnection();
  const { wallets, chosen, chainOk, busy: connecting, error: connError } = conn;
  const [open, setOpen] = useState({});
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  const [proposal, setProposal] = useState(null);
  const [refusal, setRefusal] = useState(null);

  // Every signature or proposal rewrites the address (no hashchange: the screen stays as it is).
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hash !== shareHash) window.history.replaceState(null, '', shareHash);
  }, [shareHash]);

  const check = useMemo(() => validateSignedPlan(plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }), [plan, decimals]);
  const sameContract = plan.chainId === SEPOLIA_CHAIN_ID && plan.escrow === String(escrow ?? '').toLowerCase();
  const { balances } = useWalletBalances(plan);
  const report = useMemo(() => (check.ok
    ? fundsReport(fundsNeeds(plan, { decimals, callbackFeeWei: lockFee ?? FALLBACK_CALLBACK_FEE_WEI }), balances, plan)
    : null), [check.ok, plan, decimals, lockFee, balances]);
  const model = actionsModel({ plan, status, account, chainOk, locked: false, busy: signing || Boolean(busy) || connecting, connected: Boolean(account) });
  // Blocks 1 to 3 are done in turn (the timeline is read-only: done with the funds); the active one is the first not done.
  const doneOf = { 1: true, 2: Boolean(report?.allOk), 3: Boolean(report?.allOk), 4: false };
  const active = [1, 2, 3, 4].find((n) => !doneOf[n]);
  const isOpen = (n) => open[n] ?? (n === active || n === 4);
  const toggle = (n) => setOpen((o) => ({ ...o, [n]: !isOpen(n) }));
  const link = `${window.location.origin}${window.location.pathname}${shareHash}`;
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  // Connect and 'Switch to wallet n of 3' both open the wallet's account picker (permissions request, then the account is read again).
  const onConnect = () => (wallets?.length === 1 ? conn.connect(wallets[0]) : conn.connect());
  const blocked = lockRefusal({ valid: check.ok, complete: status.complete, role, sameContract });

  // A locked plan is kept under 'Your projects' with its tracking address (no agreement in it: never a signature in
  // the history) and the fingerprint of the signed plan, a public fact.
  const remember = useCallback((hash) => {
    const { indexStack } = contractsFor(null);
    const ids = (planFromHash(hash)?.steps ?? []).map((s) => indexedEscrowId(s.escrowId, indexStack));
    walletHistory.save(runRecord({
      scenarioId: PLAN_SCENARIO_ID, account, escrowIds: ids, track: trackingBase(hash), now: nowSeconds(), extra: { planHash: state.hash },
    }));
  }, [account, state.hash]);
  useEffect(() => {
    if (partialHash) remember(partialHash);
  }, [partialHash, remember]);

  const onLock = async () => {
    setRefusal(null);
    if (blocked) { setRefusal(blocked); return; }
    const hash = await lockPlan(ladderToBuilderPlan(plan, decimals));
    if (!hash) return;
    remember(hash);
    onLocked?.(withAgreement(hash, agreement));
  };

  const startProposal = () => setProposal({ ...plan, steps: plan.steps.map((s) => ({ ...s })), penalty: { ...plan.penalty } });
  const submitProposal = () => {
    const changes = Object.fromEntries(['name', ...PARTIES, 'steps', 'penalty'].map((k) => [k, proposal[k]]));
    const next = reviseSignedPlan(plan, changes);
    if (!next) return;
    propose(next);
    setProposal(null);
  };

  if (proposal) {
    return (
      <SignedPlanForm
        plan={proposal}
        onChange={setProposal}
        decimals={decimals}
        symbol={symbol}
        capBaseUnits={PLAN_CAP_BASE_UNITS}
        mode="propose"
        lockedFields={['homeowner']}
        onSubmit={submitProposal}
        onCancel={() => setProposal(null)}
      />
    );
  }

  const signError = state.error;
  return (
    <>
      <SignedPlanStepBar current={active} done={[1, 2, 3].filter((n) => doneOf[n])} />
      {!sameContract && <p className="story-note" role="status">{t('plan.sign.otherContract')}</p>}
      <SignedPlanBlock n={1} title={t('signed.explain.bar.1')} summary={plan.name} open={isOpen(1)} done onToggle={() => toggle(1)}>
        <p className="plan-lead">{t('signed.explain.block.1.intro')}</p>
        <SignedPlanReview state={state} symbol={symbol} onPropose={startProposal} />
      </SignedPlanBlock>
      <SignedPlanBlock
        n={2}
        title={t('signed.explain.bar.2')}
        summary={doneOf[2] ? t('signed.funds.state.ok') : undefined}
        open={isOpen(2)}
        done={doneOf[2]}
        onToggle={() => toggle(2)}
      >
        <p className="plan-lead">{t('signed.explain.block.2.intro')}</p>
        <SignedPlanFunds plan={plan} report={report} symbol={symbol} />
      </SignedPlanBlock>
      <SignedPlanBlock n={3} title={t('signed.explain.bar.3')} open={isOpen(3)} done={doneOf[3]} onToggle={() => toggle(3)}>
        <SignedPlanTimeline plan={plan} decimals={decimals} symbol={symbol} />
      </SignedPlanBlock>
      <SignedPlanBlock n={4} title={t('signed.explain.bar.4')} open={isOpen(4)}>
        <SignedPlanActions
          model={model}
          onConnect={onConnect}
          onSwitchChain={conn.switchChain}
          onSwitchAccount={() => conn.connect()}
          onSign={state.sign}
          onLock={onLock}
          onCopy={copyLink}
        />
        {!account && <WalletChooser wallets={wallets} chosenId={chosen?.id ?? null} disabled={connecting} onPick={(w) => conn.connect(w)} />}
        {copied && <p className="story-note" role="status">{t('signed.review.action.copied')}</p>}
        {!status.complete && (
          <label className="signed-review-link">
            <span>{t('signed.review.link.label')}</span>
            <input type="text" readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
        )}
        {signError && <p className="wallet-alert" role="alert">{signError}</p>}
        {connError && <p className="wallet-alert" role="alert">{t('wallet.error', { message: connError })}</p>}
      </SignedPlanBlock>
      {status.complete && blocked && role === 'homeowner' && <p className="story-note" role="status">{t(blocked)}</p>}
      {refusal && <p className="wallet-alert" role="alert">{t(refusal)}</p>}
      {progress && busy && <p className="story-note" role="status">{t('plan.sign.locking', { sent: progress.sent, total: progress.total })}</p>}
      {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}
      {partialHash && (
        <button type="button" className="ghost builder-partial" onClick={() => onLocked?.(withAgreement(partialHash, agreement))}>
          {t('plan.sign.partial', { n: planFromHash(partialHash)?.steps.length ?? 0 })}
        </button>
      )}
    </>
  );
}

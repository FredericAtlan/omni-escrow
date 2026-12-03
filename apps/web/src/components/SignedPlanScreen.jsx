import { useCallback, useEffect, useMemo, useState } from 'react';
import TopBar from './TopBar.jsx';
import SignedPlanForm from './SignedPlanForm.jsx';
import SignedPlanReview from './SignedPlanReview.jsx';
import { t } from '../copy/en.js';
import { useWalletConnection } from '../hooks/wallet-connection.jsx';
import { useSignedPlan } from '../hooks/useSignedPlan.js';
import { usePlanWallet } from '../hooks/usePlanWallet.js';
import { contractsFor } from '../hooks/stack-contracts.js';
import { emptySignedPlan, normalizeSignedPlan, reviseSignedPlan, validateSignedPlan } from '../logic/signed-plan.js';
import { agreementGuide } from '../logic/signed-plan-guide.js';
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
 * review: the guide, the plan, the three signatures, 'Propose a change' (a new version, every signature dropped) and,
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
  const [draft, setDraft] = useState(() => emptySignedPlan({
    escrow: String(escrow ?? ''), chainId: SEPOLIA_CHAIN_ID, homeowner: account ?? '',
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
        {current ? (
          <AgreementView initial={current} escrow={escrow} decimals={decimals} symbol={symbol} onLocked={onLocked} />
        ) : (
          <>
            {!account && <p className="story-note" role="status">{t('plan.sign.connect')}</p>}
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
          </>
        )}
      </main>
    </div>
  );
}

/** Review of one agreement: signatures (useSignedPlan), proposals, and the lock (usePlanWallet). */
function AgreementView({ initial, escrow, decimals, symbol, onLocked }) {
  const state = useSignedPlan(initial);
  const { agreement, status, role, busy: signing, propose, shareHash } = state;
  const { plan } = agreement;
  const { account, busy, error, progress, partialHash, lockPlan } = usePlanWallet();
  const [proposal, setProposal] = useState(null);
  const [refusal, setRefusal] = useState(null);

  // Every signature or proposal rewrites the address (no hashchange: the screen stays as it is).
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hash !== shareHash) window.history.replaceState(null, '', shareHash);
  }, [shareHash]);

  const check = useMemo(() => validateSignedPlan(plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }), [plan, decimals]);
  const sameContract = plan.chainId === SEPOLIA_CHAIN_ID && plan.escrow === String(escrow ?? '').toLowerCase();
  const guide = agreementGuide({ plan, status, account, valid: check.ok, locked: false, busy: signing });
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

  return (
    <>
      {!sameContract && <p className="story-note" role="status">{t('plan.sign.otherContract')}</p>}
      <SignedPlanReview
        state={state}
        guide={guide}
        decimals={decimals}
        symbol={symbol}
        canLock={status.complete && role === 'homeowner' && !busy}
        onLock={onLock}
        onPropose={startProposal}
      />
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

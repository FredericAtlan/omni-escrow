import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import TopBar from './TopBar.jsx';
import WalletHistory from './WalletHistory.jsx';
import ProjectsTable from './ProjectsTable.jsx';
import { PLAN_SCENARIO_ID, projectsOf, runRecord, runsOf, walletHistory } from '../logic/wallet-history.js';
import { walletRunAudit } from '../logic/wallet-run-audit.js';
import { WALLET_DEPLOYMENTS } from '../hooks/stack-contracts.js';
import { contractsFor } from '../hooks/stack-contracts.js';
import { indexedEscrowId } from '../logic/stacks.js';
import { t } from '../copy/en.js';
import { usePlanWallet } from '../hooks/usePlanWallet.js';
import { useRefreshOpenRuns } from '../hooks/useRefreshOpenRuns.js';
import {
  addStep, APPROVAL_SELF, APPROVAL_THIRD, approverTyped, emptyPlan, MAX_STEPS, PLAN_CAP_BASE_UNITS, planFromHash, removeStep, setApproval, setSelfTest,
  updateStep, validateField, validatePlan,
} from '../logic/plan-builder.js';
import { presetById, presetToForm } from '../logic/plan-preset.js';
import { formatTokenAmount } from '../logic/token-amount.js';
import { txUrl } from '../logic/explorers.js';
import { formatEth, lockFeeNote } from '../logic/lock-fee.js';
import { PLAN_QUICK, PLAN_SIGN, routeHash } from '../logic/routes.js';
import '../plan.css';

const nowSeconds = () => Math.floor(Date.now() / 1000);
// Below this, a step leaves little time to approve before its deadline: a note, not an error (02/12, owner request).
const MIN_COMFORT_DEADLINE_MINUTES = 30;
// Past runs: each one audited on its own deployment (v2 before phase 2, v3 after).
const STACKS = WALLET_DEPLOYMENTS;
const auditOf = (r) => walletRunAudit(r, STACKS);

/** Initial form: the preset of a catalog scenario (P1, the visitor's own address in every role) or an empty plan. */
function initialPlan(preset, account) {
  const p = presetById(preset);
  return p ? presetToForm(p, { visitorAddress: account ?? null, now: nowSeconds() }) : emptyPlan();
}

/**
 * 'Plan your own' (mode 'Your wallet'): project name, steps (label, amount, deadline in minutes after the lock,
 * address of the trade; add, remove), Who approves (another wallet than the one that locks), the total capped at 1 test USDC and the
 * validation errors. preset 'P1' pre-fills the pool plan (logic/plan-preset.js). Each field is checked when it is
 * left (validateField, with or without a wallet); 'Lock the plan' still shows every error. Typing sends nothing to
 * the wallet: only a click on 'Lock the plan' does (one signature when the wallet can batch, otherwise one
 * confirmation per call). Once locked, the page of the plan opens (onLocked).
 */
export default function PlanBuilder({ preset = null, initial = null, runScenario = null, liveUrl = null, trail = null, quick = false, onBack, onLocked }) {
  const { account, chainOk, switchToSepolia, token, busy, error, progress, partialHash, pendingBatch, lockPlan, resumeLock, lockFee } = usePlanWallet();
  // Runs of this preset already played in this browser (logic/wallet-history.js): listed instead of the form, so coming
  // back to P1 in 'Your wallet' locks nothing again by itself; 'Play again' opens the form.
  const scenarioId = runScenario ?? preset ?? 'PLAN';
  const history = useSyncExternalStore(walletHistory.subscribe, walletHistory.getSnapshot, walletHistory.getSnapshot);
  // The empty form lists every project ('Your projects', a catalog plan played with the wallet included); a preset, its own runs.
  const isProjects = scenarioId === PLAN_SCENARIO_ID;
  const myRuns = useMemo(() => (isProjects ? projectsOf(history) : runsOf(history, scenarioId)), [history, scenarioId, isProjects]);
  // A project refunded or paid while its page was closed shows its outcome, not a stopwatch.
  useRefreshOpenRuns(myRuns, liveUrl);
  // 'Quick test (one wallet)' (#/plan/quick) opens on the form even when projects are listed.
  const [again, setAgain] = useState(Boolean(quick));
  // A locked plan is kept with its tracking address, where its proofs are read (the page adds its events).
  const remember = (hash) => {
    // Kept under the subgraph ids (the v3 main stack carries its offset), as the wallet scenarios are: plain contract
    // ids would read the v2 escrows of the same numbers and audit the run on the v2 contracts.
    const { indexStack } = contractsFor(null);
    const ids = (planFromHash(hash)?.steps ?? []).map((s) => indexedEscrowId(s.escrowId, indexStack));
    walletHistory.save(runRecord({ scenarioId, account, escrowIds: ids, track: hash, now: nowSeconds() }));
  };
  const locked = (hash) => {
    remember(hash);
    onLocked?.(hash);
  };
  // Audit 20/11 M18: a lock interrupted midway keeps the steps already locked in the history at once, without waiting
  // for a click on the partial link (the tab may be closed before). Saving the same run again changes nothing.
  useEffect(() => {
    if (partialHash) remember(partialHash);
  }, [partialHash]);
  // initial: a plan prepared by the tracking page ('Re-lock for another trade'), shown as is, sent only on click.
  const [plan, setPlan] = useState(() => initial ?? initialPlan(preset, account));
  const [touched, setTouched] = useState(false);
  // Messages of the fields already left (key 'name', 'approver', 'steps.<i>.<field>', 'total').
  const [blurred, setBlurred] = useState({});
  // The visitor connects after opening the form: in a preset they become every trade, unless another address was
  // typed. Never Who approves: the deployed contract refuses the wallet that locks (SignerIsPayer).
  useEffect(() => {
    if (!account) return;
    setPlan((p) => {
      const steps = p.selfTest ? p.steps.map((s) => (s.trade ? s : { ...s, trade: account })) : p.steps;
      return { ...p, steps };
    });
  }, [account]);
  const decimals = token?.decimals ?? 0;
  const check = useMemo(
    () => validatePlan(plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS, nowSec: nowSeconds(), payer: account ?? null }),
    [plan, decimals, account],
  );
  const context = { decimals: token?.decimals, capBaseUnits: PLAN_CAP_BASE_UNITS, approver: plan.approver, payer: account ?? null, selfTest: Boolean(plan.selfTest), plan };
  const leave = (key, name, value) => () => setBlurred((b) => ({ ...b, [key]: validateField(name, value, context) }));
  const fieldError = (key) => (blurred[key] ? <p className="builder-error" role="alert">{blurred[key]}</p> : null);
  const errorsOf = (field, index) => check.errors.filter((e) => e.field === field && (index === undefined ? e.index === undefined : e.index === index));
  const show = (list) => (touched ? list.map((e) => <p key={e.code} className="builder-error" role="alert">{t(`builder.error.${e.code}`)}</p>) : null);
  const set = (index, field) => (ev) => setPlan((p) => updateStep(p, index, field, field === 'deadlineMinutes' ? Number(ev.target.value) : ev.target.value));
  const thirdParty = approverTyped(plan);
  const isYou = thirdParty && account && plan.approver.toLowerCase() === account.toLowerCase();
  // What the homeowner wallet must hold: the plan total in test USDC, and Sepolia ETH for the gas and the callback fee.
  const fee = formatEth(lockFee);
  const homeNeeds = t(fee ? 'builder.wallet.home.needs' : 'builder.wallet.home.needsNoFee', {
    total: formatTokenAmount(check.totalBaseUnits, token), fee, n: plan.steps.length,
  });
  // 'Start from an empty plan': the form as on #/plan/new, messages cleared; nothing was sent, nothing is.
  const onReset = () => { setPlan(emptyPlan()); setBlurred({}); setTouched(false); };
  const capError = validateField('total', null, context);

  // Toggling 'Test alone' changes the trade rule: the messages already shown for the trade fields are recomputed.
  const onSelfTest = (ev) => {
    const next = setSelfTest(plan, ev.target.checked, account);
    setPlan(next);
    const ctx = { ...context, selfTest: Boolean(next.selfTest), plan: next };
    setBlurred((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => {
      const m = /^steps\.(\d+)\.trade$/.exec(k);
      return m ? [k, validateField('trade', next.steps[Number(m[1])]?.trade, ctx)] : [k, v];
    })));
  };

  const onLock = async () => {
    setTouched(true);
    if (!check.ok || !account) return;
    const hash = await lockPlan(plan);
    if (hash) locked(hash);
  };
  // M16: the batch timed out; it is polled again by its id (nothing sent again), then the plan page opens.
  const onResume = async () => {
    const hash = await resumeLock();
    if (hash) locked(hash);
  };

  // Breadcrumb of 'Plan your own': Home › Your projects › New project (the list is one click away from the form).
  const home = { label: t('app.back'), onClick: onBack };
  const listCrumbs = isProjects ? [home, { label: t('crumbs.projects') }] : null;
  const formCrumbs = trail ?? (isProjects && !initial
    ? (myRuns.length > 0 ? [home, { label: t('crumbs.projects'), onClick: () => setAgain(false) }, { label: t('crumbs.newProject') }] : [home, { label: t('builder.title') }])
    : null);

  if (!initial && !again && myRuns.length > 0) {
    return (
      <div className="plan-page">
        <TopBar title={t(plan.preset ? 'plan.wallet.title' : 'builder.title')} onBack={onBack} crumbs={listCrumbs} />
        <main className="plan-screen builder">
          {isProjects ? (
            <ProjectsTable
              runs={myRuns}
              auditOf={auditOf}
              onOpen={(r) => { if (r.track) window.location.hash = r.track; }}
              onNew={() => { window.location.hash = routeHash(PLAN_SIGN); }}
            />
          ) : (
            <WalletHistory
              scenario={{ id: scenarioId }}
              runs={myRuns}
              auditOf={auditOf}
              reviewing={null}
              onReview={(r) => { if (r.track) window.location.hash = r.track; }}
              onPlayAgain={() => setAgain(true)}
            />
          )}
          {/* 'New project' drafts a signed plan; the one-wallet form stays one link away. */}
          {isProjects && (
            <p className="story-note builder-quick">
              <a href={routeHash(PLAN_QUICK)}>{t('plan.sign.quick')}</a>{' '}{t('plan.sign.quick.note')}
            </p>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="plan-page">
      <TopBar title={t(plan.preset ? 'plan.wallet.title' : 'builder.title')} onBack={onBack} crumbs={formCrumbs} />
      <main className="plan-screen builder">
        <p className="plan-lead">{t(plan.preset ? 'plan.wallet.lead' : 'builder.lead')}</p>
        <div className="builder-head">
          <label className="builder-field">
            <span>{t('builder.name')}</span>
            <input type="text" value={plan.name} placeholder={t('builder.name.placeholder')} onChange={(ev) => setPlan((p) => ({ ...p, name: ev.target.value }))} onBlur={leave('name', 'name', plan.name)} />
            {fieldError('name')}
            {show(errorsOf('name'))}
          </label>
          <button type="button" className="ghost builder-reset" onClick={onReset}>{t('builder.reset')}</button>
        </div>
        {/* The three wallets of a plan, each with what it must hold (test USDC, Sepolia ETH), before the steps. */}
        <h2 className="builder-steps-title">{t('builder.wallets')}</h2>
        <div className="builder-wallets">
          <section className="builder-wallet" aria-labelledby="builder-wallet-home">
            <h3 id="builder-wallet-home">{t('builder.wallet.home')}</h3>
            {account ? <p className="builder-wallet-addr">{account}</p> : <p className="story-note">{t('builder.wallet.home.connect')}</p>}
            <p className="story-note">{homeNeeds}</p>
          </section>
          <section className="builder-wallet" aria-labelledby="builder-wallet-trade">
            <h3 id="builder-wallet-trade">{t('builder.wallet.trade')}</h3>
            <p className="story-note">{t('builder.wallet.trade.note')}</p>
            {!plan.preset && (
              // M15: a visitor with a single wallet can play every trade on purpose (the presets do the same); the guard
              // TRADE_IS_APPROVER stays on for a third party.
              <label className="builder-check">
                <input type="checkbox" checked={Boolean(plan.selfTest)} onChange={onSelfTest} />
                <span>{t('builder.selfTest')}</span>
              </label>
            )}
          </section>
          <section className="builder-wallet" aria-labelledby="builder-wallet-approve">
            <h3 id="builder-wallet-approve">{t('builder.approver')}</h3>
            <label className="builder-check">
              <input type="checkbox" checked={thirdParty} onChange={(ev) => setPlan((p) => setApproval(p, ev.target.checked ? APPROVAL_THIRD : APPROVAL_SELF))} />
              <span>{t('builder.approval.third')}</span>
            </label>
            {thirdParty ? (
              <label className="builder-field">
                <span>{t('builder.approver.field')}{isYou && <small> · {t('builder.approver.you')}</small>}</span>
                <input type="text" spellCheck="false" value={plan.approver} placeholder={t('builder.approver.placeholder')} onChange={(ev) => setPlan((p) => ({ ...p, approver: ev.target.value.trim() }))} onBlur={leave('approver', 'approver', plan.approver)} />
                <small className="story-note">{t('builder.approver.hint')}</small>
                {/* One message: the check of the whole plan once 'Lock the plan' was clicked, the field's own before. */}
                {touched && errorsOf('approver').length > 0 ? show(errorsOf('approver')) : fieldError('approver')}
              </label>
            ) : <p className="story-note">{t('builder.approval.self')}</p>}
          </section>
        </div>
        <h2 className="builder-steps-title">{t('builder.steps')}</h2>
        <ol className="builder-steps">
          {plan.steps.map((s, i) => (
            // Steps have no stable id of their own; the index is their identity in the form.
            // eslint-disable-next-line react/no-array-index-key
            <li key={i} className="builder-step">
              <p className="builder-step-n">{t('builder.step.n', { n: i + 1 })}</p>
              <label className="builder-field is-label"><span>{t('builder.step.label')}</span>
                <input type="text" value={s.label} placeholder={t('builder.step.label.placeholder')} onChange={set(i, 'label')} onBlur={leave(`steps.${i}.label`, 'label', s.label)} />
                {fieldError(`steps.${i}.label`)}
              </label>
              <label className="builder-field is-amount"><span>{t('builder.step.amount', { symbol: token?.symbol ?? '' })}</span>
                <input type="text" inputMode="decimal" value={s.amount} placeholder="0.25" onChange={set(i, 'amount')} onBlur={() => { leave(`steps.${i}.amount`, 'amount', s.amount)(); leave('total', 'total', null)(); }} />
                {fieldError(`steps.${i}.amount`)}
              </label>
              <label className="builder-field is-deadline"><span>{t('builder.step.deadline')}</span>
                <input type="number" min="1" step="1" placeholder="60" value={s.deadlineMinutes} onChange={set(i, 'deadlineMinutes')} onBlur={leave(`steps.${i}.deadlineMinutes`, 'deadlineMinutes', s.deadlineMinutes)} />
                {fieldError(`steps.${i}.deadlineMinutes`)}
                {Number(s.deadlineMinutes) > 0 && Number(s.deadlineMinutes) < MIN_COMFORT_DEADLINE_MINUTES && <small className="story-note">{t('builder.step.deadline.short')}</small>}
              </label>
              <label className="builder-field is-trade"><span>{t('builder.step.trade')}{s.artisan ? ` · ${s.artisan}` : ''}</span>
                <input type="text" spellCheck="false" value={s.trade} placeholder={t('builder.step.trade.placeholder')} onChange={set(i, 'trade')} onBlur={leave(`steps.${i}.trade`, 'trade', s.trade)} />
                {fieldError(`steps.${i}.trade`)}
              </label>
              {show(errorsOf('steps', i))}
              {plan.steps.length > 1 && (
                <button type="button" className="ghost builder-remove" onClick={() => setPlan((p) => removeStep(p, i))}>
                  {t('builder.remove', { n: i + 1 })}
                </button>
              )}
            </li>
          ))}
        </ol>
        <div className="builder-foot">
          {plan.steps.length < MAX_STEPS && (
            <button type="button" className="ghost builder-add" onClick={() => setPlan((p) => addStep(p))}>{t('builder.add')}</button>
          )}
          <p className="builder-total" role="status">
            {BigInt(check.totalBaseUnits ?? 0) > BigInt(PLAN_CAP_BASE_UNITS)
              ? t('builder.totalOverCap', { total: formatTokenAmount(check.totalBaseUnits, token), cap: formatTokenAmount(PLAN_CAP_BASE_UNITS, token) })
              : t('builder.total', { total: formatTokenAmount(check.totalBaseUnits, token) })}
          </p>
          {account && !chainOk && (
            <button type="button" className="ghost builder-switch" onClick={switchToSepolia}>{t('plan.yours.switch')}</button>
          )}
          <button type="button" className="primary builder-lock" disabled={Boolean(busy) || !account || !chainOk} onClick={onLock}>
            {busy ? t('builder.locking') : t('builder.lock')}
          </button>
        </div>
        {capError && blurred.total !== undefined && !touched && <p className="builder-error" role="alert">{capError}</p>}
        {show(errorsOf('steps'))}
        <p className="story-note">{t('builder.signHint', { n: plan.steps.length + 1 })}</p>
        {/* v3: each lock also sends the callback fee; said before the wallet asks for it (logic/lock-fee.js). */}
        {lockFeeNote(lockFee, { locks: plan.steps.length }) && (
          <p className="story-note builder-fee">{lockFeeNote(lockFee, { locks: plan.steps.length })}</p>
        )}
        {!account && <p className="story-note">{t('builder.error.connect')}</p>}
        {progress && busy && <p className="story-note">{t('builder.progress', { sent: progress.sent, total: progress.total })}</p>}
        {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}
        {pendingBatch && (
          <div className="builder-batch" role="status">
            <p className="story-note">{pendingBatch.batchId === null ? t('builder.sequence.note') : t('builder.batch.id', { id: String(pendingBatch.batchId) })}</p>
            {pendingBatch.txHashes.map((h, i) => (txUrl('sepolia', h)
              ? <p key={h} className="story-note"><a href={txUrl('sepolia', h)} target="_blank" rel="noreferrer">{t('builder.batch.tx', { n: i + 1 })}</a></p>
              : null))}
            <button type="button" className="ghost builder-resume" disabled={Boolean(busy)} onClick={onResume}>{t(pendingBatch.batchId === null ? 'builder.sequence.resume' : 'builder.batch.resume')}</button>
          </div>
        )}
        {partialHash && (
          <button type="button" className="ghost builder-partial" onClick={() => locked(partialHash)}>
            {t('builder.partial', { n: planFromHash(partialHash)?.steps.length ?? 0 })}
          </button>
        )}
      </main>
    </div>
  );
}

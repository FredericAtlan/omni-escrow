import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import TopBar from './TopBar.jsx';
import WalletHistory from './WalletHistory.jsx';
import { runRecord, runsOf, walletHistory } from '../logic/wallet-history.js';
import { walletRunAudit } from '../logic/wallet-run-audit.js';
import { WALLET_DEPLOYMENTS } from '../hooks/stack-contracts.js';
import { t } from '../copy/en.js';
import { usePlanWallet } from '../hooks/usePlanWallet.js';
import {
  addStep, emptyPlan, MAX_STEPS, PLAN_CAP_BASE_UNITS, planFromHash, removeStep, setSelfTest, updateStep, validateField, validatePlan,
} from '../logic/plan-builder.js';
import { presetById, presetToForm } from '../logic/plan-preset.js';
import { formatTokenAmount } from '../logic/token-amount.js';
import { txUrl } from '../logic/explorers.js';
import { lockFeeNote } from '../logic/lock-fee.js';
import '../plan.css';

const nowSeconds = () => Math.floor(Date.now() / 1000);
// Past runs: each one audited on its own deployment (v2 before phase 2, v3 after).
const STACKS = WALLET_DEPLOYMENTS;
const auditOf = (r) => walletRunAudit(r, STACKS);

/** Initial form: the preset of a catalog scenario (P1, the visitor's own address in every role) or an empty plan. */
function initialPlan(preset, account) {
  const p = presetById(preset);
  return p ? presetToForm(p, { visitorAddress: account ?? null, now: nowSeconds() }) : emptyPlan(account ?? '');
}

/**
 * 'Plan your own' (mode 'Your wallet'): project name, steps (label, amount, deadline in minutes after the lock,
 * address of the trade; add, remove), Who approves (You by default), the total capped at 1 test USDC and the
 * validation errors. preset 'P1' pre-fills the pool plan (logic/plan-preset.js). Each field is checked when it is
 * left (validateField, with or without a wallet); 'Lock the plan' still shows every error. Typing sends nothing to
 * the wallet: only a click on 'Lock the plan' does (one signature when the wallet can batch, otherwise one
 * confirmation per call). Once locked, the page of the plan opens (onLocked).
 */
export default function PlanBuilder({ preset = null, initial = null, runScenario = null, onBack, onLocked }) {
  const { account, chainOk, switchToSepolia, token, busy, error, progress, partialHash, pendingBatch, lockPlan, resumeLock, lockFee } = usePlanWallet();
  // Runs of this preset already played in this browser (logic/wallet-history.js): listed instead of the form, so coming
  // back to P1 in 'Your wallet' locks nothing again by itself; 'Play again' opens the form.
  const scenarioId = runScenario ?? preset ?? 'PLAN';
  const history = useSyncExternalStore(walletHistory.subscribe, walletHistory.getSnapshot, walletHistory.getSnapshot);
  const myRuns = useMemo(() => runsOf(history, scenarioId), [history, scenarioId]);
  const [again, setAgain] = useState(false);
  // A locked plan is kept with its tracking address, where its proofs are read (the page adds its events).
  const remember = (hash) => {
    const ids = (planFromHash(hash)?.steps ?? []).map((s) => String(s.escrowId));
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
  // The visitor connects after opening the form: they become the approver (and, in a preset, every trade) unless
  // another address was typed.
  useEffect(() => {
    if (!account) return;
    setPlan((p) => {
      const approver = p.approver ? p.approver : account;
      const steps = p.selfTest ? p.steps.map((s) => (s.trade ? s : { ...s, trade: account })) : p.steps;
      return { ...p, approver, steps };
    });
  }, [account]);
  const decimals = token?.decimals ?? 0;
  const check = useMemo(
    () => validatePlan(plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS, nowSec: nowSeconds() }),
    [plan, decimals],
  );
  const context = { decimals: token?.decimals, capBaseUnits: PLAN_CAP_BASE_UNITS, approver: plan.approver, selfTest: Boolean(plan.selfTest), plan };
  const leave = (key, name, value) => () => setBlurred((b) => ({ ...b, [key]: validateField(name, value, context) }));
  const fieldError = (key) => (blurred[key] ? <p className="builder-error" role="alert">{blurred[key]}</p> : null);
  const errorsOf = (field, index) => check.errors.filter((e) => e.field === field && (index === undefined ? e.index === undefined : e.index === index));
  const show = (list) => (touched ? list.map((e) => <p key={e.code} className="builder-error" role="alert">{t(`builder.error.${e.code}`)}</p>) : null);
  const set = (index, field) => (ev) => setPlan((p) => updateStep(p, index, field, field === 'deadlineMinutes' ? Number(ev.target.value) : ev.target.value));
  const isYou = account && plan.approver.toLowerCase() === account.toLowerCase();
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

  if (!initial && !again && myRuns.length > 0) {
    return (
      <div className="plan-page">
        <TopBar title={t(plan.preset ? 'plan.wallet.title' : 'builder.title')} onBack={onBack} />
        <main className="plan-screen builder">
          <WalletHistory
            scenario={{ id: scenarioId === 'PLAN' ? t('plan.yours.title') : scenarioId }}
            runs={myRuns}
            auditOf={auditOf}
            reviewing={null}
            onReview={(r) => { if (r.track) window.location.hash = r.track; }}
            onPlayAgain={() => setAgain(true)}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="plan-page">
      <TopBar title={t(plan.preset ? 'plan.wallet.title' : 'builder.title')} onBack={onBack} />
      <main className="plan-screen builder">
        <p className="plan-lead">{t(plan.preset ? 'plan.wallet.lead' : 'builder.lead')}</p>
        <div className="builder-head">
          <label className="builder-field">
            <span>{t('builder.name')}</span>
            <input type="text" value={plan.name} placeholder={t('builder.name.placeholder')} onChange={(ev) => setPlan((p) => ({ ...p, name: ev.target.value }))} onBlur={leave('name', 'name', plan.name)} />
            {fieldError('name')}
            {show(errorsOf('name'))}
          </label>
          <label className="builder-field">
            <span>{t('builder.approver')}{isYou && <small> · {t('builder.approver.you')}</small>}</span>
            <input type="text" spellCheck="false" value={plan.approver} placeholder={t('builder.approver.placeholder')} onChange={(ev) => setPlan((p) => ({ ...p, approver: ev.target.value.trim() }))} onBlur={leave('approver', 'approver', plan.approver)} />
            {fieldError('approver')}
            {show(errorsOf('approver'))}
          </label>
        </div>
        {!plan.preset && (
          // M15: a visitor with a single wallet can play every role on purpose (the presets do the same); the guard
          // TRADE_IS_APPROVER stays on for any other plan.
          <label className="builder-check">
            <input type="checkbox" checked={Boolean(plan.selfTest)} onChange={onSelfTest} />
            <span>{t('builder.selfTest')}</span>
          </label>
        )}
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
                <input type="number" min="1" step="1" value={s.deadlineMinutes} onChange={set(i, 'deadlineMinutes')} onBlur={leave(`steps.${i}.deadlineMinutes`, 'deadlineMinutes', s.deadlineMinutes)} />
                {fieldError(`steps.${i}.deadlineMinutes`)}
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

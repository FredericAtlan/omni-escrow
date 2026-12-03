import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { useWalletConnection } from '../hooks/wallet-connection.jsx';
import '../signed-plan-review.css';

const ROLES = ['homeowner', 'trade', 'approver'];
const SIGNATURE_ICON = { valid: 'check', missing: 'pending', invalid: 'cross' };

const middle = (text) => (typeof text === 'string' && text.length > 20 ? `${text.slice(0, 10)}…${text.slice(-8)}` : text);

/**
 * Read-only review of a signed plan: the guide, the plan, the signatures and the actions.
 * props: state (useSignedPlan), guide (agreementGuide), decimals, symbol, canLock, onLock, onPropose.
 */
export default function SignedPlanReview({ state, guide, symbol = '', canLock = false, onLock, onPropose }) {
  const { chainOk, account, switchChain } = useWalletConnection();
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!state) return null;
  const { agreement, hash, status, role, busy, error, sign, shareHash } = state;
  const { plan } = agreement;
  const link = `${window.location.origin}${window.location.pathname}${shareHash}`;
  const locked = guide?.phase === 'locked';
  const penalty = plan.penalty ?? { tranches: 0 };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="signed-review" aria-labelledby="signed-review-guide-title">
      {guide && (
        <div className="signed-review-guide" aria-live="polite">
          <h2 id="signed-review-guide-title" className="signed-review-guide-head">{t('signed.guide.heading')}</h2>
          <p className="signed-review-guide-now"><Icon name="bolt" size={16} /> {t(guide.title.key, guide.title.params)}</p>
          {guide.use && <p className="signed-review-guide-use">{t(guide.use.key, { address: guide.use.params.address })}</p>}
          <ol className="signed-review-guide-items">
            {guide.items.map((it) => (
              <li key={it.key} className={`signed-review-guide-item is-${it.state}`}>
                <span className="signed-review-guide-state">{t(`signed.guide.state.${it.state}`)}</span>
                <span>{t(it.key, it.params)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="signed-review-plan">
        <h3 className="signed-review-title">{plan.name}</h3>
        <p className="signed-review-meta">{t('signed.review.plan.version', { n: plan.revision })}</p>
        <p className="signed-review-meta">
          {t('signed.review.plan.fingerprint')}: <span className="signed-review-mono" title={hash}>{middle(hash)}</span>
        </p>
        <dl className="signed-review-parties">
          {ROLES.map((r) => (
            <div key={r} className="signed-review-party">
              <dt>{t(`signed.review.party.${r}`)}</dt>
              <dd className="signed-review-mono">{plan[r]}</dd>
            </div>
          ))}
        </dl>
        <h4 className="signed-review-sub">{t('signed.review.steps.heading')}</h4>
        <ol className="signed-review-steps">
          {plan.steps.map((s, i) => (
            <li key={`${s.label}-${i}`} className="signed-review-step">
              <strong>{t('signed.review.step.line', { label: s.label, amount: s.amount, symbol })}</strong>
              <span>{t('signed.review.step.planned', { n: s.plannedMinutes })}</span>
              <span>{t('signed.review.step.final', { n: s.finalMinutes })}</span>
            </li>
          ))}
        </ol>
        <p className="signed-review-penalty">
          {penalty.tranches > 0 ? t('signed.review.penalty.rule', penalty) : t('signed.review.penalty.none')}
        </p>
      </div>

      <div className="signed-review-signatures">
        <h4 className="signed-review-sub">{t('signed.review.signatures.heading')}</h4>
        <ul className="signed-review-sigs">
          {ROLES.map((r) => {
            const s = status[r];
            return (
              <li key={r} className={`signed-review-sig is-${s}`}>
                <span>{t(`signed.review.party.${r}`)}</span>
                <span className="signed-review-sig-state">
                  <Icon name={SIGNATURE_ICON[s] ?? 'pending'} size={14} /> {t(`signed.review.signature.${s}`)}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="signed-review-actions">
        {role && status[role] !== 'valid' && !locked && (
          chainOk || !account ? (
            <button type="button" className="signed-review-btn is-primary" onClick={sign} disabled={busy}>
              {busy ? t('signed.review.action.signing') : t('signed.review.action.sign')}
            </button>
          ) : (
            <button type="button" className="signed-review-btn is-primary" onClick={switchChain}>
              {t('signed.review.action.switchChain')}
            </button>
          )
        )}
        {role && !locked && (
          <button type="button" className="signed-review-btn" onClick={onPropose}>{t('signed.review.action.propose')}</button>
        )}
        <button type="button" className="signed-review-btn" onClick={copy}>
          <Icon name="external" size={14} /> {copied ? t('signed.review.action.copied') : t('signed.review.action.copy')}
        </button>
        {canLock && (
          <button type="button" className="signed-review-btn is-primary" onClick={onLock}>
            <Icon name="lock" size={14} /> {t('signed.review.action.lock')}
          </button>
        )}
      </div>
      <label className="signed-review-link">
        <span>{t('signed.review.link.label')}</span>
        <input type="text" readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>

      {error && <p className="signed-review-error" role="alert"><Icon name="cross" size={14} /> {error}</p>}
    </section>
  );
}

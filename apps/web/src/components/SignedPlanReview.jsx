import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import '../signed-plan-review.css';

const ROLES = ['homeowner', 'trade', 'approver'];
const SIGNATURE_ICON = { valid: 'check', missing: 'pending', invalid: 'cross' };

const middle = (text) => (typeof text === 'string' && text.length > 20 ? `${text.slice(0, 10)}…${text.slice(-8)}` : text);

/**
 * Read-only review of a signed plan: the plan and the table of signatures, with 'Propose a change'. The buttons that
 * move the plan forward (connect, sign, lock, copy the link) are in 'What to do now' on the page.
 * props: state (useSignedPlan), symbol, onPropose.
 */
export default function SignedPlanReview({ state, symbol = '', onPropose }) {
  if (!state) return null;
  const { agreement, hash, status, role } = state;
  // Once the three signatures are there, any change erases them all (the fingerprint changes): ask first.
  const askPropose = () => {
    if (!status.complete || window.confirm(t('signed.review.confirm.propose'))) onPropose();
  };
  const { plan } = agreement;
  const penalty = plan.penalty ?? { tranches: 0 };

  return (
    <section className="signed-review">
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

      {role && (
        <div className="signed-review-actions">
          <button type="button" className="signed-review-btn" onClick={askPropose}>
            {status.complete ? t('signed.review.action.proposeComplete') : t('signed.review.action.propose')}
          </button>
        </div>
      )}
    </section>
  );
}

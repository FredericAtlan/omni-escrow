import { memo } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';

/**
 * Explicit result of a scenario once it is over (logic/verdict.js), over the graph in every mode: the expected outcome
 * in its tone (paid green, refunded orange, funds kept safe amber, fallback pink), or a red 'differs from the expected
 * result'. Colour on the border, the icon and the tint only (design rule: never text on the alert colour). next = { id, name }
 * of the following scenario (home order): a 'Next' button chains the recording without going back to the home page.
 */
function ResultBanner({ verdict, scenarioId, mode, next = null, onNext = null }) {
  if (!verdict) return null;
  const expected = verdict.kind === 'expected';
  return (
    <section className={`result-banner tone-${verdict.tone}`} role="status" aria-live="polite">
      <span className="result-icon" aria-hidden="true"><Icon name={verdict.icon} size={22} /></span>
      <div className="result-text">
        <p className="result-kicker">{t(expected ? 'result.kicker.expected' : 'result.kicker.diverged', { id: scenarioId })}</p>
        <p className="result-title">{expected ? t(`picker.outcome.${scenarioId}`) : t('result.diverged.title')}</p>
        <p className="result-detail">{t(expected ? `result.detail.${mode}` : 'result.diverged.detail')}</p>
      </div>
      {next && onNext && (
        <button type="button" className="ghost result-next" onClick={() => onNext(next.id)}>
          {t('result.next', { id: next.id, name: next.name })} <Icon name="next" size={14} />
        </button>
      )}
    </section>
  );
}

export default memo(ResultBanner);

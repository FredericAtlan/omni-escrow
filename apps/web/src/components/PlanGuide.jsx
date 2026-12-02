import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import PlanGuideReads from './PlanGuideReads.jsx';

/**
 * 'What to do now' (logic/plan-guide.js): the one action expected, the checklist of the step in play, the wallet
 * connected and what runs by itself meanwhile. Shown at the top of the tracking page of a visitor plan.
 */
export default function PlanGuide({ guide, reads = null }) {
  if (!guide) return null;
  return (
    <section className="plan-guide" aria-labelledby="plan-guide-title" aria-live="polite">
      <h2 id="plan-guide-title" className="plan-guide-head">{t('plan.guide.heading')}</h2>
      <p className="plan-guide-now"><Icon name="bolt" size={16} /> {t(guide.title.key, guide.title.params)}</p>
      {guide.use && <p className={`plan-guide-use is-${guide.use.key === 'plan.guide.use.ok' ? 'ok' : 'switch'}`}>{t(guide.use.key, guide.use.params)}</p>}
      {guide.wallet && <p className="plan-guide-wallet"><Icon name="wallet" size={14} /> {t(guide.wallet.key, guide.wallet.params)}</p>}
      {guide.items.length > 0 && (
        <ol className="plan-guide-items">
          {guide.items.map((it) => (
            <li key={it.key} className={`plan-guide-item is-${it.state}`}>
              <span className="plan-guide-state">{t(`plan.guide.state.${it.state}`)}</span>
              <span>{t(it.key, it.params)}</span>
            </li>
          ))}
        </ol>
      )}
      <PlanGuideReads reads={reads} />
      {guide.running.length > 0 && (
        <ul className="plan-guide-running">
          {guide.running.map((r) => (
            <li key={r.key}><Icon name="clock" size={14} /> {t(r.key, r.params)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

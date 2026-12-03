import { hasCopy, t } from '../copy/en.js';
import '../signed-plan-home.css';

/**
 * Home card of the signed plan. Same markup as the cards of HomeHero (home-hero-card), plus is-signed for the accent.
 * 'Real run' lists one entry per recorded run (realRuns: [{ key, name, href }]; no run, no button; one run, a plain
 * link) and 'Plan your own' is the primary button.
 * No link to the 3D pool. Copy: copy/signed/home.js.
 */
const runLabel = (run) => (hasCopy(`signed.home.run.${run.key}`) ? t(`signed.home.run.${run.key}`) : t('signed.home.run.other', { name: run.name }));

export default function SignedPlanCard({ realRuns = [], ownHref }) {
  return (
    <article className="home-hero-card is-signed" data-scenario="SP">
      <p className="home-hero-card-pay is-signed">{t('signed.home.card.pay')}</p>
      <h2 className="home-hero-card-title">{t('signed.home.card.title')}</h2>
      <p className="home-hero-card-mode">{t('signed.home.card.mode')}</p>
      <p className="home-hero-card-facts">
        <span className="lp-live-dot" aria-hidden="true" />{' '}{t('signed.home.card.fact.tested')}
      </p>
      <p className="home-hero-card-facts">
        {t('signed.home.card.fact.penalty')}
      </p>
      <p className="home-hero-card-facts">{t('signed.home.card.fact.signatures')}</p>
      <div className="home-hero-card-actions">
        {realRuns.length === 1 && (
          <a className="home-hero-card-link" href={realRuns[0].href}>{t('signed.home.card.real')}</a>
        )}
        {realRuns.length > 1 && (
          <details className="signed-home-runs">
            <summary className="home-hero-card-link">{t('signed.home.card.real')}</summary>
            <ul className="signed-home-runs-list">
              {realRuns.map((run) => (
                <li key={run.key}><a className="home-hero-card-link" href={run.href}>{runLabel(run)}</a></li>
              ))}
            </ul>
          </details>
        )}
        <a className="home-hero-card-link is-primary" href={ownHref}>{t('signed.home.card.own')}</a>
      </div>
    </article>
  );
}

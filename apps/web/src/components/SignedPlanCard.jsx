import { t } from '../copy/en.js';
import '../signed-plan-home.css';

/**
 * Home card of the signed plan. Same markup as the cards of HomeHero (home-hero-card), plus is-signed for the accent.
 * Two buttons at most: 'Real run' (only when realRunHref is given) and 'Plan your own' (the primary one).
 * No link to the 3D pool. Copy: copy/signed/home.js.
 */
export default function SignedPlanCard({ realRunHref = null, ownHref }) {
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
        {realRunHref && (
          <a className="home-hero-card-link" href={realRunHref}>{t('signed.home.card.real')}</a>
        )}
        <a className="home-hero-card-link is-primary" href={ownHref}>{t('signed.home.card.own')}</a>
      </div>
    </article>
  );
}

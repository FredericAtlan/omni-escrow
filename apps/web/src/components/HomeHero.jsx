import { memo, useMemo } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { HERO_STEPS, homeHeroLinks } from '../logic/hero-routes.js';
import { planById, MAIN_PLAN_ID } from '../logic/scenarios.js';
import '../plan.css';

/**
 * Home hero: what it does and that it works, without figures (the amounts live on the pool project's screen).
 * Eyebrow, title, one sentence, three illustrated steps aligned on the animation (lock once, approve → paid, missed
 * deadline → back), the proof line 'Tested for real…' with 'See the proofs' (Real run of P1, only when P1 has a
 * testnet association in config/live-scenarios.json), then one primary button 'Watch the pool project', a secondary
 * 'Try it with your wallet' (the form pre-filled with the pool plan) and a discreet 'Or plan your own project'.
 * The animation runs in CSS on transform and opacity, stopped under prefers-reduced-motion (plan.css).
 */
function HomeHero({ liveScenarios, onWatch }) {
  const plan = planById(MAIN_PLAN_ID);
  const links = useMemo(() => homeHeroLinks(liveScenarios), [liveScenarios]);
  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <div className="home-hero-text">
        <p className="lp-eyebrow">{t('home.hero.eyebrow')}</p>
        <h1 id="home-hero-title" className="home-hero-title">{t('home.hero.title')}</h1>
        <p className="home-hero-lead">{t('home.hero.sentence')}</p>
        <ol className="home-hero-steps" aria-label={t('home.hero.steps.aria')}>
          {HERO_STEPS.map((s, i) => (
            <li key={s.key} className={`home-hero-step is-${s.key}`} style={{ '--i': i }}>
              <span className="home-hero-step-icon" aria-hidden="true"><Icon name={s.icon} size={18} /></span>
              <span className="home-hero-step-text">
                <strong className="home-hero-step-title">{t(s.titleKey)}</strong>
                <span className="home-hero-step-body">{t(s.bodyKey)}</span>
              </span>
            </li>
          ))}
        </ol>
        {links.proof && (
          <p className="home-hero-proof">
            <span className="lp-live-dot" aria-hidden="true" /> {t(links.proof.textKey)}{' '}
            <a className="home-hero-proof-link" href={links.proof.href}>{t(links.proof.linkKey)}</a>{' · '}
            <a className="home-hero-proof-link home-hero-see3d" href="./pool-3d.html">{t('home.hero.see3d')}</a>
          </p>
        )}
        <div className="home-hero-actions">
          <button type="button" className="primary home-hero-watch" onClick={onWatch}>{t(links.primary.labelKey)}</button>
          <a className="ghost home-hero-wallet" href={links.secondary.href}>{t(links.secondary.labelKey)}</a>
        </div>
        <a className="home-hero-own" href={links.planOwn.href}>{t(links.planOwn.labelKey)}</a>
      </div>
      <div className="home-anim" role="img" aria-label={t('home.hero.anim.aria')}>
        <div className="home-anim-vault"><span>{t('home.hero.anim.vault')}</span></div>
        <ol className="home-anim-steps">
          {plan.steps.map((s, i) => (
            <li key={s.key} className={`home-anim-step is-${s.expected === 'REFUNDED' ? 'back' : 'paid'}`} style={{ '--i': i }}>
              <span className="home-anim-coin" />
              <span className="home-anim-label">{t(s.labelKey)}</span>
              <span className="home-anim-trade">
                {s.expected === 'REFUNDED' ? t('home.hero.anim.back') : t(`plan.trade.${s.trade}`)}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export default memo(HomeHero);

import { memo, useMemo } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { HERO_STEPS, heroCards, homeHeroLinks } from '../logic/hero-routes.js';
import '../launchpad.css';
import { planById, MAIN_PLAN_ID } from '../logic/scenarios.js';
import '../plan.css';

/**
 * Home hero: what it does and that it works, without figures (the amounts live on the pool project's screen).
 * Eyebrow, title, one sentence, three illustrated steps aligned on the animation (lock once, approve → paid, missed
 * deadline → back), then two cards side by side (stacked on phones), one template for both (logic/hero-routes.js
 * heroCards): title, optional badge, text, fact line, links with one class. 'I pay each trade when its step is done': fact line
 * 'Tested for real…' (only when P1 has a testnet association in config/live-scenarios.json), links 'Plan it', 'See it
 * in 3D' (pool-3d.html?scenario=P1&view=3d) and 'See the proofs' (Real run of P1); 'I buy the kit and hire the trades'
 * (P4, 'Simulated') with 'Plan it' and 'See it in 3D' (pool-3d.html?scenario=P4…). The Budget schema shows each trade
 * under its step name (plan.css, measured by logic/budget-labels.js). Then one primary button 'Watch the pool project', a secondary
 * 'Try it with your wallet' (the form pre-filled with the pool plan) and a discreet 'Or plan your own project'.
 * The animation runs in CSS on transform and opacity, stopped under prefers-reduced-motion (plan.css).
 */
function HomeHero({ liveScenarios, onWatch }) {
  const plan = planById(MAIN_PLAN_ID);
  const links = useMemo(() => homeHeroLinks(liveScenarios), [liveScenarios]);
  const cards = useMemo(() => heroCards(liveScenarios), [liveScenarios]);
  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <div className="home-hero-text">
        <div className="home-hero-top">
        <div className="home-hero-head">
        <p className="lp-eyebrow">{t('home.hero.eyebrow')}</p>
        <h1 id="home-hero-title" className="home-hero-title">{t('home.hero.title')}</h1>
        <p className="home-hero-lead">{t('home.hero.sentence')}</p>
        </div>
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
        </div>
        <div className="home-hero-row">
        <div className="home-hero-cards" role="list" aria-label={t('home.hero.cards.aria')}>
          {cards.map((card) => (
            <article key={card.id} className={`home-hero-card is-${card.id.toLowerCase()}`} role="listitem" data-scenario={card.id}>
              <h2 className="home-hero-card-title">
                {card.title}
                {card.badge && <span className="home-hero-card-badge">{card.badge}</span>}
              </h2>
              <p className="home-hero-card-mode">{card.text}</p>
              {card.facts.map((fact) => (
                <p key={fact} className="home-hero-card-facts">
                  {card.live && <span className="lp-live-dot" aria-hidden="true" />}{card.live && ' '}{fact}
                </p>
              ))}
              {card.id === 'P1' && (
                <div className="home-hero-actions">
                  <button type="button" className="primary home-hero-watch" onClick={onWatch}>{t(links.primary.labelKey)}</button>
                  <a className="ghost home-hero-wallet" href={links.secondary.href}>{t(links.secondary.labelKey)}</a>
                </div>
              )}
              <p className="home-hero-card-links">
                {card.links.map((l, i) => (
                  <span key={l.key}>
                    {i > 0 && ' · '}
                    <a className={l.className} href={l.href}>{l.label}</a>
                  </span>
                ))}
              </p>
            </article>
          ))}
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
        </div>
        <a className="home-hero-own" href={links.planOwn.href}>{t(links.planOwn.labelKey)}</a>
      </div>
    </section>
  );
}

export default memo(HomeHero);

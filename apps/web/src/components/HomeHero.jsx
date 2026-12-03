import { memo, useMemo } from 'react';
import Icon from './Icon.jsx';
import { DEPLOYMENTS } from '../hooks/stack-contracts.js';
import JuryPath from './JuryPath.jsx';
import { t } from '../copy/en.js';
import SignedPlanCard from './SignedPlanCard.jsx';
import SignedPlanHow from './SignedPlanHow.jsx';
import {
  HERO_CARD_LINK_CLASS, HERO_STEPS, heroCards, heroTitleParts, SIGNED_PLAN_HREF, signedRealRunHref,
} from '../logic/hero-routes.js';
import '../launchpad.css';
import { planById, MAIN_PLAN_ID } from '../logic/scenarios.js';
import { PLAN_NEW, routeHash } from '../logic/routes.js';
import '../plan.css';

/**
 * Home hero: what it does and that it works, without figures (the amounts live on the pool project's screen).
 * Eyebrow, title (no sentence: the steps say it), three illustrated steps aligned on the animation (lock once, approve → paid, missed
 * deadline → back), then three cards (one row from 1100 px, two columns from 700 px, stacked below): the two scenario
 * cards from one template (logic/hero-routes.js heroCards): title, optional badge, text, fact lines, then the same
 * buttons in the same order: 'The plan', 'Replay in 3D' (the one primary), 'On-chain proofs' (the recorded run, only
 * once tested on testnet); then the signed-plan card (SignedPlanCard: 'Plan your own' opens #/plan/sign, 'Real run'
 * only once a signed plan is recorded). Under the cards, on one row: the Budget schema, which shows each trade under
 * its step name (plan.css, measured by logic/budget-labels.js), and how a signed plan works (SignedPlanHow, with the
 * link to 'Your projects', the list at #/plan/new). The animation runs in CSS on transform and opacity, stopped under
 * prefers-reduced-motion (plan.css).
 */
function HomeHero({ liveScenarios }) {
  const plan = planById(MAIN_PLAN_ID);
  const cards = useMemo(() => heroCards(liveScenarios), [liveScenarios]);
  const relockTrade = Object.values(plan.fixtureStages ?? {}).find((f) => f.replaces)?.trade ?? null;
  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <div className="home-hero-text">
        <div className="home-hero-top">
        <div className="home-hero-head">
        <p className="lp-eyebrow">{t('home.hero.eyebrow')}</p>
        <h1 id="home-hero-title" className="home-hero-title">{heroTitleParts(t('home.hero.title')).map((p, i) => (p.accent ? <span key={i} className={`is-${p.accent}`}>{p.text}</span> : p.text))}</h1>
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
        {/* The path without a wallet first; the visitor's wallet and the negative proofs come as a bonus. */}
        <JuryPath liveScenarios={liveScenarios} />
        <div className="home-hero-cards" role="group" aria-label={t('home.hero.cards.aria')}>
          {cards.map((card) => (
            <article key={card.id} className={`home-hero-card is-${card.id.toLowerCase()}`} data-scenario={card.id}>
              <p className={`home-hero-card-pay is-${card.id === 'P1' ? 'task' : 'stream'}`}>{card.pay}</p>
              <h2 className="home-hero-card-title">
                {card.title}
                {card.badge && <span className="home-hero-card-badge">{card.badge}</span>}
              </h2>
              <p className="home-hero-card-mode">{card.text}</p>
              {card.facts.map((fact, i) => (
                <p key={fact} className="home-hero-card-facts">
                  {card.live && i === 0 && <span className="lp-live-dot" aria-hidden="true" />}{card.live && i === 0 && ' '}{fact}
                </p>
              ))}
              <div className="home-hero-card-actions">
                {card.links.map((l) => (
                  <a key={l.key} className={`${HERO_CARD_LINK_CLASS}${l.primary ? ' is-primary' : ''}`} href={l.href}>{l.label}</a>
                ))}
              </div>
            </article>
          ))}
          {/* Third card: the signed plan (its 'Plan your own' replaces the link that sat under the cards). */}
          <SignedPlanCard realRunHref={signedRealRunHref(DEPLOYMENTS.main)} ownHref={SIGNED_PLAN_HREF} />
        </div>
        <div className="home-hero-row">
        {/* How a signed plan works, with the link to 'Your projects' (the list, then the forms). */}
        <SignedPlanHow projectsHref={routeHash(PLAN_NEW)} />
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
                {/* The real end of a refunded step: locked again for another trade, who is paid (plan.fixtureStages). */}
                {s.expected === 'REFUNDED' && relockTrade && (
                  <span className="home-anim-relock">{t('home.hero.anim.relock', { trade: t(`plan.trade.${relockTrade}`) })}</span>
                )}
              </li>
            ))}
          </ol>
        </div>
        </div>
      </div>
    </section>
  );
}

export default memo(HomeHero);

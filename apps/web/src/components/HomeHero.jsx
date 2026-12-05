import { memo, useMemo } from 'react';
import Icon from './Icon.jsx';
import { DEPLOYMENTS } from '../hooks/stack-contracts.js';
import JuryPath from './JuryPath.jsx';
import { t } from '../copy/en.js';
import SignedPlanCard from './SignedPlanCard.jsx';
import SignedPlanWhy from './SignedPlanWhy.jsx';
import {
  HERO_CARD_LINK_CLASS, HERO_STEPS, heroCards, heroTitleParts, SIGNED_PLAN_HREF,
} from '../logic/hero-routes.js';
import '../launchpad.css';
import { planById, MAIN_PLAN_ID } from '../logic/scenarios.js';
import { recordedSignedRuns } from '../logic/project-table.js';
import '../plan.css';

/**
 * Home hero: what it does and that it works, without figures (the amounts live on the pool project's screen).
 * Top to bottom: eyebrow and title (the three ways to pay, each in its colour); one row with the Budget schema on the
 * left, 'Where the budget goes' (each trade under its step name, plan.css, measured by logic/budget-labels.js), and the
 * three promises stacked on the right (lock once, approve → paid, late or missed → the rules apply); the three cards
 * (one row from 1100 px, two columns from 700 px, stacked below): the two scenario cards from one template
 * (logic/hero-routes.js heroCards): title, optional badge, text, fact lines, then the same buttons in the same order:
 * 'See the plan', 'Watch in 3D' (the one primary), 'Check the proofs' (the recorded run, only once tested on
 * testnet); then the signed-plan card (SignedPlanCard: 'Plan your own' opens #/plan/sign, 'Check the proofs' lists
 * the recorded runs). Under them, the 'Why a signed plan' rectangle (SignedPlanWhy), then the path without a wallet
 * with its bonus (JuryPath). The animation runs in CSS on transform and opacity, stopped under prefers-reduced-motion
 * (plan.css).
 */
function HomeHero({ liveScenarios }) {
  const plan = planById(MAIN_PLAN_ID);
  const cards = useMemo(() => heroCards(liveScenarios), [liveScenarios]);
  const signedRuns = useMemo(() => recordedSignedRuns(DEPLOYMENTS.main), []);
  const relockTrade = Object.values(plan.fixtureStages ?? {}).find((f) => f.replaces)?.trade ?? null;
  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <div className="home-hero-text">
        <div className="home-hero-head">
          <p className="lp-eyebrow">{t('home.hero.eyebrow')}</p>
          <h1 id="home-hero-title" className="home-hero-title">{heroTitleParts(t('home.hero.title')).map((p, i) => (p.accent ? <span key={i} className={`is-${p.accent}`}>{p.text}</span> : p.text))}</h1>
        </div>
        <div className="home-hero-row">
          <section className="home-budget" aria-labelledby="home-budget-title">
            <p className="lp-eyebrow">{t('home.hero.budget.kicker')}</p>
            <h2 id="home-budget-title" className="home-budget-title">{t('home.hero.budget.title')}</h2>
            <p className="home-budget-lead">{t('home.hero.budget.lead')}</p>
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
          </section>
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
        <p className="lp-eyebrow home-hero-cards-kicker" aria-hidden="true">{t('home.hero.cards.kicker')}</p>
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
          {/* Third card: the signed plan ('Plan your own' opens the form, 'Check the proofs' lists the recorded runs). */}
          <SignedPlanCard runs={signedRuns} ownHref={SIGNED_PLAN_HREF} />
        </div>
        {/* Why a signed plan: the rectangle under the cards, where 'How it works' of the third card leads. */}
        <SignedPlanWhy planHref={SIGNED_PLAN_HREF} />
        {/* The path without a wallet first; the negative proofs come as a bonus, next to it. */}
        <JuryPath liveScenarios={liveScenarios} />
      </div>
    </section>
  );
}

export default memo(HomeHero);

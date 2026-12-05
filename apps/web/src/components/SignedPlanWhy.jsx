import { t } from '../copy/en.js';
import { PLAN_NEW, routeHash } from '../logic/routes.js';
import '../signed-plan-home.css';

/** Id of the rectangle: 'How it works' on the signed-plan card scrolls to it. */
export const WHY_SECTION_ID = 'signed-home-why';

// The two sides of the deal: what each one gives and what each one gets (keys in copy/signed/home.js).
const SIDES = Object.freeze(['homeowner', 'trade']);

/**
 * 'Why a signed plan': one rectangle under the three cards. The money is locked, so both sides agree on penalties;
 * what the Homeowner and the Trade give and get; the third party; an honest line on what a signed plan does not do.
 * 'See how it works, step by step' opens the 'How to use' panel of the signed plan when the page has its button
 * (.signed-howto-open), else goes to the signed plan itself (planHref, #/plan/sign). The last line, discreet, says where
 * the plans are kept and links to 'Your projects' (PLAN_NEW).
 */
function openSteps(planHref) {
  const opener = document.querySelector('.signed-howto-open');
  if (opener) {
    if (opener.getAttribute('aria-expanded') !== 'true') opener.click();
    return;
  }
  globalThis.location.hash = planHref;
}

export default function SignedPlanWhy({ planHref }) {
  // 'Your plans are kept under {link}.': the sentence is one copy key, the link text another.
  const [before, after] = t('signed.home.why.projects').split('{link}');
  return (
    <section id={WHY_SECTION_ID} className="signed-home-why" aria-labelledby="signed-home-why-title">
      <p className="lp-eyebrow">{t('signed.home.why.kicker')}</p>
      <h2 id="signed-home-why-title" className="signed-home-why-title">{t('signed.home.why.title')}</h2>
      <p className="signed-home-why-text">{t('signed.home.why.lead')}</p>
      <div className="signed-home-why-cols">
        {SIDES.map((side) => (
          <div key={side} className="signed-home-why-col">
            <h3 className="signed-home-why-side">{t(`signed.home.why.${side}`)}</h3>
            <dl className="signed-home-why-deal">
              <dt>{t('signed.home.why.gives')}</dt>
              <dd>{t(`signed.home.why.${side}.gives`)}</dd>
              <dt>{t('signed.home.why.gets')}</dt>
              <dd>{t(`signed.home.why.${side}.gets`)}</dd>
            </dl>
          </div>
        ))}
      </div>
      <p className="signed-home-why-text">{t('signed.home.why.third')}</p>
      <p className="signed-home-why-honest">{t('signed.home.why.honest')}</p>
      <div>
        <button type="button" className="home-hero-card-link signed-home-why-steps" onClick={() => openSteps(planHref)}>
          {t('signed.home.why.steps')} <span aria-hidden="true">▸</span>
        </button>
      </div>
      <p className="signed-home-why-projects">
        {before}<a href={routeHash(PLAN_NEW)}>{t('signed.home.why.projects.link')}</a>{after}
      </p>
    </section>
  );
}

import { t } from '../copy/en.js';
import '../signed-plan-home.css';

// The four steps of the signed plan: number, title, who acts, one sentence. Keys live in copy/signed/home.js.
const STEPS = [
  { n: 1, title: 'signed.home.how.1.title', who: 'signed.home.how.1.who', body: 'signed.home.how.1.body' },
  { n: 2, title: 'signed.home.how.2.title', who: 'signed.home.how.2.who', body: 'signed.home.how.2.body' },
  { n: 3, title: 'signed.home.how.3.title', who: 'signed.home.how.3.who', body: 'signed.home.how.3.body' },
  { n: 4, title: 'signed.home.how.4.title', who: 'signed.home.how.4.who', body: 'signed.home.how.4.body' },
];

/** Explainer under the signed-plan card. projectsHref: link to 'Your projects', given by the parent. */
export default function SignedPlanHow({ projectsHref }) {
  return (
    <section className="signed-home-how" aria-labelledby="signed-home-how-title">
      <h2 id="signed-home-how-title" className="signed-home-how-title">{t('signed.home.how.title')}</h2>
      <ol className="signed-home-how-steps">
        {STEPS.map((s) => (
          <li key={s.n} className="signed-home-how-step">
            <span className="signed-home-how-num" aria-hidden="true">{s.n}</span>
            <span className="signed-home-how-text">
              <strong className="signed-home-how-step-title">{t(s.title)}</strong>
              <span className="signed-home-how-who">{t(s.who)}</span>
              <span className="signed-home-how-body">{t(s.body)}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="signed-home-how-projects">
        {t('signed.home.how.projects')}{' '}
        <a href={projectsHref}>{t('signed.home.how.projects.link')}</a>.
      </p>
    </section>
  );
}

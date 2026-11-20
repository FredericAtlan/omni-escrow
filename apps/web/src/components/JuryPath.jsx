import { memo, useMemo } from 'react';
import { t } from '../copy/en.js';
import { juryPath } from '../logic/jury-path.js';

/**
 * Home: the path without a wallet (logic/jury-path.js). Three numbered steps, the first one with a link per card of the
 * hero (PAY PER TASK, CONTINUOUS PAYMENT) to its recorded run, audit window open; then, set apart as a bonus, 'Try to break it': the negative proofs, each named as such,
 * and 'More scenarios', which scrolls down to the 'What if…?' list (a button: the address bar keeps the app's route). Nothing when the pool project has no recorded run.
 */
function scrollToList(id) {
  const heading = document.getElementById(id);
  if (!heading) return;
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  (heading.closest('section') ?? heading).scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

function JuryPath({ liveScenarios }) {
  const path = useMemo(() => juryPath(liveScenarios), [liveScenarios]);
  if (!path) return null;
  return (
    <section className="jury-path" aria-label={t('jury.aria')}>
      <div className="jury-path-main">
        <h2 className="jury-path-title">{path.title}</h2>
        <p className="jury-path-lead">{path.lead}</p>
        <ol className="jury-path-steps">
          {path.steps.map((s) => (
            <li key={s.n} className="jury-path-step">
              <span className="jury-path-n" aria-hidden="true">{s.n}</span>
              <span className="jury-path-text">
                <strong>{s.title}</strong>
                <span>{s.body}</span>
                {s.links?.length > 0 && (
                  <span className="jury-path-runs">
                    {s.links.map((l) => <a key={l.id} className={`jury-path-cta is-${l.kind}`} href={l.href}>{l.label} →</a>)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      </div>
      <section className="jury-path-bonus" aria-label={path.bonus.title}>
        <h3 className="jury-path-bonus-title">{path.bonus.title}</h3>
        <p className="jury-path-lead">{path.bonus.lead}</p>
        <ul className="jury-path-proofs">
          {path.bonus.proofs.map((p) => (
            <li key={p.id}><a href={p.href}>{p.label}</a></li>
          ))}
        </ul>
        <button type="button" className="jury-path-more" onClick={() => scrollToList(path.bonus.more.target)}>{path.bonus.more.label} ↓</button>
      </section>
    </section>
  );
}

export default memo(JuryPath);

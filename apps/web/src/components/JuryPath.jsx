import { memo, useMemo } from 'react';
import { t } from '../copy/en.js';
import { juryPath } from '../logic/jury-path.js';

/**
 * Home: the path without a wallet (logic/jury-path.js). Three numbered steps, the first one a link to our recorded run
 * with its audit window open; then, set apart as a bonus, 'Try to break it': the negative proofs, each named as such,
 * and the visitor's own wallet. Nothing when the pool project has no recorded run.
 */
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
                {s.href && <a className="jury-path-cta" href={s.href}>{t('jury.step1.cta')} →</a>}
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
        <a className="jury-path-wallet" href={path.bonus.wallet.href}>{path.bonus.wallet.label} →</a>
      </section>
    </section>
  );
}

export default memo(JuryPath);

import '../signed-plan-flow.css';
import { t } from '../copy/en.js';
import Icon from './Icon.jsx';

/**
 * One numbered block of the signed plan page. Closed, it shows its title and a one-line summary with an Edit button;
 * open, it shows its children. `onToggle` switches between the two; without it the block has no button.
 */
export default function SignedPlanBlock({ n, title, summary, open = false, done = false, onToggle, children }) {
  const titleId = `signed-block-${n}-title`;
  const bodyId = `signed-block-${n}-body`;
  const className = `signed-flow-block${open ? ' is-open' : ''}${done ? ' is-done' : ''}`;
  return (
    <section className={className} aria-labelledby={titleId}>
      <header className="signed-flow-block-head">
        <h2 id={titleId} className="signed-flow-block-title">
          <span className="signed-flow-block-num" aria-hidden="true">{n}</span>
          <span>{title}</span>
          {done && (
            <span className="signed-flow-block-state">
              <Icon name="check" size={14} />
              <span>{t('signed.explain.done')}</span>
            </span>
          )}
        </h2>
        {!open && summary && <p className="signed-flow-block-summary">{summary}</p>}
        {onToggle && (
          <button
            type="button"
            className="signed-flow-edit"
            onClick={onToggle}
            aria-expanded={open ? 'true' : 'false'}
            aria-controls={bodyId}
          >
            {open ? t('signed.explain.close') : t('signed.explain.edit')}
          </button>
        )}
      </header>
      {open && (
        <div className="signed-flow-block-body" id={bodyId}>
          {children}
        </div>
      )}
    </section>
  );
}

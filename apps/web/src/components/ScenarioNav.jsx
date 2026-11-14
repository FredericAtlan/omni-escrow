import { memo, useEffect } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { navAction, neighbours } from '../logic/scenario-nav.js';

/**
 * Previous / next scenario in the top bar of the scenario screen ('‹ 3 / 11 ›', home order: logic/scenario-nav.js),
 * with the keys ← → and Escape (all scenarios) for a fluid recording. onGo(id) opens a scenario, onHome() the home page.
 */
function ScenarioNav({ id, onGo, onHome }) {
  const { index, total, prev, next } = neighbours(id);
  useEffect(() => {
    const onKey = (e) => {
      const action = navAction(e, { dialogOpen: Boolean(document.querySelector('dialog[open]')) });
      const target = action === 'prev' ? prev : action === 'next' ? next : null;
      if (target) { e.preventDefault(); onGo(target); } else if (action === 'home') { e.preventDefault(); onHome(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [prev, next, onGo, onHome]);
  return (
    <nav className="scenario-nav" aria-label={t('nav.aria')}>
      <button type="button" className="ghost icon-only" disabled={!prev} onClick={() => prev && onGo(prev)}
        aria-label={prev ? t('nav.prev', { id: prev }) : t('nav.first')} title={prev ? `${t('nav.prev', { id: prev })} (←)` : t('nav.first')}>
        <Icon name="back" size={14} />
      </button>
      <span className="scenario-nav-count">{t('nav.count', { n: index, total })}</span>
      <button type="button" className="ghost icon-only" disabled={!next} onClick={() => next && onGo(next)}
        aria-label={next ? t('nav.next', { id: next }) : t('nav.last')} title={next ? `${t('nav.next', { id: next })} (→)` : t('nav.last')}>
        <Icon name="next" size={14} />
      </button>
    </nav>
  );
}

export default memo(ScenarioNav);

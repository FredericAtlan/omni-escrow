import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { t } from '../copy/en.js';
import { PLAN_NEW, routeHash } from '../logic/routes.js';
import { signedRunMenuEntry, signedRunMenuHead } from '../logic/project-table.js';
import { WHY_SECTION_ID } from './SignedPlanWhy.jsx';
import '../signed-plan-home.css';

/**
 * Home card of the signed plan. Same markup as the cards of HomeHero (home-hero-card), plus is-signed for the accent.
 * Buttons: 'How it works' (scrolls to the 'Why a signed plan' rectangle, the address bar keeps the app's route),
 * 'Check the proofs' (a menu laid over the page under the button, so the card does not grow: one entry per recorded
 * run, runs: [{ key, name, range, steps, refunded, refundedAmount, href }] from recordedSignedRuns; no run, no
 * button) and 'Plan your own' (the primary button, ownHref). No link to the 3D pool. Copy: copy/signed/home.js.
 */
function scrollToWhy() {
  const target = document.getElementById(WHY_SECTION_ID);
  if (!target) return;
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

function ProofsMenu({ runs }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const button = useRef(null);
  const panelId = useId();
  const entries = useMemo(() => runs.map(signedRunMenuEntry), [runs]);
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => { if (root.current && !root.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="signed-home-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="home-hero-card-link"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        {t('signed.home.card.proofs')}<span className="signed-home-menu-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <div id={panelId} className="signed-home-menu-panel" hidden={!open}>
        <p className="signed-home-menu-head">{signedRunMenuHead(entries.length)}</p>
        <ul className="signed-home-menu-list">
          {entries.map((e) => (
            <li key={e.key}>
              <a className="signed-home-menu-entry" href={e.href}>
                <strong className="signed-home-menu-label">{e.label}</strong>
                <span>{e.where}</span>
                <span>{e.refunded}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function SignedPlanCard({ runs = [], ownHref }) {
  const [before, after] = t('signed.home.card.projects').split('{link}');
  return (
    <article className="home-hero-card is-signed" data-scenario="SP">
      <p className="home-hero-card-pay is-signed"><span className="signed-home-card-icon" aria-hidden="true">{t('signed.home.card.icon')}</span> {t('signed.home.card.pay')}</p>
      <h2 className="home-hero-card-title">{t('signed.home.card.title')}</h2>
      <p className="home-hero-card-mode">{t('signed.home.card.mode')}</p>
      <p className="home-hero-card-facts">
        <span className="lp-live-dot" aria-hidden="true" />{' '}{t('signed.home.card.fact.tested')}
      </p>
      <p className="home-hero-card-facts signed-home-penalty">{t('signed.home.card.fact.penalty')}</p>
      <div className="home-hero-card-actions">
        <button type="button" className="home-hero-card-link" onClick={scrollToWhy}>{t('signed.home.card.how')}</button>
        {runs.length > 0 && <ProofsMenu runs={runs} />}
        <a className="home-hero-card-link is-primary signed-home-own" href={ownHref}>{t('signed.home.card.own')}</a>
      </div>
      <p className="home-hero-card-facts signed-home-card-projects">
        {before}<a href={routeHash(PLAN_NEW)}>{t('signed.home.card.projects.link')}</a>{after}
      </p>
      <p className="home-hero-card-facts signed-home-note">{t('signed.home.card.note')}</p>
    </article>
  );
}

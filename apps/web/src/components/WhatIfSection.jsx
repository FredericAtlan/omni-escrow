import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import HeroLoop from './HeroLoop.jsx';
import { t } from '../copy/en.js';
import { panelFor, signedCaseRows, whatIfKey, whatIfModel } from '../logic/what-if.js';
import { recordedSignedRuns } from '../logic/project-table.js';
import { DEPLOYMENTS } from '../hooks/stack-contracts.js';
import { SCENARIOS } from '../logic/scenarios.js';
import '../launchpad.css';

// Same breakpoint as the phone layout of launchpad.css (.what-if-layout accordion).
const MOBILE_QUERY = '(max-width: 760px)';

function useMobile() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(MOBILE_QUERY).matches));
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const m = window.matchMedia(MOBILE_QUERY);
    const on = () => setMobile(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return mobile;
}

/** Detail panel of the selected scenario: title and story, then the actions, each once (label and one-line hint). */
function WhatIfPanel({ panel, accordion }) {
  return (
    <section className={`what-if-panel${accordion ? ' is-accordion' : ''}`} aria-label={t('whatIf.panel.aria')} data-panel={panel.id}>
      <h3 className="what-if-panel-title"><span className="what-if-row-id">{panel.id}</span> {panel.title}</h3>
      <p className="what-if-panel-story">{panel.story}</p>
      <div className="what-if-actions">
        {panel.actions.map((a) => (
          <a key={a.kind} className={`what-if-action is-${a.kind}${a.primary ? ' primary' : a.kind === 'sim' ? ' ghost' : ''}`} href={a.href}>
            <span className="what-if-action-text">
              <span className="what-if-action-label">{a.label}</span>
              <span className="what-if-action-hint">{a.hint}</span>
            </span>
            <span className="what-if-action-arrow" aria-hidden="true">→</span>
          </a>
        ))}
      </div>
    </section>
  );
}

/**
 * 'What if…?' under the pool hero: on the left, the scenarios grouped as 'Your money is safe', 'It keeps running' and
 * 'Single job' in compact rows (id, title, outcome on one line); a click selects and highlights a row. Right under the
 * title, the selected scenario's animated loop (HeroLoop) in a band that stays at the top while the page scrolls. On the
 * right, a panel that stays in view too (sticky): the selected scenario's title and story and the actions once, the proof first: 'Real run, with proofs', 'Simulation', 'Test with your wallet'. Keyboard: ↑ ↓
 * choose a scenario, Enter opens it. Phone: the panel opens under the clicked row (accordion).
 * A scenario without testnet association carries 'Simulated'. focusId: the scenario the visitor comes back from.
 * After the groups, 'Signed plan' lists the recorded cases of the signed plan (A · Slight delay, B · Very late) as links:
 * each opens the tracking page of its recorded run (not a scenario: no panel, not in the arrow-key walk).
 */
function WhatIfSection({ liveScenarios, onOpen, onSelect, selectedId = null, focusId = null, signedRuns = null }) {
  const recorded = useMemo(() => signedCaseRows(signedRuns ?? recordedSignedRuns(DEPLOYMENTS.main)), [signedRuns]);
  const model = useMemo(() => whatIfModel(SCENARIOS, liveScenarios), [liveScenarios]);
  const selected = selectedId ?? model.groups[0]?.rows[0]?.id ?? null;
  const panel = useMemo(() => (selected ? panelFor(selected, liveScenarios) : null), [selected, liveScenarios]);
  const mobile = useMobile();
  useEffect(() => {
    if (!focusId) return;
    document.querySelector(`[data-scenario="${focusId}"]`)?.scrollIntoView({ block: 'center' });
  }, [focusId]);
  const onKey = useCallback((e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target instanceof Element && e.target.closest('a')) return; // a recorded case is a link: Enter follows it
    const action = whatIfKey(model, selected, e.key);
    if (!action) return;
    e.preventDefault();
    if (action.type === 'select' && action.id) {
      onSelect?.(action.id);
      document.querySelector(`[data-scenario="${action.id}"]`)?.focus();
    }
    if (action.type === 'open') onOpen(action.id);
  }, [model, selected, onSelect, onOpen]);
  return (
    <section className="lp-catalog what-if" aria-labelledby="what-if-title">
      <div className="lp-catalog-head">
        <h2 id="what-if-title" className="what-if-title">{t('whatIf.title')}</h2>
        <p className="what-if-lead">{t('whatIf.lead')}</p>
      </div>
      {/* The animated architecture of the selected scenario, right under the title: it stays at the top of the screen
          while the list scrolls (sticky), so on a phone the scenarios pass under it. */}
      {panel && (
        <div className="what-if-dock">
          <HeroLoop scenarioId={panel.loop} name={panel.title} outcome={panel.outcome} />
        </div>
      )}
      <div className="what-if-layout">
        {/* A group of toggle buttons (aria-pressed), not a listbox: the groups carry headings and, on a phone, the selected
            row opens its panel and its links in place, which a listbox may not contain (axe, 20/11). The keys stay:
            ↑ ↓ move the selection (roving tabindex), Enter opens the scenario. */}
        <div className="what-if-list" role="group" aria-label={t('whatIf.list.aria')} onKeyDown={onKey}>
          {model.groups.map((g) => (
            <section key={g.key} className={`lp-group is-${g.key}`} aria-labelledby={`what-if-${g.key}`}>
              <h3 id={`what-if-${g.key}`} className="lp-group-title">
                {g.title}
                <span className="lp-group-note">{g.note}</span>
              </h3>
              <ul className="what-if-rows">
                {g.rows.map((row) => {
                  const on = row.id === selected;
                  return (
                    <li key={row.id} className="what-if-item">
                      <button
                        type="button"
                        id={`what-if-row-${row.id}`}
                        aria-pressed={on}
                        tabIndex={on ? 0 : -1}
                        data-scenario={row.id}
                        className={`what-if-row${on ? ' is-selected' : ''}`}
                        onClick={() => onSelect?.(row.id)}
                      >
                        <span className="what-if-row-id">{row.id}</span>
                        <span className="what-if-row-title">{row.title}</span>
                        <span className="what-if-row-outcome">{row.outcome}</span>
                        {row.negative && <span className="what-if-negative">{t('whatIf.negative')}</span>}
                        {row.simulated && <span className="what-if-sim">{t('whatIf.simulated')}</span>}
                      </button>
                      {mobile && on && panel && <WhatIfPanel panel={panel} accordion />}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {recorded.length > 0 && (
            <section className="lp-group is-signed" aria-labelledby="what-if-signed">
              <h3 id="what-if-signed" className="lp-group-title">
                {t('whatIf.group.signed')}
                <span className="lp-group-note">{t('whatIf.group.signed.note')}</span>
              </h3>
              <ul className="what-if-rows">
                {recorded.map((c) => (
                  <li key={c.key} className="what-if-item">
                    <a className="what-if-row what-if-case" href={c.href} data-signed-case={c.key}>
                      <span className="what-if-row-title">{c.title}</span>
                      <span className="what-if-row-outcome">{c.where}</span>
                      <span className="what-if-row-outcome">{c.refunded}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {!mobile && panel && <WhatIfPanel panel={panel} accordion={false} />}
      </div>
    </section>
  );
}

export default memo(WhatIfSection);

import { memo, useEffect, useRef } from 'react';
import Icon from './Icon.jsx';
import StateBadge from './StateBadge.jsx';
import { t } from '../copy/en.js';
import { STATE } from '../logic/escrow-states.js';
import { shortHex } from '../logic/explorers.js';
import { REACTIVE_DECISIONS } from '../logic/reactive-decisions.js';

/** Class of a transaction row for the replay cursor: the transaction of the moment, or another one of the same step. */
export const focusClass = (f) => (f === 'now' ? ' is-now' : f === 'step' ? ' is-now-step' : '');

/**
 * Keeps the transaction of the moment visible inside its list (the list scrolls, not the page): called by the P1 and
 * P4 transactions lists each time the replay cursor moves or the list appears (shown).
 */
export function useFollowNow(listRef, focus, shown = true) {
  const at = focus.indexOf('now');
  useEffect(() => {
    const el = listRef.current;
    const row = at >= 0 ? el?.children?.[at] : null;
    if (!el || !row || el.scrollHeight <= el.clientHeight) return;
    const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    if (top < el.scrollTop || top + row.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top - el.clientHeight / 3);
  }, [listRef, at, shown]);
}

const OPEN_KEY = Object.freeze({ sepolia: 'proof.openSepolia', lasna: 'proof.openLasna' });
const CHAIN_KEY = Object.freeze({ sepolia: 'chain.sepolia', lasna: 'chain.lasna' });

/**
 * Level 2 of a plan: one row per step, Expected / Actual (state badges of the ABI codes) and the match, with the
 * counter 'n of m steps matched' (logic/plan-proof.js planStepsRows). Actual only in Real run.
 */
export const PlanStepsLevel = memo(function PlanStepsLevel({ steps, live }) {
  return (
    <section className="panel plan-level" aria-labelledby="plan-steps-title">
      <h2 id="plan-steps-title" className="plan-level-title">{t('steps.title')}</h2>
      <div className="plan-level-cols" aria-hidden="true">
        <span>{t('steps.col.step')}</span>
        <span>{t('steps.col.expected')}</span>
        <span>{t('steps.col.actual')}</span>
        <span />
      </div>
      <ol className="plan-level-list">
        {steps.rows.map((r) => (
          <li key={r.key} className={`plan-level-row${live ? (r.matched ? ' is-match' : ' is-mismatch') : ''}`}>
            <span className="plan-level-step">{r.step}. {r.label}{r.escrowId && live ? <code> #{r.escrowId}</code> : null}</span>
            <span>{r.expected ? <StateBadge code={STATE[r.expected]} compact /> : t('common.none')}</span>
            <span>{live && r.actual ? <StateBadge code={STATE[r.actual]} compact /> : <span className="cell-note">{live ? t('common.none') : t('compare.notRun')}</span>}</span>
            <span className="plan-level-match">
              {live && <><Icon name={r.matched ? 'check' : 'dot'} size={12} /> {t(r.matched ? 'plan.steps.match' : 'plan.steps.mismatch')}</>}
            </span>
          </li>
        ))}
      </ol>
      <p className="steps-summary">{live ? steps.text : t('plan.steps.notRun')}</p>
    </section>
  );
});

/**
 * Level 3 of a plan: every real transaction of its escrows (lock, approval, payment or refund, Reactive decision on
 * Lasna), each with its explorer link built by logic/explorers.js (logic/plan-proof.js planProofRows); a row without
 * a known hash shows the note of the model instead of a link.
 */
export const PlanProofLevel = memo(function PlanProofLevel({ rows, live, focus = [] }) {
  const list = useRef(null);
  useFollowNow(list, focus);
  return (
    <section className="panel plan-level" aria-labelledby="plan-proof-title">
      <h2 id="plan-proof-title" className="plan-level-title">{t('plan.proof.title')}</h2>
      {!live && <p className="story-note">{t('plan.proof.sim')}</p>}
      {live && rows.length === 0 && <p className="story-note">{t('plan.proof.empty')}</p>}
      {live && rows.length > 0 && (
        <>
        <div className="plan-level-cols" aria-hidden="true">
          <span>{t('steps.col.step')}</span><span>{t('plan.proof.col.tx')}</span><span>{t('plan.proof.col.chain')}</span><span>{t('plan.proof.col.link')}</span>
        </div>
        <ol ref={list} className="plan-level-list is-proofs">
          {rows.map((r, i) => (
            <li key={`${r.escrowId}-${r.kind}`} className={`plan-level-row is-proof${focusClass(focus[i])}`} aria-current={focus[i] === 'now' ? 'step' : undefined}>
              <span className="plan-level-step">{r.step}. {r.stepLabel} <code>#{r.escrowId}</code></span>
              <span>
                {r.label}
                {r.decision && <> <span className={`reactive-decision is-${r.decision}`}>{t(`reactive.decision.${r.decision}`)}</span></>}
              </span>
              <span className="cell-note">{t(CHAIN_KEY[r.chain])}{r.event ? ` · ${t(`plan.proof.event.${r.event}`)}` : ''}</span>
              <span>
                {r.url
                  ? <a className="proof-link" href={r.url} target="_blank" rel="noreferrer noopener" title={r.hash}>{shortHex(r.hash)} · {t(OPEN_KEY[r.chain])} <Icon name="external" size={12} /></a>
                  : <span className="cell-note">{r.note}</span>}
              </span>
            </li>
          ))}
        </ol>
        <ReactiveDecisionsLegend />
        </>
      )}
    </section>
  );
});

/**
 * The five decisions the reactive contract can take on its own (no wallet signs them), shown under the transactions so
 * the 'Reactive decision on Lasna' rows read as what they are.
 */
export const ReactiveDecisionsLegend = memo(function ReactiveDecisionsLegend() {
  return (
    <div className="reactive-decisions" aria-labelledby="reactive-decisions-title">
      <p id="reactive-decisions-title" className="reactive-decisions-title">{t('reactive.decisions.title')}</p>
      <ul className="reactive-decisions-list">
        {REACTIVE_DECISIONS.map((d) => (
          <li key={d}>
            <span className={`reactive-decision is-${d}`}>{t(`reactive.decision.${d}`)}</span>
            <span className="cell-note">{t(`reactive.decision.${d}.what`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
});

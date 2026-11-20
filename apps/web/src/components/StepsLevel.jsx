import { Fragment, memo } from 'react';
import Icon from './Icon.jsx';
import ProofLevel from './ProofLevel.jsx';
import StateBadge from './StateBadge.jsx';
import { t } from '../copy/en.js';
import { COMPARISON, COMPARISON_ICON, comparisonLabel, liveRejectedNote, summarize } from '../logic/comparison.js';
import { toState } from '../logic/escrow-states.js';
import { scenarioSentence } from '../logic/live-scenarios.js';
import { chapterOf, STEP_TYPES } from '../logic/scenarios.js';
import { cssVar, eventStyle, REJECTED_STYLE } from '../theme/state-style.js';

const MARK = Object.freeze({
  done: { icon: 'check', key: 'steps.mark.done' },
  current: { icon: 'pending', key: 'steps.mark.current' },
  next: { icon: 'dot', key: 'steps.mark.next' },
});
const REJECTED_TONE = Object.freeze({ '--oe-tone': cssVar(REJECTED_STYLE.colorVar) });

/** Detail line of a step by type: event + ABI name, wait, attempt rejected, skipped. */
function StepDetail({ step }) {
  if (step.type === STEP_TYPES.REJECTED) {
    return (
      <span className="step-detail step-rejected" style={REJECTED_TONE}>
        <Icon name={REJECTED_STYLE.icon} size={12} /> {t('step.attemptRejected')}
        {' · '}
        <span title={t(`reason.${step.reason}`)}>{t('step.attemptRejected.reason', { revert: step.reason })}</span>
        {' · '}
        {t('step.attemptRejected.stateUnchanged', { state: step.state })}
      </span>
    );
  }
  if (step.type === STEP_TYPES.SKIPPED) {
    return <span className="step-detail is-muted">{t('step.skipped')} · <code>{step.event}</code></span>;
  }
  if (step.type === STEP_TYPES.WAIT && step.detailKey) {
    return <span className="step-detail is-muted"><Icon name="clock" size={12} /> {t(step.detailKey)}</span>;
  }
  if (step.event) {
    const ev = eventStyle(step.event);
    return <span className="step-detail">{ev.label} · <code>{step.event}</code></span>;
  }
  return null;
}

/** Actual cell: Real run only. Simulate only for E4 / E5; the rejected attempt reads 'Not indexed · state unchanged'. */
function ActualCell({ scenario, row, view, liveRan }) {
  if (!scenario.live) return <span className="cell-note">{t('picker.card.live.simOnly')}</span>;
  // Scenario without testnet escrow: the view model label 'Not run on testnet yet'.
  if (view.notRun) return <span className="cell-note">{view.notRunLabel}</span>;
  // Before Real run or with Live unavailable: the label computed by logic/comparison.js ('Not run yet' / 'Live is unavailable').
  if (!liveRan) return <span className="cell-note">{row.actual.label}</span>;
  if (row.step.type === STEP_TYPES.REJECTED && row.status === COMPARISON.NOT_INDEXED) {
    return <span className="cell-note">{liveRejectedNote(row.step)}</span>;
  }
  // Compact badge: the contract state (RELEASED after claimFallback), never the event name.
  if (view.actual) return <StateBadge code={toState(view.actual.state)} compact />;
  return <span className="cell-note">{t('common.none')}</span>;
}

/**
 * Level 2: one row per expected step with its mark, label, type detail, Expected badge (Simulate),
 * Actual badge (Real run) and comparison status (icon + word, never colour alone); chapter dividers for E1 to E6;
 * footer from summarize() (copy compare.summary*). The proof of one step opens under its row (level 3), one at a time.
 */
function StepsLevel({
  scenario, rows, viewRows, marks, mode, liveRan, liveUnavailable, liveStatus, selectedStep, onSelectStep, onCloseProof, proofProps, notifications,
}) {
  const summary = summarize(rows, liveStatus);
  let lastChapter = -1;
  return (
    <aside className="panel steps-panel" id="steps-panel" aria-labelledby="steps-title">
      <div className="steps-head">
        <p className="hud-kicker" aria-hidden="true">{t('steps.drawer.kicker')}</p>
        <h2 id="steps-title">{t('steps.title')}</h2>
        <div className="steps-cols" aria-hidden="true">
          <span>{t('steps.col.step')}</span>
          <span>{t('steps.col.expected')}</span>
          <span>{liveUnavailable && scenario.live ? t('live.unavailable.title') : t('steps.col.actual')}</span>
        </div>
      </div>
      <div className="steps-scroll">
        <ol className="steps-list">
          {rows.map((row, i) => {
            const chapter = scenario.chapters.length > 1 ? chapterOf(scenario, i) : null;
            const divider = chapter && chapter.index !== lastChapter;
            if (chapter) lastChapter = chapter.index;
            const mark = MARK[marks[i]] ?? MARK.next;
            const open = selectedStep === row.step.id;
            const note = notifications[row.step.id];
            // View model of the row (logic/scenario-view.js stepViewRows): Expected, Actual, Proof link.
            const view = viewRows[i];
            return (
              <Fragment key={row.step.id}>
                {divider && (
                  <li className="chapter-divider" aria-hidden="true">
                    {t('caption.chapter', { n: chapter.number, total: chapter.total, title: chapter.title })}
                  </li>
                )}
                <li
                  className={`step-row is-${marks[i]} status-${row.status ?? 'neutral'}${row.step.type === STEP_TYPES.REJECTED ? ' is-rejected' : ''}${open ? ' is-open' : ''}`}
                  aria-current={marks[i] === 'current' ? 'step' : undefined}
                >
                  {marks[i] === 'current' && <span className="step-halo" aria-hidden="true" />}
                  <span className="step-mark" title={t(mark.key)}><Icon name={mark.icon} size={14} /></span>
                  <span className="step-main">
                    <span className="step-label">{scenarioSentence(row.step.labelKey, { mode, escrow: proofProps?.data ?? null })}</span>
                    <StepDetail step={row.step} />
                    {/* Your wallet (S5): who sent the refund, from the visitor's receipt (the subgraph keeps no caller). */}
                    {row.actualObs?.caller && (
                      <span className="step-detail is-muted">{t(`step.caller.${row.actualObs.caller}`)}</span>
                    )}
                    {/* Your wallet: seen by a direct read of the chain, the subgraph has not indexed it yet (no hash). */}
                    {row.actualObs?.chainOnly && (
                      <span className="step-detail is-muted">{t('step.chainOnly')}</span>
                    )}
                    {note && (
                      <span className="step-detail step-notification">
                        <Icon name="bell" size={12} /> {t('step.notification', { title: note.title })}
                      </span>
                    )}
                  </span>
                  <span className="step-cell step-cell-exp" data-label={t('steps.col.expected')}>
                    {view.expected.observation
                      ? <StateBadge code={toState(view.expected.observation.state)} compact />
                      : <span className="cell-note">{t('common.none')}</span>}
                  </span>
                  {/* Expected ═══ Actual bridge (hud.css): decorative, the status word is in the status cell below. */}
                  <span className={`step-link status-${row.status ?? 'neutral'}`} aria-hidden="true">
                    <span className="step-link-line" />
                    {row.status !== null && <Icon name={COMPARISON_ICON[row.status]} size={12} />}
                    <span className="step-link-line" />
                  </span>
                  <span className="step-cell step-cell-act" data-label={t('steps.col.actual')}>
                    <ActualCell scenario={scenario} row={row} view={view} liveRan={liveRan} />
                  </span>
                  {/* Neutral status (null, Live unavailable): empty cell, the label is already in the Actual column. */}
                  <span className={`step-status status-${row.status ?? 'neutral'}`}>
                    {row.status !== null && (
                      <><Icon name={COMPARISON_ICON[row.status]} size={12} /> {comparisonLabel(row.status)}</>
                    )}
                  </span>
                  <button
                    type="button"
                    className="ghost step-proof"
                    aria-expanded={open}
                    onClick={() => (open ? onCloseProof() : onSelectStep(row.step.id))}
                  >
                    {t(open ? 'level.hideProof' : 'level.showProof')}
                  </button>
                  {open && (
                    <ProofLevel
                      {...proofProps}
                      row={row}
                      view={view}
                      mode={mode}
                      notification={note ?? null}
                      onClose={onCloseProof}
                    />
                  )}
                </li>
              </Fragment>
            );
          })}
        </ol>
      </div>
      <p className="steps-summary">{summary.text}</p>
    </aside>
  );
}

export default memo(StepsLevel);

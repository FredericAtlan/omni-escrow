import { memo, useState } from 'react';
import Icon from './Icon.jsx';
import StepStatusBadge from './StepStatusBadge.js';
import { t } from '../copy/en.js';
import { stepCronWait } from '../logic/deadline-wait.js';
import { shortHex } from '../logic/explorers.js';
import { formatPlanAmount, realDeadlineLabel, stepHistoryText, stepProofGroups, weekOf } from '../logic/plan.js';
import { stageProofLinks } from '../logic/plan-proof.js';
import { tokenOptions } from '../logic/token-amount.js';

const STATUS_TONE = Object.freeze({
  LOCKED: 'locked', APPROVED: 'verified', PAID: 'released', DEADLINE_PASSED: 'late', REFUNDED: 'refunded',
});

/**
 * One step of a plan: trade, amount, deadline, status badge (Locked → Approved → Paid, or Deadline passed →
 * Refunded) and a 'Proof' toggle listing the transactions of THIS step's escrow. Real run: each transaction links
 * to its explorer page (logic/explorers.js); Simulate: the fixture transaction, marked 'Simulated', no link.
 * In the three-column screen, rule (logic/trust-view.js ruleOf) says what Reactive did, and focus marks the step of
 * the replay cursor ('now') or a step of the trade shown on the right ('trade'); auditHref (Real run) links the step
 * to the cockpit's audit of the run, opened on this step ('proof ↗').
 */
function PlanStepCard({
  step, index, live = false, timeline = null, real = null, canApprove = false, approving = false, onApprove = null, as = 'li',
  nowSec = null, rule = null, focus = null, auditHref = null,
}) {
  const [open, setOpen] = useState(false);
  const status = step.status;
  // Past its deadline and not refunded yet: 'waiting for the cron' with the time since the deadline, not a frozen state.
  const wait = stepCronWait(step, nowSec);
  const statusText = wait.waiting ? wait.text : status ? t(`plan.status.${status}`) : t('plan.status.none');
  // A visitor plan ('Plan your own') carries the visitor's own label; P1 its copy keys.
  const stepText = step.labelKey ? t(step.labelKey) : (step.label ?? '');
  const tradeText = step.trade ? t(`plan.trade.${step.trade}`) : t('plan.yours.trade');
  // One group of Proof links per escrow of the step (two for a step re-locked for another trade).
  const groups = stepProofGroups(step, { live });
  // A step with several escrows shows one direct Proof link per escrow (refund, then paid) instead of the toggle.
  const proofLinks = stageProofLinks(step, { mode: live ? 'live' : 'sim' });
  const history = stepHistoryText(step);
  const Tag = as;
  // Real run: the true deadline of the escrow (clock time and minute of the run); Simulate: its week on the schedule.
  const deadlineText = live
    ? realDeadlineLabel(step.deadline, real?.startedAt ?? timeline?.start ?? null)
    : step.deadline && timeline?.start
      ? t('plan.card.deadlineWeek', { n: Math.round(weekOf(timeline, step.deadline) * 10) / 10 })
      : t('common.none');
  const token = live ? tokenOptions() : {};
  return (
    <Tag
      className={`plan-card tone-${status ? STATUS_TONE[status] : 'none'}${focus === 'now' ? ' is-now' : focus === 'trade' ? ' is-trade' : ''}`}
      aria-current={focus === 'now' ? 'step' : undefined}
      data-step={step.key}
      aria-label={t('plan.card.aria', { n: index + 1, step: stepText, trade: tradeText, status: statusText })}
    >
      <div className="plan-card-head">
        <span className="plan-card-n">{index + 1}</span>
        <h3 className="plan-card-title">{stepText}</h3>
      </div>
      <p className="plan-card-trade">{tradeText}</p>
      <dl className="plan-card-facts">
        <dt>{t('plan.card.amount')}</dt>
        <dd>{step.amount !== null ? formatPlanAmount(step.amount, { live, ...token }) : t('plan.card.share', { pct: Math.round(step.share * 100) })}</dd>
        <dt>{t('plan.card.deadline')}</dt>
        <dd>{deadlineText}</dd>
      </dl>
      <StepStatusBadge statusText={statusText} wait={wait} />
      {/* Three-column screen: what the rule (the contract + Reactive) did, or waits for, on this step. */}
      {rule && <p className={`plan-card-rule is-${rule}`}>{t(`trust.rule.${rule}`)}</p>}
      {status === 'REFUNDED' && step.refundByCron && <p className="plan-card-note">{t('plan.card.cron')}</p>}
      {history && <p className="plan-card-note plan-card-history">{history}</p>}
      {onApprove && canApprove && (
        <button type="button" className="primary plan-card-approve" disabled={approving} onClick={() => onApprove(step.escrowId)}>
          {approving ? t('plan.yours.approving') : t('plan.yours.approve')}
        </button>
      )}
      {proofLinks.length > 1 && (
        <ul className="plan-card-prooflinks" aria-label={t('plan.card.proofLinks.aria', { step: stepText })}>
          {proofLinks.map((l) => (
            <li key={l.escrowId} className={`plan-card-prooflink is-${l.kind}${l.simulated ? ' is-simulated' : ''}`}>
              {l.href
                ? <a href={l.href} target="_blank" rel="noreferrer noopener">{l.label} <Icon name="external" size={12} /></a>
                : <span className={l.simulated ? 'proof-sim' : undefined} title={l.txHash ?? ''}>{l.label}</span>}
            </li>
          ))}
        </ul>
      )}
      {auditHref && <AuditLink href={auditHref} n={index + 1} />}
      {proofLinks.length <= 1 && (
        <button type="button" className="ghost plan-card-proof" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Icon name="external" size={12} /> {t('plan.card.proof')}
        </button>
      )}
      {open && proofLinks.length <= 1 && groups.map((g) => (
        <ul key={g.escrowId ?? 'step'} className="plan-card-txs" aria-label={t('plan.card.proof.aria', { step: stepText })}>
          {groups.length > 1 && <li className="plan-card-txs-head">{t('plan.card.proofOf', { id: g.escrowId })}</li>}
          {g.links.length === 0 && <li>{t('plan.card.proof.empty')}</li>}
          {g.links.map((l) => (
            <li key={`${l.name}-${l.txHash}`}>
              <span className="plan-tx-name">{t(`plan.tx.${l.name}`)}</span>{' '}
              {l.url
                ? <a href={l.url} target="_blank" rel="noreferrer noopener"><code>{shortHex(l.txHash)}</code> <Icon name="external" size={12} /></a>
                : <span className="proof-sim" title={l.txHash ?? ''}>{t('proof.simulated')}</span>}
            </li>
          ))}
        </ul>
      ))}
    </Tag>
  );
}

/** 'proof ↗': the cockpit's audit of the real run, opened on step n (same tab; the screen reopens with it). */
export function AuditLink({ href, n }) {
  return <a className="plan-card-audit" href={href} aria-label={t('plan.card.audit.aria', { n })}>{t('plan.card.audit')}</a>;
}

export default memo(PlanStepCard);

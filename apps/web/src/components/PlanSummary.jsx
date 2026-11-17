import { memo } from 'react';
import { t } from '../copy/en.js';
import { summaryLines } from '../logic/plan.js';
import { tokenOptions } from '../logic/token-amount.js';

/**
 * Final summary of a plan: paid to the trades and returned to the homeowner (Real run: in the token of
 * config/token.json), then what the homeowner did after the lock, approvals apart from the other actions
 * (P1: '5 approvals · 1 re-lock · nothing else to do'). A refund by the Reactive CRON counts 0 action.
 * Each value and its detail are two elements: the detail sits on its own line (logic/plan.js summaryLines).
 * Values of the view at the cursor time; the summary is final once every step is closed.
 */
function PlanSummary({ totals, live = false, settled = false, cronRefund = false }) {
  const token = live ? tokenOptions() : {};
  const lines = summaryLines(totals, { live, ...token });
  return (
    <section className={`plan-summary${settled ? ' is-settled' : ''}`} aria-label={t('plan.summary.title')}>
      <h2 className="plan-summary-title">{t('plan.summary.title')}</h2>
      <dl className="plan-summary-list">
        {lines.map((l) => (
          <div key={l.key}>
            <dt>{l.label}</dt>
            <dd>
              <span className="plan-summary-value">{l.value}</span>
              {l.detail && <span className="plan-summary__detail">{l.detail}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {cronRefund && <p className="plan-summary-note">{t('plan.summary.cronRefund')}</p>}
    </section>
  );
}

export default memo(PlanSummary);

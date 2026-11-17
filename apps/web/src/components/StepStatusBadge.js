// Status badge of a plan step card. Written with createElement (no JSX) so that node --test can render it directly.
import { createElement as h, Fragment, memo } from 'react';
import { t } from '../copy/en.js';

/**
 * The status of the step ('Locked', 'Paid'…). A step past its deadline and not refunded yet (logic/deadline-wait.js
 * stepCronWait) shows instead 'Deadline passed · waiting for the cron (usually a few minutes)', the time elapsed since
 * the deadline, and the honest delay of the cron.
 * Props: { statusText, wait: { waiting, text, since } | null }.
 */
function StepStatusBadge({ statusText, wait = null }) {
  if (!wait || !wait.waiting) return h('p', { className: 'plan-card-badge', role: 'status' }, statusText);
  return h(
    Fragment,
    null,
    h(
      'p',
      { className: 'plan-card-badge is-waiting', role: 'status' },
      h('span', { className: 'plan-card-wait' }, wait.text),
      ' ',
      h('span', { className: 'plan-card-since' }, wait.since),
    ),
    h('p', { className: 'plan-card-note plan-card-cron-delay' }, t('cron.delay')),
  );
}

export default memo(StepStatusBadge);

// Timeline of a signed plan (block 3 of the signed-plan flow): the escrows on a minute axis, and the phases in which
// the Homeowner gets tranches back. Renders nothing for a plan that is not valid.
import { t } from '../copy/en.js';
import { planTimeline } from '../logic/signed-plan-timeline.js';
import { validateSignedPlan } from '../logic/signed-plan.js';
import { formatBaseUnits } from '../logic/signed-plan-banner.js';
import { PLAN_CAP_BASE_UNITS } from '../logic/plan-builder.js';
import Icon from './Icon.jsx';
import '../signed-plan-timeline.css';

const STATE_ICON = Object.freeze({ planned: 'clock', done: 'check', late: 'undo', now: 'bolt' });
const STATE_KEY = Object.freeze({
  planned: 'signed.timeline.state.planned',
  done: 'signed.timeline.state.done',
  late: 'signed.timeline.state.late',
  now: 'signed.timeline.state.now',
});
const BEFORE_ICON = Object.freeze({ sign: 'pending', lock: 'lock' });

/** Position of a minute on the axis, in per cent of its width. */
const at = (minute, end) => `${(minute / end) * 100}%`;

/**
 * Props: { plan, decimals, symbol, statuses = null } (statuses: one status per escrow, in ladder order, or null).
 * The axis is wider than a phone screen on purpose: it scrolls sideways in its own frame.
 */
export default function SignedPlanTimeline({ plan, decimals, symbol, statuses = null }) {
  if (!plan || !validateSignedPlan(plan, { decimals, capBaseUnits: PLAN_CAP_BASE_UNITS }).ok) return null;
  const view = planTimeline(plan, decimals, { statuses });
  if (!view) return null;
  const { before, axis } = view;
  const end = axis.endMinute || 1;

  return (
    <section className="signed-timeline" aria-labelledby="signed-timeline-title">
      <h2 id="signed-timeline-title" className="signed-timeline-title">{t('signed.timeline.title')}</h2>
      <p className="signed-timeline-intro">{t('signed.timeline.intro')}</p>

      <h3 className="signed-timeline-subtitle">{t('signed.timeline.before')}</h3>
      <ol className="signed-timeline-before">
        {before.map((item) => (
          <li key={item.id} className="signed-timeline-before-item">
            <Icon name={BEFORE_ICON[item.kind]} size={16} />
            <span>{item.label}</span>
          </li>
        ))}
      </ol>

      <h3 className="signed-timeline-subtitle">{t('signed.timeline.axis')}</h3>
      <div className="signed-timeline-scroll">
        <div className="signed-timeline-axis">
          <span className="signed-timeline-rail" aria-hidden="true" />
          {axis.segments.map((s) => (
            <span
              key={`${s.fromMinute}-${s.toMinute}-${s.label}`}
              className={`signed-timeline-segment${s.lostPercent > 0 ? ' is-lost' : ' is-paid'}`}
              style={{ left: at(s.fromMinute, end), width: `${((s.toMinute - s.fromMinute) / end) * 100}%` }}
              aria-hidden="true"
            />
          ))}
          {axis.points.map((p) => (
            <span
              key={p.id}
              className={`signed-timeline-point is-${p.state}`}
              style={{ left: at(p.minute, end) }}
              title={`${p.label}: ${p.minute} min`}
              aria-hidden="true"
            >
              <Icon name={STATE_ICON[p.state]} size={14} />
            </span>
          ))}
        </div>
      </div>

      <ul className="signed-timeline-points">
        {axis.points.map((p) => (
          <li key={p.id} className={`signed-timeline-point-item is-${p.state}`}>
            <Icon name={STATE_ICON[p.state]} size={14} />
            <span>
              {t('signed.timeline.point', {
                label: p.label,
                minute: p.minute,
                amount: formatBaseUnits(p.amountBaseUnits, decimals),
                symbol,
                state: t(STATE_KEY[p.state]),
              })}
            </span>
          </li>
        ))}
      </ul>

      <h3 className="signed-timeline-subtitle">{t('signed.timeline.segments')}</h3>
      <ul className="signed-timeline-segments">
        {axis.segments.map((s) => (
          <li key={`${s.fromMinute}-${s.toMinute}-${s.label}`} className="signed-timeline-segment-item">
            <span className="signed-timeline-range">{t('signed.timeline.range', { from: s.fromMinute, to: s.toMinute })}</span>
            <span>{s.label}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

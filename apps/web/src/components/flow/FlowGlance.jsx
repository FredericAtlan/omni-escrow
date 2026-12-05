// "Your plan at a glance" panel of the signed-plan flow: a compact timeline, the funds of each wallet as ✔ or ✗, and the
// next step. Stateless; the parent passes the plan, the funds report and the next step. Copy: copy/signed/flowglance.js.
import { t } from '../../copy/en.js';
import { planTimeline } from '../../logic/signed-plan-timeline.js';
import { formatBaseUnits } from '../../logic/signed-plan-banner.js';
import Icon from '../Icon.jsx';
import '../../flow-glance.css';

const STATE_ICON = Object.freeze({ planned: 'clock', done: 'check', late: 'undo', now: 'bolt' });
const STATE_KEY = Object.freeze({
  planned: 'signed.flowglance.state.planned',
  done: 'signed.flowglance.state.done',
  late: 'signed.flowglance.state.late',
  now: 'signed.flowglance.state.now',
});
const FUND_ICON = Object.freeze({ ok: 'check', none: 'check', missing: 'cross', unknown: 'help' });
const FUND_KEY = Object.freeze({
  ok: 'signed.flowglance.fund.ok',
  none: 'signed.flowglance.fund.none',
  missing: 'signed.flowglance.fund.missing',
  unknown: 'signed.flowglance.fund.unknown',
});
const ROLE_KEY = Object.freeze({
  homeowner: 'signed.flowglance.role.homeowner',
  trade: 'signed.flowglance.role.trade',
  approver: 'signed.flowglance.role.approver',
});

/** Position of a minute on the track, in per cent of its width. */
const at = (minute, end) => `${(minute / end) * 100}%`;

/**
 * Props: { plan, decimals, symbol, report = null, next = null, statuses = null }.
 * report: the result of fundsReport (logic/signed-plan-funds.js), or null. next: { key, params } of the next step, or null.
 * statuses: one status per escrow in ladder order, or null (see planTimeline).
 */
export default function FlowGlance({ plan, decimals, symbol, report = null, next = null, statuses = null }) {
  const view = plan ? planTimeline(plan, decimals, { statuses }) : null;
  const rows = report?.rows ?? [];
  const end = view?.axis.endMinute || 1;

  return (
    <section className="signed-glance" aria-labelledby="signed-glance-title">
      <h2 id="signed-glance-title" className="signed-glance-title">{t('signed.flowglance.title')}</h2>

      <div className="signed-glance-block">
        <h3 className="signed-glance-subtitle">{t('signed.flowglance.timeline')}</h3>
        {view ? (
          <>
            <div className="signed-glance-track" aria-hidden="true">
              <span className="signed-glance-rail" />
              {view.axis.segments.map((s) => (
                <span
                  key={`${s.fromMinute}-${s.toMinute}`}
                  className={`signed-glance-segment${s.lostPercent > 0 ? ' is-lost' : ' is-paid'}`}
                  style={{ left: at(s.fromMinute, end), width: `${((s.toMinute - s.fromMinute) / end) * 100}%` }}
                />
              ))}
              {view.axis.points.map((p) => (
                <span
                  key={p.id}
                  className={`signed-glance-marker is-${p.state}`}
                  style={{ left: at(p.minute, end) }}
                >
                  <Icon name={STATE_ICON[p.state]} size={12} />
                </span>
              ))}
            </div>
            <p className="signed-glance-axis">
              <span>{t('signed.flowglance.axis')}</span>
              <span className="signed-glance-axis-end">0 … {view.axis.endMinute}</span>
            </p>
            <ol className="signed-glance-points">
              {view.axis.points.map((p) => (
                <li key={p.id} className={`signed-glance-point is-${p.state}`}>
                  <Icon name={STATE_ICON[p.state]} size={14} />
                  <span>
                    {t('signed.flowglance.point', {
                      label: p.label,
                      minute: p.minute,
                      amount: formatBaseUnits(p.amountBaseUnits, decimals),
                      symbol,
                    })}
                    {' · '}
                    {t(STATE_KEY[p.state])}
                  </span>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="signed-glance-empty">{t('signed.flowglance.empty')}</p>
        )}
      </div>

      {rows.length > 0 && (
        <div className="signed-glance-block">
          <h3 className="signed-glance-subtitle">{t('signed.flowglance.funds')}</h3>
          <ul className="signed-glance-funds">
            {rows.map((row) => (
              <li key={row.role} className={`signed-glance-fund is-${row.state}`}>
                <Icon name={FUND_ICON[row.state]} size={14} />
                <span className="signed-glance-role">{t(ROLE_KEY[row.role])}</span>
                <span>{t(FUND_KEY[row.state])}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {next && (
        <div className="signed-glance-block signed-glance-next">
          <h3 className="signed-glance-subtitle">{t('signed.flowglance.next')}</h3>
          <p>{t(next.key, next.params ?? {})}</p>
        </div>
      )}
    </section>
  );
}

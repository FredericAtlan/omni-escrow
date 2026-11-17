import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t } from '../copy/en.js';
import { layoutTimeline } from '../logic/plan-timeline.js';

/** Width used before the track is measured (px). */
const DEFAULT_WIDTH_PX = 960;

/**
 * Building timeline with the time cursor: one thin row per escrow (a step re-locked for another trade has two), its
 * short label on the left, every event a point whose title says '<step> · <event> · minute N' (week N in Simulate).
 * Real run (`real`, logic/plan.js planRealTimeline): the scale of the real run in minutes, a deadline after the end of
 * the run is a single 'later →' mark at the end of its row. Positions come from logic/plan-timeline.js layoutTimeline
 * (pure, in px of the measured track). The needle (moved with transform: translateX) sits under the points; it is
 * moved by the replay controls shared with every scenario (components/ReplayControls.jsx).
 */
function PlanTimeline({ plan, escrows, progress, nowWeek, real = null, nowMinute = 0 }) {
  const scaleRef = useRef(null);
  const [widthPx, setWidthPx] = useState(DEFAULT_WIDTH_PX);
  useLayoutEffect(() => {
    const el = scaleRef.current;
    if (!el) return undefined;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidthPx(w);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const mode = real ? 'real' : 'sim';
  const layout = useMemo(() => layoutTimeline({ plan, escrows, widthPx, mode }), [plan, escrows, widthPx, mode]);
  const nowText = real ? t('plan.timeline.nowMinute', { n: Math.floor(nowMinute) }) : t('plan.timeline.now', { n: Math.floor(nowWeek) });
  return (
    <section className="plan-timeline" aria-label={t(real ? 'plan.timeline.realAria' : 'plan.timeline.aria')}>
      {real && <p className="plan-timeline-caption">{real.caption}</p>}
      <div className="plan-timeline-track">
        <ol className="plan-timeline-rows" aria-label={t('plan.timeline.rowsAria')}>
          {layout.rows.map((row) => (
            <li key={row.escrowId} className="plan-timeline-row">
              <span className="plan-timeline-label" title={row.shortLabel}>{row.shortLabel}</span>
              <div className="plan-timeline-lane">
                <ol className="plan-timeline-events" aria-hidden="true">
                  {row.points.map((p, i) => (
                    <li
                      key={`${p.kind}-${i}`}
                      className={`plan-dot is-${p.kind}${p.nudged ? ' is-nudged' : ''}`}
                      title={p.title}
                      style={{ left: `${p.xPx}px` }}
                    />
                  ))}
                </ol>
                {row.later && (
                  <span className="plan-timeline-later is-offscale" title={row.later.title} style={{ left: `${row.later.xPx}px` }}>
                    {t('plan.timeline.later')}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ol>
        <div className="plan-timeline-axis" aria-hidden="true">
          <span className="plan-timeline-label" />
          <div className="plan-timeline-scale" ref={scaleRef}>
            <ol className="plan-timeline-ticks">
              {layout.ticks.map((tk) => (
                <li key={`${tk.xPx}-${tk.label}`} className={`is-${tk.align}`} style={{ left: `${tk.xPx}px` }}>{tk.label}</li>
              ))}
            </ol>
          </div>
        </div>
        <div className="plan-timeline-overlay" style={{ width: `${layout.axisPx}px` }} aria-hidden="true">
          <div className="plan-timeline-cursor" style={{ transform: `translateX(${progress * 100}%)` }}>
            <span className="plan-timeline-needle" />
          </div>
        </div>
      </div>
      <p className="plan-now" aria-live="polite">{nowText}</p>
    </section>
  );
}

export default memo(PlanTimeline);

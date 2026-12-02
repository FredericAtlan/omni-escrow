// Layout of the plan timeline in pixels, without any DOM: one row per escrow (a step re-locked for another trade has
// two rows), every event a point with its title, deadlines inside the run as points, deadlines after the end of the
// run as a single 'later →' mark at the end of the row, and the axis graduations. components/PlanTimeline.jsx renders
// it; tests/cockpit-plan-timeline-spacing.test.mjs measures it.
import { compressedTimeline, realRunWindow, stepIndexes, TIMELINE_EVENTS, WEEK_SEC } from './plan.js';
import { hasCopy, t } from '../copy/en.js';

/** Smallest gap between two points of one row (px): closer points are moved apart along the row. */
export const MIN_POINT_GAP_PX = 12;
/** Room kept at the end of a row for the 'later →' mark (px), so that it never sits on an event. */
export const LATER_GUTTER_PX = 56;
/** Smallest room between two graduations (px). */
export const MIN_TICK_GAP_PX = 56;
/** Longest short label of a row (characters) for a visitor's own step label. */
export const SHORT_LABEL_MAX = 12;

const finite = (v) => Number.isFinite(v);

function stepLabel(step) {
  if (!step) return t('event.unknown');
  return step.label ?? t(step.labelKey);
}

function shortLabelOf(step, record) {
  let base;
  if (step && hasCopy(`plan.timeline.short.${step.key}`) && !step.label) base = t(`plan.timeline.short.${step.key}`);
  else {
    const full = stepLabel(step);
    base = full.length > SHORT_LABEL_MAX ? `${full.slice(0, SHORT_LABEL_MAX - 1)}…` : full;
  }
  return record?.replaces ? t('plan.timeline.shortRelock', { label: base }) : base;
}

function eventWord(kind) {
  return hasCopy(`plan.timeline.ev.${kind}`) ? t(`plan.timeline.ev.${kind}`) : t('event.unknown');
}

/** Moves the points of one row apart: at least `gap` px between neighbours, all inside [0, max]. */
export function spreadPoints(xs, gap, max) {
  const out = [...xs];
  for (let i = 1; i < out.length; i += 1) out[i] = Math.max(out[i], out[i - 1] + gap);
  if (out.length) out[out.length - 1] = Math.min(out[out.length - 1], max);
  for (let i = out.length - 2; i >= 0; i -= 1) out[i] = Math.min(out[i], out[i + 1] - gap);
  if (out.length && out[0] < 0) {
    out[0] = 0;
    for (let i = 1; i < out.length; i += 1) out[i] = Math.max(out[i], out[i - 1] + gap);
  }
  return out;
}

function buildTicks(start, end, axisPx, unitSec, labelKey) {
  const span = Math.max(1, end - start);
  const total = span / unitSec;
  const maxTicks = Math.max(2, Math.floor(axisPx / MIN_TICK_GAP_PX) + 1);
  const every = Math.max(1, Math.ceil(total / (maxTicks - 1)));
  const values = [];
  for (let v = 0; v <= total + 1e-9; v += every) values.push(v);
  const xOf = (v) => Math.min(axisPx, (v * unitSec * axisPx) / span);
  const lastValue = Math.max(1, Math.round(total));
  if (values.at(-1) < total - 1e-9) {
    // A tick too close to the end, or one that would read the same as the end label once rounded ('1 min' twice).
    while (values.length > 1 && (axisPx - xOf(values.at(-1)) < MIN_TICK_GAP_PX || values.at(-1) >= lastValue)) values.pop();
    values.push(null);
  }
  return values.map((v, i) => Object.freeze({
    xPx: v === null ? axisPx : xOf(v),
    label: t(labelKey, { n: v === null ? lastValue : v }),
    align: i === 0 ? 'start' : (i === values.length - 1 ? 'end' : 'middle'),
  }));
}

/**
 * Pixel layout of a plan timeline.
 * @param {{ plan: object, escrows: Array<object|null>, widthPx: number, mode?: 'real'|'sim' }} input records of
 *   planEscrows (complete run), the width of the rows' track in px, the scale ('real': minutes of the run, from the
 *   first lock to the last closing event; 'sim': weeks, up to the last deadline)
 * @returns {{ start: number|null, end: number|null, axisPx: number, rows: Array<{ escrowId, shortLabel, stepKey,
 *   points: Array<{ xPx, title, kind, at, nudged }>, later: { xPx, title }|null }>, ticks: Array<{ xPx, label, align }> }}
 */
export function layoutTimeline({ plan, escrows, widthPx, mode = 'real' }) {
  const width = Math.max(1, Number(widthPx) || 1);
  const list = Array.isArray(escrows) ? escrows : [];
  const indexes = stepIndexes(plan, list);
  const records = list.map((e, i) => ({ e, step: plan?.steps?.[indexes[i]] ?? null }))
    .filter(({ e, step }) => e && step && (e.events?.length || finite(e.lockedAt)));
  let start = null;
  let end = null;
  if (mode === 'real') {
    const win = realRunWindow(records.map(({ e }) => e));
    if (win) ({ startTs: start, endTs: end } = win);
  } else {
    const tl = compressedTimeline(plan, list);
    ({ start, end } = tl);
  }
  if (start === null || end === null) return Object.freeze({ start: null, end: null, axisPx: width, rows: Object.freeze([]), ticks: Object.freeze([]) });
  const span = Math.max(1, end - start);
  const hasLater = records.some(({ e }) => finite(Number(e.deadline)) && Number(e.deadline) > end);
  const axisPx = hasLater ? Math.max(1, width - LATER_GUTTER_PX) : width;
  const unitSec = mode === 'real' ? 60 : WEEK_SEC;
  const pointKey = mode === 'real' ? 'plan.timeline.point' : 'plan.timeline.pointWeek';
  const unitOf = (ts) => Math.max(0, Math.round((ts - start) / unitSec));
  const rawX = (ts) => Math.min(axisPx, Math.max(0, ((ts - start) / span) * axisPx));

  const rows = records.map(({ e, step }) => {
    const label = stepLabel(step);
    const items = (e.events ?? []).filter((ev) => finite(ev?.timestamp))
      .map((ev, i) => ({ kind: ev.name, at: ev.timestamp, i }));
    const deadline = Number(e.deadline);
    let later = null;
    if (finite(deadline) && deadline > 0) {
      if (deadline > end) {
        later = Object.freeze({ xPx: width, title: t(pointKey, { step: label, event: eventWord('deadline'), n: unitOf(deadline) }) });
      } else if (deadline >= start) items.push({ kind: 'deadline', at: deadline, i: items.length });
    }
    items.sort((a, b) => (a.at - b.at) || (TIMELINE_EVENTS.indexOf(a.kind) - TIMELINE_EVENTS.indexOf(b.kind)) || (a.i - b.i));
    const raw = items.map((p) => rawX(p.at));
    const xs = spreadPoints(raw, MIN_POINT_GAP_PX, axisPx);
    const points = items.map((p, k) => Object.freeze({
      xPx: xs[k],
      kind: p.kind,
      at: p.at,
      nudged: Math.abs(xs[k] - raw[k]) > 0.5,
      title: t(pointKey, { step: label, event: eventWord(p.kind), n: unitOf(p.at) }),
    }));
    return Object.freeze({
      escrowId: e.escrowId, stepKey: step.key, shortLabel: shortLabelOf(step, e), points: Object.freeze(points), later,
    });
  });
  const ticks = buildTicks(start, end, axisPx, unitSec, mode === 'real' ? 'plan.timeline.minute' : 'plan.timeline.week');
  return Object.freeze({ start, end, axisPx, rows: Object.freeze(rows), ticks: Object.freeze(ticks) });
}

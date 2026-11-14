import { Fragment } from 'react';
import { t } from '../copy/en.js';
import { measuredLine, measuredParts } from '../logic/loop-metrics.js';

// Measured figures written by `node scripts/loop-metrics.mjs --app`. A glob, not an import: the file may be absent
// (nothing measured yet), and the cockpit then shows nothing.
const FOUND = import.meta.glob('../data/loop-metrics.json', { eager: true, import: 'default' });
export const LOOP_METRICS = Object.values(FOUND)[0] ?? null;

/** Bold key words of a copy text (between double asterisks), as in the help. */
function emphasized(text) {
  return text.split('**').map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part));
}

/** Home page: one line under the hero figures. Nothing when nothing is measured. */
export function MeasuredHero({ data = LOOP_METRICS }) {
  const m = measuredParts(data);
  if (!m) return null;
  return (
    <p className="lp-measured" aria-label={measuredLine(data)}>
      <span className="lp-measured-lead">{m.lead}</span>{' '}
      {m.parts.map((p, i) => (
        <Fragment key={p.key}>
          {i > 0 && <span className="lp-measured-sep" aria-hidden="true"> · </span>}
          <span className={`lp-measured-part is-${p.key}`}>{p.text}</span>
        </Fragment>
      ))}
    </p>
  );
}

/** Help, technology section: the same figures, with the p90, the date and why it takes minutes. */
export function MeasuredHelp({ data = LOOP_METRICS }) {
  const m = measuredParts(data);
  if (!m) return null;
  const extra = [m.p90 && t('metrics.help.p90', { time: m.p90 }), m.minutes && t('metrics.help.minutes'), m.date && t('metrics.help.date', { date: m.date })].filter(Boolean);
  return <p className="help-measured">{emphasized(t('metrics.help', { line: measuredLine(data) }))}{extra.length ? ` ${extra.join(' ')}` : ''}</p>;
}

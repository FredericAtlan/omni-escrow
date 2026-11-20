import { t } from '../copy/en.js';

// Measured loop figures shown on the home page and in the help (data/loop-metrics.json, written by
// `node scripts/loop-metrics.mjs --app` from on-chain block timestamps). Numbers and a date only.

const whole = (x) => (Number.isInteger(x) && x >= 0 ? x : null);
const finite = (x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
const oneDecimal = (x) => String(Math.round(x * 10) / 10);

/** A duration in seconds as people read it: '45 s' under a minute, '1.6 min' beyond. */
export function formatDuration(seconds) {
  const s = finite(seconds);
  if (s === null) return null;
  return s < 60 ? `${Math.round(s)} s` : `${oneDecimal(s / 60)} min`;
}

/**
 * Parts of the measured line, or null when there is nothing measured (file absent, empty or malformed): the
 * cockpit then shows nothing. Each part is left out when its count is zero.
 */
export function measuredParts(data) {
  if (!data || typeof data !== 'object') return null;
  const escrows = whole(data.escrows);
  const parts = [];
  const median = formatDuration(data.release?.median);
  const p90 = formatDuration(data.release?.p90);
  if (whole(data.release?.n) && median) parts.push({ key: 'release', text: t('metrics.release', { time: median, n: data.release.n }) });
  const cron = whole(data.refunds?.cron);
  const total = whole(data.refunds?.total);
  if (total && cron !== null && cron <= total) parts.push({ key: 'refunds', text: t('metrics.refunds', { cron, total }) });
  const rejected = whole(data.forged?.rejected);
  const attempts = whole(data.forged?.attempts);
  if (attempts && rejected !== null && rejected <= attempts) parts.push({ key: 'forged', text: t('metrics.forged', { rejected, attempts }) });
  if (!escrows || !parts.length) return null;
  const date = typeof data.generatedAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(data.generatedAt) ? data.generatedAt.slice(0, 10) : null;
  const hasRelease = Boolean(whole(data.release?.n) && median);
  return { lead: t('metrics.lead', { n: escrows }), parts, p90: hasRelease ? p90 : null, minutes: hasRelease && data.release.median >= 60, date };
}

/** The whole line as one sentence (help, accessible label). */
export function measuredLine(data) {
  const m = measuredParts(data);
  return m ? `${m.lead} ${m.parts.map((p) => p.text).join(' · ')}` : null;
}

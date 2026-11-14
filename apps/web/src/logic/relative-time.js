// Relative time formatting ('2 min ago') from an injected clock (nowMs): pure module, English copy keys.
import { t } from '../copy/en.js';

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

/**
 * @param {number} timestampSec Unix timestamp in seconds (block or event)
 * @param {number} nowMs reference time in milliseconds (Date.now() or a test clock)
 * @returns {string} 'just now', '45 s ago', '2 min ago', '3 h ago', '2 d ago', or 'in …' when in the future
 */
export function formatRelative(timestampSec, nowMs) {
  const ts = Number(timestampSec);
  const now = Number(nowMs);
  if (!Number.isFinite(ts) || ts <= 0 || !Number.isFinite(now)) return t('common.none');
  const diff = Math.round(now / 1000 - ts);
  const abs = Math.abs(diff);
  if (abs < 10) return t('time.justNow');
  let text;
  if (abs < MINUTE) text = `${abs} s`;
  else if (abs < HOUR) text = `${Math.floor(abs / MINUTE)} min`;
  else if (abs < DAY) text = `${Math.floor(abs / HOUR)} h`;
  else text = `${Math.floor(abs / DAY)} ${t('time.unit.day')}`;
  return diff > 0 ? t('time.ago', { n: text }) : t('time.in', { n: text });
}

/** Absolute UTC date (tooltip): 'YYYY-MM-DD HH:MM:SS UTC'. */
export function formatAbsoluteUtc(timestampSec) {
  const ts = Number(timestampSec);
  if (!Number.isFinite(ts) || ts <= 0) return t('common.none');
  return `${new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

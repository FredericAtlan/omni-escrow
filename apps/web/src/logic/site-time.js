// Time said in the language of the building site, under a wait of the 'Your wallet' panel: instead of a raw duration,
// what a trade or a homeowner would otherwise wait (a cheque, a transfer, a reminder), next to what we measured on our
// own runs (data/loop-metrics.json, Sepolia block timestamps). Pure module, importable by node --test.
import { t } from '../copy/en.js';
import { formatDuration } from './loop-metrics.js';

/** Which money a wait is about, from the wait note of the script: the trade's payment or the homeowner's refund. */
const KIND_BY_WAIT = Object.freeze({
  'wallet.wait.release': 'release',
  'wallet.wait.race': 'release',
  'wallet.wait.refund': 'refund',
  'wallet.wait.forgedRefund': 'refund',
  'wallet.wait.many': 'refund',
  'wallet.wait.catchup': 'refund',
  'wallet.wait.expire': 'refund',
});

export const siteTimeKind = (waitKey) => KIND_BY_WAIT[waitKey] ?? null;

const whole = (x) => (Number.isInteger(x) && x > 0 ? x : null);

/**
 * The sentence under a wait, or null when the wait is about neither money or nothing measured backs it (nothing is
 * claimed without a measure).
 * @param {string} waitKey wait note of the script (logic/wallet-scripts.js waitKey, or 'wallet.wait.expire')
 * @param {object|null} data measured figures (data/loop-metrics.json)
 */
export function siteTimeLine(waitKey, data) {
  const kind = siteTimeKind(waitKey);
  if (kind === 'release') {
    const n = whole(data?.release?.n);
    const median = formatDuration(data?.release?.median);
    if (!n || !median) return null;
    const p90 = formatDuration(data?.release?.p90);
    return t(p90 ? 'site.time.release.p90' : 'site.time.release', { time: median, n, p90 });
  }
  if (kind === 'refund') {
    const cron = whole(data?.refunds?.cron);
    const total = whole(data?.refunds?.total);
    if (!cron || !total || cron > total) return null;
    return t('site.time.refund', { cron, total });
  }
  return null;
}

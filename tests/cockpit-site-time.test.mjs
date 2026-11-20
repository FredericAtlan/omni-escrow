// Time said in the language of the building site under the waits of 'Your wallet' (logic/site-time.js): measured
// figures only, nothing claimed without a measure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { siteTimeKind, siteTimeLine } from '../apps/web/src/logic/site-time.js';
import { read } from './cockpit-scenario-helpers.mjs';

const DATA = JSON.parse(readFileSync(new URL('../apps/web/src/data/loop-metrics.json', import.meta.url), 'utf8'));

test('a payment wait compares a cheque with the measured median; a refund wait says nobody has to act', () => {
  const pay = siteTimeLine('wallet.wait.release', DATA);
  assert.match(pay, /cheque or a bank transfer/);
  assert.match(pay, new RegExp(`about ${DATA.release.median} s after the approval`));
  assert.match(pay, new RegExp(`median of ${DATA.release.n} measured payments`));
  const back = siteTimeLine('wallet.wait.refund', DATA);
  assert.match(back, /No reminder to send/);
  assert.match(back, new RegExp(`${DATA.refunds.cron} of our ${DATA.refunds.total} refunds`));
  assert.equal(siteTimeKind('wallet.wait.race'), 'release');
  assert.equal(siteTimeKind('wallet.wait.many'), 'refund');
  assert.equal(siteTimeKind('wallet.wait.manualRefund'), null, 'S5: the visitor refunds, no promise of the CRON');
});

test('nothing measured, nothing said', () => {
  assert.equal(siteTimeLine('wallet.wait.release', null), null);
  assert.equal(siteTimeLine('wallet.wait.release', { release: { n: 0, median: 12 } }), null);
  assert.equal(siteTimeLine('wallet.wait.refund', { refunds: { cron: 5, total: 3 } }), null);
  assert.equal(siteTimeLine('wallet.wait.extended', DATA), null);
  assert.doesNotMatch(siteTimeLine('wallet.wait.release', { release: { n: 3, median: 90 } }), /9 out of 10/);
});

test('the panel shows the line under the wait clock', () => {
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /siteTimeLine\(/);
  assert.match(panel, /wallet-site-time/);
});

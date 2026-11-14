import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoPane, nextStepKey, walletNeedsYou } from '../apps/web/src/logic/compact-pane.js';
import { COPY, t } from '../apps/web/src/copy/en.js';

test('compact panes: an action to take opens Wallet, a wait brings back Graph', () => {
  assert.equal(walletNeedsYou({ step: 'approve', closed: false, busy: null }), true);
  assert.equal(walletNeedsYou({ step: 'connect', closed: false, busy: null }), true);
  assert.equal(walletNeedsYou({ step: 'release', closed: false, busy: null }), false, 'Reactive acts');
  assert.equal(walletNeedsYou({ step: 'watch', closed: false, busy: null }), false);
  assert.equal(walletNeedsYou({ step: 'lock', closed: false, busy: 'mining' }), false, 'transaction being mined');
  assert.equal(walletNeedsYou({ step: 'lock', closed: true, busy: null }), false, 'end of the run');
  assert.equal(autoPane({ step: 'approve', closed: false }, { step: 'lock', closed: false, busy: null }), 'wallet');
  assert.equal(autoPane({ step: 'submit', closed: false }, { step: 'release', closed: false, busy: null }), 'graph');
  assert.equal(autoPane({ step: 'watch', closed: false }, { step: 'watch', closed: true, busy: null }), 'graph');
  assert.equal(autoPane({ step: 'lock', closed: false }, { step: 'lock', closed: false, busy: null }), null, 'manual choice kept');
});

test('"Next in your wallet" banner and "!" badge: texts present', () => {
  for (const s of ['connect', 'switch', 'approve', 'lock', 'sign', 'submit']) assert.ok(COPY[nextStepKey(s)], s);
  assert.equal(t('pane.next', { step: 'Approve 1 USDC' }), 'Next in your wallet: Approve 1 USDC');
  const screen = readFileSync(new URL('../apps/web/src/components/ScenarioScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /className="pane-badge"/);
  assert.match(screen, /className="pane-next"/);
});

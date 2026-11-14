import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoPane, nextStepKey, walletHereNode, walletNeedsYou, withHere } from '../apps/web/src/logic/compact-pane.js';
import { initialNodes } from '../apps/web/src/logic/graph-model.js';
import { WALLET_ACTIONS, WAIT_ACTIONS } from '../apps/web/src/logic/wallet-scripts.js';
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

test('Your wallet: the turning halo sits on the node where the visitor\'s next action lands', () => {
  const at = (step, extra = {}) => walletHereNode({ step, closed: false, busy: null, ...extra });
  assert.equal(at('approve'), 'dao');
  assert.equal(at('lock'), 'dao');
  assert.equal(at('lock', { busy: 'mining' }), 'dao', 'stays while the transaction is mined');
  assert.equal(at('submit'), 'verifier');
  assert.equal(at('forge'), 'verifier');
  assert.equal(at('claim'), 'escrow');
  assert.equal(at('topup'), 'reactive');
  assert.equal(at('connect'), null, 'not connected yet: no node');
  assert.equal(at('lock', { closed: true }), null, 'run over');
  for (const wait of WAIT_ACTIONS) assert.equal(at(wait), null, `${wait}: the graph's own halo stays`);
  const ids = new Set(initialNodes().map((n) => n.id));
  for (const action of Object.values(WALLET_ACTIONS)) {
    const node = at(action);
    if (node !== null) assert.ok(ids.has(node), `${action} → ${node} is a graph node`);
    else assert.ok(WAIT_ACTIONS.includes(action), `${action} has a node`);
  }
});

test('withHere moves the halo and keeps the references of unchanged nodes', () => {
  const nodes = initialNodes();
  assert.equal(withHere(nodes, null), nodes);
  const moved = withHere(nodes, 'verifier');
  assert.deepEqual(moved.filter((n) => n.data.here).map((n) => n.id), ['verifier']);
  assert.equal(moved.find((n) => n.id === 'dao'), nodes.find((n) => n.id === 'dao'));
  const again = withHere(moved, 'dao');
  assert.deepEqual(again.filter((n) => n.data.here).map((n) => n.id), ['dao']);
  assert.equal(again.find((n) => n.id === 'escrow'), moved.find((n) => n.id === 'escrow'));
});

test('steps panel: the current row carries the same turning halo as the graph', () => {
  const css = readFileSync(new URL('../apps/web/src/graph-obsidian.css', import.meta.url), 'utf8');
  assert.match(css, /\.graph \.node-halo, \.step-row \.step-halo \{/);
  assert.match(css, /\.graph \.node-halo::before, \.step-row \.step-halo::before \{[^}]*animation: node-halo-turn/);
  const jsx = readFileSync(new URL('../apps/web/src/components/StepsLevel.jsx', import.meta.url), 'utf8');
  assert.match(jsx, /marks\[i\] === 'current' && <span className="step-halo" aria-hidden="true" \/>/);
});

// Navigation between scenarios (video, demo): home page order, ← → Escape keys, "next" banner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { NAV_ORDER, navAction, neighbours } from '../apps/web/src/logic/scenario-nav.js';
import { SCENARIOS } from '../apps/web/src/logic/scenarios.js';
import { t } from '../apps/web/src/copy/en.js';

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const key = (k, extra = {}) => ({ key: k, target: { tagName: 'BODY' }, ...extra });

test('navigation: the order follows the three home page sections and covers the whole catalog', () => {
  assert.deepEqual(NAV_ORDER, ['S1', 'S2', 'S4', 'S5', 'E3', 'S3', 'E6', 'E2', 'E1', 'E4', 'E5']);
  assert.deepEqual([...NAV_ORDER].sort(), SCENARIOS.map((s) => s.id).sort());
  assert.deepEqual(neighbours('S1'), { index: 1, total: 11, prev: null, next: 'S2' });
  assert.deepEqual(neighbours('E3'), { index: 5, total: 11, prev: 'S5', next: 'S3' });
  assert.deepEqual(neighbours('E5'), { index: 11, total: 11, prev: 'E4', next: null });
  assert.deepEqual(neighbours('X9'), { index: 0, total: 11, prev: null, next: null });
});

test('navigation: ← → Escape keys, never with a modifier, in a field, an open dialog or an already handled key', () => {
  assert.equal(navAction(key('ArrowLeft')), 'prev');
  assert.equal(navAction(key('ArrowRight')), 'next');
  assert.equal(navAction(key('Escape')), 'home');
  assert.equal(navAction(key('Enter')), null);
  assert.equal(navAction(key('ArrowRight', { metaKey: true })), null);
  assert.equal(navAction(key('ArrowRight', { shiftKey: true })), null);
  assert.equal(navAction(key('ArrowRight', { target: { tagName: 'input' } })), null);
  assert.equal(navAction(key('ArrowRight', { target: { tagName: 'DIV', isContentEditable: true } })), null);
  assert.equal(navAction(key('Escape', { defaultPrevented: true })), null);
  assert.equal(navAction(key('Escape'), { dialogOpen: true }), null);
});

test('navigation: wired on the scenario screen (outside the guided tour), the banner offers the next one, the help lists the keys', () => {
  const screen = read('apps/web/src/components/ScenarioScreen.jsx');
  assert.match(screen, /\{!inTour && onNavigate && <ScenarioNav id=\{scenario\.id\} onGo=\{onNavigate\} onHome=\{onBack\} \/>\}/);
  assert.match(screen, /next=\{!inTour && onNavigate \? nextScenario : null\} onNext=\{onNavigate\}/);
  assert.match(read('apps/web/src/App.jsx'), /onNavigate=\{navigate\}/);
  assert.match(read('apps/web/src/App.jsx'), /go\(scenarioRoute\(id, here && here !== 'wallet' \? here : mode\)\)/);
  assert.match(read('apps/web/src/components/HelpButton.jsx'), /t\('help\.keys'\)/);
  assert.match(t('help.keys'), /←.*→.*Escape/);
  assert.equal(t('result.next', { id: 'S2', name: 'x' }), 'Next: S2 · x');
  // Screen fade: opacity only (the fixed phone bars do not move), stopped when reduced motion is requested.
  const css = read('apps/web/src/styles.css');
  assert.match(css, /@keyframes oe-screen-in \{ from \{ opacity: 0; \} to \{ opacity: 1; \} \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.cockpit, \.home \{ animation: none; \} \}/);
});

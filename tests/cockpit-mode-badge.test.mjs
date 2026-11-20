// LIVE / REPLAY badge of the data mode (logic/mode-badge.js, components/ModeSwitch.jsx): one badge per mode, its text
// in copy/en.js, its colours from the :root tokens only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { modeBadge } from '../apps/web/src/logic/mode-badge.js';
import { COPY } from '../apps/web/src/copy/en.js';
import { read } from './cockpit-scenario-helpers.mjs';

test('Your wallet reads LIVE, Real run REPLAY, Simulate SIMULATED; unknown mode: no badge', () => {
  assert.equal(COPY[modeBadge('wallet').labelKey], 'LIVE');
  assert.equal(COPY[modeBadge('live').labelKey], 'REPLAY');
  assert.equal(COPY[modeBadge('simulate').labelKey], 'SIMULATED');
  for (const m of ['wallet', 'live', 'simulate']) assert.ok(COPY[modeBadge(m).hintKey], m);
  assert.equal(modeBadge('prove'), null);
  assert.equal(modeBadge(undefined), null);
});

test('the badge sits next to the radio group, coloured by :root tokens only', () => {
  const sw = read('apps', 'web', 'src', 'components', 'ModeSwitch.jsx');
  assert.match(sw, /<ModeBadge mode=\{mode\} \/>/);
  const css = read('apps', 'web', 'src', 'styles.css');
  const rules = css.match(/\.mode-badge[^{]*\{[^}]*\}/g) ?? [];
  assert.ok(rules.length >= 4);
  for (const r of rules) assert.doesNotMatch(r, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, r);
  for (const k of ['live', 'replay', 'sim']) assert.match(css, new RegExp(`\\.mode-badge\\.is-${k} \\{ color: var\\(--oe-`));
});

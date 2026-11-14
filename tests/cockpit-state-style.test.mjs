// Cockpit design pass: presentation table theme/state-style.js (pure, importable by node).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { eventNames } from '../apps/web/src/logic/abi-events.js';
import { STATE, stateLabel } from '../apps/web/src/logic/escrow-states.js';
import { ANIMATED_EVENTS, EDGES } from '../apps/web/src/logic/graph-model.js';
import {
  cssVar, EDGE_STYLE, EVENT_STYLE, eventStyle, FALLBACK_STYLE, fullLabel, STATE_STYLE, stateStyle, UNKNOWN_STYLE,
} from '../apps/web/src/theme/state-style.js';
import { hasIcon } from '../apps/web/src/theme/icons.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const ABI_EVENTS = new Set(['DAOEscrow', 'ProofVerifier'].flatMap((c) => eventNames(JSON.parse(read('packages', 'contracts', 'abi', `${c}.json`)))));
/** Tokens declared in :root of styles.css. */
const ROOT_TOKENS = new Set([...(/:root\s*\{([^}]*)\}/.exec(read('apps', 'web', 'src', 'styles.css').replace(/\/\*[\s\S]*?\*\//g, ''))?.[1] ?? '')
  .matchAll(/(--oe-[\w-]+)\s*:/g)].map((m) => m[1]));

const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;

test('STATE_STYLE: ABI codes 1 LOCKED, 4 VERIFIED, 2 RELEASED, 3 REFUNDED read from logic/escrow-states.js', () => {
  assert.deepEqual(Object.keys(STATE_STYLE).map(Number).sort(), [1, 2, 3, 4]);
  assert.equal(STATE.LOCKED, 1);
  assert.equal(STATE.VERIFIED, 4);
  assert.equal(STATE.RELEASED, 2);
  assert.equal(STATE.REFUNDED, 3);
  for (const [name, code] of Object.entries(STATE)) {
    assert.equal(STATE_STYLE[code].key, name);
    assert.equal(stateStyle(code), STATE_STYLE[code]);
    assert.equal(STATE_STYLE[code].label, stateLabel(code), `${name}: label from logic/escrow-states.js`);
    assert.equal(STATE_STYLE[code].onchain, name);
  }
});

test('states and fallback: label, icon and colorVar not empty; colorVar and icons pairwise distinct', () => {
  const all = [...Object.values(STATE_STYLE), FALLBACK_STYLE];
  assert.equal(all.length, 5);
  for (const s of all) {
    for (const k of ['key', 'label', 'onchain', 'icon', 'colorVar']) assert.ok(nonEmpty(s[k]), `${s.key}.${k} empty`);
    assert.match(s.colorVar, /^--oe-state-/);
    assert.ok(ROOT_TOKENS.has(s.colorVar), `${s.colorVar} not declared in :root`);
    assert.ok(hasIcon(s.icon), `${s.key}: icon ${s.icon} unknown to theme/icons.js`);
  }
  assert.equal(new Set(all.map((s) => s.colorVar)).size, 5, 'colorVar distincts');
  assert.equal(new Set(all.map((s) => s.icon)).size, 5, 'distinct icons');
  assert.equal(new Set(all.map((s) => s.label)).size, 5, 'distinct labels');
  assert.deepEqual(
    all.map((s) => s.colorVar).sort(),
    ['--oe-state-fallback', '--oe-state-locked', '--oe-state-refunded', '--oe-state-released', '--oe-state-verified'],
  );
});

test('fallback (FallbackClaimed): a variant of RELEASED, with no new state code', () => {
  assert.equal(FALLBACK_STYLE.key, 'FALLBACK');
  assert.equal(FALLBACK_STYLE.onchain, 'FallbackClaimed');
  assert.equal(FALLBACK_STYLE.colorVar, '--oe-state-fallback');
  assert.ok(ABI_EVENTS.has(FALLBACK_STYLE.onchain), 'FallbackClaimed present in the frozen ABI');
  assert.equal(stateStyle(STATE.RELEASED, { fallback: true }), FALLBACK_STYLE);
  assert.equal(stateStyle(STATE.REFUNDED, { fallback: true }), STATE_STYLE[STATE.REFUNDED], 'fallback ignored outside RELEASED');
  assert.equal(fullLabel(FALLBACK_STYLE), 'Released by fallback (FallbackClaimed)');
  assert.ok(!Object.values(STATE_STYLE).some((s) => s.key === 'FALLBACK'));
});

test('unknown code: neutral "Unknown" style, no exception', () => {
  for (const code of [0, 5, null, undefined, 'LOCKED', NaN, -1]) {
    const s = stateStyle(code);
    assert.equal(s, UNKNOWN_STYLE);
    assert.equal(s.label, 'Unknown');
  }
  assert.equal(stateStyle(99, { fallback: true }), UNKNOWN_STYLE);
  assert.equal(fullLabel(UNKNOWN_STYLE), 'Unknown');
  assert.ok(Object.isFrozen(STATE_STYLE) && Object.isFrozen(FALLBACK_STYLE));
});

test('EVENT_STYLE covers exactly the 7 animated events, names present in the frozen ABI (read from disk)', () => {
  const names = Object.keys(EVENT_STYLE);
  assert.equal(names.length, 7);
  assert.deepEqual([...names].sort(), [...ANIMATED_EVENTS].sort());
  for (const name of names) {
    assert.ok(ABI_EVENTS.has(name), `${name} missing from packages/contracts/abi/*.json`);
    const s = EVENT_STYLE[name];
    for (const k of ['label', 'icon', 'colorVar']) assert.ok(nonEmpty(s[k]), `${name}.${k} empty`);
    assert.notEqual(s.label, 'Event', `${name}: neutral style`);
    assert.ok(ROOT_TOKENS.has(s.colorVar), `${name}: ${s.colorVar} not declared`);
    assert.ok(hasIcon(s.icon), `${name}: unknown icon`);
    assert.equal(eventStyle(name), s);
  }
  assert.equal(new Set(names.map((n) => EVENT_STYLE[n].icon)).size, 7, 'distinct event icons');
  // Consistency with the target states: release, refund, fallback.
  assert.equal(EVENT_STYLE.FundsReleased.colorVar, STATE_STYLE[STATE.RELEASED].colorVar);
  assert.equal(EVENT_STYLE.FundsRefunded.colorVar, STATE_STYLE[STATE.REFUNDED].colorVar);
  assert.equal(EVENT_STYLE.FundsLocked.colorVar, STATE_STYLE[STATE.LOCKED].colorVar);
  assert.equal(EVENT_STYLE.FallbackClaimed.colorVar, FALLBACK_STYLE.colorVar);
  assert.equal(eventStyle('FundsUnlocked').label, 'Event', 'invented name → neutral');
});

test('theme/state-style.js copies neither state codes nor the event list (imports from logic/*)', () => {
  const src = read('apps', 'web', 'src', 'theme', 'state-style.js');
  assert.match(src, /from '\.\.\/logic\/escrow-states\.js'/);
  assert.match(src, /from '\.\.\/logic\/graph-model\.js'/);
  assert.match(src, /ANIMATED_EVENTS\.map\(/, 'EVENT_STYLE keys derived from ANIMATED_EVENTS');
  assert.doesNotMatch(src, /\[\s*[1-4]\s*\]\s*:/, 'no literal state code');
  assert.doesNotMatch(src, /import\s+.*from\s+'react'|document\.|window\./, 'pure module, no DOM');
});

test('EDGE_STYLE: one design colour per graph edge; cssVar rejects a value outside the design tokens', () => {
  assert.deepEqual(Object.keys(EDGE_STYLE).sort(), EDGES.map((e) => e.id).sort());
  for (const [id, s] of Object.entries(EDGE_STYLE)) assert.ok(ROOT_TOKENS.has(s.colorVar), `${id}: ${s.colorVar}`);
  assert.equal(EDGE_STYLE['escrow-dao'].colorVar, '--oe-state-refunded');
  assert.equal(EDGE_STYLE['escrow-beneficiary'].colorVar, '--oe-state-released');
  assert.equal(cssVar('--oe-accent'), 'var(--oe-accent)');
  assert.throws(() => cssVar('#ff0000'), TypeError);
  assert.throws(() => cssVar(undefined), TypeError);
});

test('Components: node, steps, badge and edges take icon + label from theme/state-style.js', () => {
  const comp = (f) => read('apps', 'web', 'src', 'components', f);
  for (const f of ['EscrowNode.jsx', 'StepsLevel.jsx', 'StateBadge.jsx', 'FlowEdge.jsx']) {
    assert.match(comp(f), /from '\.\.\/theme\/state-style\.js'/, `${f}: presentation table`);
  }
  assert.match(comp('EscrowNode.jsx'), /<Icon name=\{style\.icon\}/);
  assert.match(comp('EscrowNode.jsx'), /\{style\.label\}/);
  // The tour replays the scenario screen (S1 then S2): no more separate step trail, same step rows (StepsLevel).
  assert.match(comp('TourScreen.jsx'), /<ScenarioScreen\b/);
  // Level 2: the event of a step = English label + ABI name (mono); the separate log is removed.
  assert.match(comp('StepsLevel.jsx'), /\{ev\.label\} · <code>\{step\.event\}<\/code>/, 'label + ABI name of the event');
  assert.match(comp('StateBadge.jsx'), /<Icon name=\{style\.icon\}/);
  assert.match(comp('ModeSwitch.jsx'), /aria-checked=\{on\}/);
  assert.match(comp('ModeSwitch.jsx'), /mode-indicator/, 'indicator readable without colour');
  // Home page: everything starts from the cards (no more "Play the demo" in the banner, the tour stays on #/tour);
  // Play: a command bar button, next to the mode.
  assert.doesNotMatch(comp('ScenarioPicker.jsx'), /onPlayTour|t\('tour\.cta'\)/);
  assert.match(comp('CommandBar.jsx'), /<ModeSwitch\b/);
  assert.match(comp('CommandBar.jsx'), /className="cta" onClick=\{onPlay\}/);
  assert.doesNotMatch(read('apps', 'web', 'src', 'App.jsx'), /onPlayTour=/);
});

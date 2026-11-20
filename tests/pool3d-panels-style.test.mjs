// B11 (18/11) — left 'Contracts' panel (foldable, docks left or right, folded by default while the 3D plays, height of
// its content) and the see-through panels over the scene (alpha ≤ 0.55, blur, AA contrast); the CSP is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { contractsPanel, otherSide } from '../apps/web/src/pool3d/contracts-panel.js';
import { initialJourney, step } from '../apps/web/src/pool3d/journey.js';

const HTML = readFileSync(join(ROOT, 'apps', 'web', 'pool-3d.html'), 'utf8');
const MAIN = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8');
const CSS = /<style>([\s\S]*?)<\/style>/.exec(HTML)[1];

// WCAG relative luminance and contrast.
const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)];

test('panels:the left panel folds to a labelled tab, docks left or right, is folded by default while the 3D plays', () => {
  const planning = step(initialJourney({ webgl: true }), { type: 'choose', scenario: 'P4' });
  const animation = step(planning, { type: 'start' });
  // 20/11: folded in the planning too (it was open there).
  assert.deepEqual({ ...contractsPanel(planning) }, { collapsed: true, side: 'left', tabLabel: 'Contracts ▸', fitContent: true });
  assert.deepEqual({ ...contractsPanel(animation) }, { collapsed: true, side: 'left', tabLabel: 'Contracts ▸', fitContent: true });
  assert.equal(contractsPanel(animation, { collapsed: false }).collapsed, false, 'the viewer opens it');
  assert.equal(contractsPanel(animation, { side: 'right' }).side, 'right');
  assert.match(contractsPanel(animation, { side: 'right' }).tabLabel, /^Contracts /);
  assert.equal(otherSide('left'), 'right');
  assert.equal(otherSide('right'), 'left');
  // The page: tab and side button, the panel takes the height of its content.
  assert.match(HTML, /id="chips-fold"/);
  assert.match(HTML, /id="contracts-side"/);
  assert.match(CSS, /\.chips \{ max-height:calc\(100vh - 220px\); overflow:auto; height:auto; \}/);
  for (const sel of ['.chips', '#planpanel', '.vault']) {
    for (const m of CSS.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!m[1].split(',').some((s) => s.trim().endsWith(sel))) continue;
      assert.doesNotMatch(m[2], /(?:^|;|\s)height:\s*(?:100%|100vh)/, `${sel}: no full-page height`);
    }
  }
  assert.match(MAIN, /contractsPanel\(journey, contractsChoice\)/);
});

test('panels:panels of the streams and contracts see-through: alpha ≤ 0.55, a blur, white text at AA on a white sky', () => {
  const bg = /--panel-bg:rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(CSS);
  assert.ok(bg, '--panel-bg');
  const rgba = bg.slice(1).map(Number);
  assert.ok(rgba[3] <= 0.55, `alpha ${rgba[3]}`);
  const blur = /--panel-blur:blur\((\d+)px\)/.exec(CSS);
  assert.ok(blur && Number(blur[1]) > 0, 'blur');
  const ink = hex(/--panel-ink:(#[0-9a-f]{6})/i.exec(CSS)[1]);
  // Worst case documented: the lightest plausible background behind a panel is a pure white sky.
  const composed = over(rgba, [255, 255, 255]);
  assert.ok(contrast(ink, composed) >= 4.5, `contrast ${contrast(ink, composed).toFixed(2)}`);
  // The rule applies the glass to the right panel, the contracts (chips) and the vault, with the blur.
  const rule = /([^{}]*#planpanel[^{}]*)\{([^}]*background:var\(--panel-bg\)[^}]*)\}/.exec(CSS);
  assert.ok(rule, 'glass rule');
  for (const sel of ['#planpanel', '.chips button', '.vault']) assert.ok(rule[1].includes(sel), sel);
  assert.match(rule[2], /backdrop-filter:var\(--panel-blur\)/);
  assert.match(rule[2], /color:var\(--panel-ink\)/);
});

test('panels:the CSP of pool-3d.html is byte for byte the same', () => {
  assert.ok(HTML.includes(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'" />`));
  assert.doesNotMatch(HTML, /https?:\/\//);
});

test('the right panel replaces the medallion: markup, toggle, hidden medallion', () => {
  assert.match(HTML, /<aside id="planpanel" aria-label="Plan" hidden>/);
  assert.match(HTML, /id="planpanel-toggle"/);
  assert.match(CSS, /body\[data-journey\] #medallion \{ display:none !important; \}/);
  assert.match(HTML, /id="pause"/);
});

// Cockpit desktop type (audit v3, M23): the dense desktop scale keeps a 12 px floor for labels and 13 px for running
// text (charter minimum), as :root tokens; the notes, step details and node facts use the tokens, not 10 px literals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const css = readFileSync(join(ROOT, 'apps', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const firstRoot = /:root\s*\{([^}]*)\}/.exec(css)[1];
const px = (name, block) => Number(new RegExp(`--oe-fs-${name}:\\s*(\\d+)px`).exec(block)?.[1]);

test('desktop :root scale: xs ≥ 12 px, sm and md ≥ 13 px, ascending', () => {
  const [xs, sm, md, lg, xl] = ['xs', 'sm', 'md', 'lg', 'xl'].map((n) => px(n, firstRoot));
  assert.ok(xs >= 12, `xs ${xs}`);
  assert.ok(sm >= 13 && md >= 13, `sm ${sm}, md ${md}`);
  assert.ok(xs <= sm && sm <= md && md <= lg && lg <= xl, 'ascending scale');
});

test('every type scale (desktop, tablet, phone) keeps the 12 / 13 px floors', () => {
  const scales = [...css.matchAll(/:root\s*\{([^}]*--oe-fs-xs[^}]*)\}/g)].map((m) => m[1]);
  assert.ok(scales.length >= 3);
  for (const s of scales) {
    assert.ok(px('xs', s) >= 12);
    assert.ok(px('sm', s) >= 13);
  }
});

test('running text of the cockpit uses the tokens, no 10 or 11 px literal outside the counter badges', () => {
  for (const sel of ['.step-detail', '.node-fact dt', '.node-fact dd', '.chain-band-label', '.wallet-advanced', '.notify-bell-list time']) {
    const rule = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(rule, sel);
    assert.match(rule[1], /font-size:\s*var\(--oe-fs-(xs|sm)\)/, sel);
  }
  const small = [...css.matchAll(/([^{}]+)\{[^}]*font-size:\s*1[01]px/g)].map((m) => m[1].trim().split('\n').at(-1).trim());
  for (const sel of small) assert.match(sel, /badge/, `${sel}: 10/11 px only in a fixed-size counter badge`);
});

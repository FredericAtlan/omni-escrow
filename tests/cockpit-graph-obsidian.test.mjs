// "Obsidian Telemetry" layer of the graph (graph-obsidian.css, VaultLock, LasnaRadar, FlowEdge comet):
// same design rules as styles.css (tokens only, composited properties, reduced motion), and the vault
// padlock only opens at RELEASED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';

const SRC = join(ROOT, 'apps', 'web', 'src');
const read = (...p) => readFileSync(join(SRC, ...p), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = strip(read('graph-obsidian.css'));
const ROOT_TOKENS = new Set([...(/:root\s*\{([^}]*)\}/.exec(strip(read('styles.css')))?.[1] ?? '').matchAll(/(--oe-[\w-]+)\s*:/g)].map((m) => m[1]));

test('graph-obsidian.css: imported by CockpitGraph, no colour literal, tokens declared', () => {
  assert.match(read('components', 'CockpitGraph.jsx'), /import '\.\.\/graph-obsidian\.css';/);
  const hit = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.exec(CSS);
  assert.equal(hit, null, `colour literal: ${hit?.[0]}`);
  for (const m of CSS.matchAll(/var\((--oe-[\w-]+)/g)) {
    if (m[1] === '--oe-tone') continue;
    assert.ok(ROOT_TOKENS.has(m[1]), `${m[1]} used but not declared in styles.css`);
  }
});

test('graph-obsidian.css: animations limited to composited properties, stopped under reduced motion', () => {
  const allowed = new Set(['transform', 'opacity', 'stroke-dashoffset', 'offset-distance']);
  const frames = [...CSS.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)];
  assert.deepEqual(frames.map((m) => m[1]).sort(), ['edge-comet', 'edge-comet-rejected', 'node-halo-turn', 'radar-spin']);
  for (const m of frames) {
    for (const d of m[2].matchAll(/([a-z-]+)\s*:/g)) assert.ok(allowed.has(d[1]), `keyframes ${m[1]}: ${d[1]}`);
  }
  for (const m of CSS.matchAll(/(?:^|[;{\s])transition\s*:\s*([^;}]+)/g)) {
    assert.ok(allowed.has(m[1].trim().split(/\s+/)[0]), `transition: ${m[1]}`);
  }
  const reduced = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduced.length > 0, 'reduced-motion block missing');
  assert.match(reduced, /\.edge-comet \{ display: none; \}/);
  assert.match(reduced, /\.radar-spin \{ animation: none; \}/);
  assert.doesNotMatch(read('components', 'FlowEdge.jsx') + read('components', 'LasnaRadar.jsx') + read('components', 'VaultLock.jsx'), /requestAnimationFrame/);
});

test('DAOEscrow vault: shackle open at RELEASED only, return arrow at REFUNDED, state read in the node', () => {
  const vault = read('components', 'VaultLock.jsx');
  assert.match(vault, /const open = state === STATE\.RELEASED;/);
  assert.match(vault, /state === STATE\.REFUNDED/);
  assert.match(vault, /state === STATE\.VERIFIED/);
  const node = read('components', 'EscrowNode.jsx');
  assert.match(node, /isEscrow && <VaultLock state=\{state\}/);
  assert.match(node, /isReactive && <LasnaRadar active=\{data\.active\}/);
  assert.match(node, /<Icon name=\{style\.icon\}/, 'the state stays written (icon + label), never colour alone');
});

test('active edge: glow and comet restarted by activeSince, cross-chain horizon labelled', () => {
  const edge = read('components', 'FlowEdge.jsx');
  assert.match(edge, /className="flow-halo"/);
  assert.match(edge, /key=\{data\.activeSince\}\s+className=\{`edge-comet/);
  assert.match(edge, /offsetPath: `path\('\$\{path\}'\)`/);
  assert.match(read('components', 'CockpitGraph.jsx'), /className="chain-horizon"/);
  assert.equal(t('graph.horizon'), 'Cross-chain horizon');
});

test('vault ring: one class per ABI state, same token as theme/state-style.js', async () => {
  const { STATE_STYLE } = await import('../apps/web/src/theme/state-style.js');
  for (const s of Object.values(STATE_STYLE)) {
    const rule = new RegExp(`\\.node\\.is-vault\\.state-${s.key.toLowerCase()} \\{ --vault-tone: var\\(${s.colorVar}\\); \\}`);
    assert.match(CSS, rule, s.key);
  }
});

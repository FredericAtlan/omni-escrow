// apps/web configuration: exact versions, dist/ ignored, no hard-coded subgraph
// URL or address in apps/web/src, animations limited to composited properties.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const WEB = join(ROOT, 'apps', 'web');
const read = (...p) => readFileSync(join(...p), 'utf8');

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const EXPECTED = {
  react: '19.3.1',
  'react-dom': '19.3.1',
  '@xyflow/react': '12.12.1',
  vite: '8.3.8',
  '@vitejs/plugin-react': '6.3.0',
  // Throwaway key of the forged proof (S3, E6, Your wallet mode): secp256k1 and keccak-256, logic/throwaway-key.js.
  '@noble/curves': '2.4.0',
  '@noble/hashes': '2.4.0',
};

test('apps/web/package.json: module type, exact versions, no other dependency', () => {
  const pkg = JSON.parse(read(WEB, 'package.json'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.private, true);
  const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}), ...(pkg.peerDependencies ?? {}), ...(pkg.optionalDependencies ?? {}) };
  assert.deepEqual(all, EXPECTED);
  assert.match(pkg.scripts.dev, /node_modules\/\.bin\/vite$/);
  assert.match(pkg.scripts.build, /node_modules\/\.bin\/vite build$/);
});

test('apps/web/.gitignore ignores dist/', () => {
  const lines = read(WEB, '.gitignore').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('dist/'));
});

test('apps/web/src: no subgraph URL, no 0x address of 40 hex, URL read from VITE_SUBGRAPH_URL', () => {
  const files = walk(join(WEB, 'src'));
  assert.ok(files.length >= 15);
  // Explorers, and the public faucets of Your wallet mode (links only, logic/faucets.js): hosts named one by one.
  const allowedHosts = new Set([
    'sepolia.etherscan.io', 'lasna.reactscan.net',
    'faucet.circle.com', 'cloud.google.com', 'www.alchemy.com', 'www.infura.io', 'faucet.quicknode.com', 'sepolia-faucet.pk910.de',
    // "?" help and wallet button: verified sources (Sourcify) and wallet install (no wallet found).
    'repo.sourcify.dev', 'metamask.io',
  ]);
  for (const file of [...files, join(WEB, 'vite.config.js'), join(WEB, 'index.html')]) {
    const text = readFileSync(file, 'utf8');
    const rel = relative(ROOT, file);
    assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/, `${rel}: hard-coded address`);
    assert.doesNotMatch(text, /thegraph\.com|api\.studio|gateway[\w.-]*\/api|\/subgraphs\/(name|id)\//i, `${rel}: subgraph URL`);
    for (const m of text.matchAll(/https?:\/\/([^/\s'"`)]+)/g)) {
      assert.ok(allowedHosts.has(m[1]), `${rel}: unexpected URL ${m[0]}`);
    }
  }
  const app = read(WEB, 'src', 'App.jsx');
  assert.match(app, /import\.meta\.env\.VITE_SUBGRAPH_URL/);
  const live = read(WEB, 'src', 'logic', 'sources', 'live-source.js');
  assert.doesNotMatch(live, /import\.meta\.env/, 'the Live source receives the URL as a parameter');
});

test('VITE_SUBGRAPH_URL declared without a value (config/env.example, config/sponsors.json, runbook)', () => {
  assert.match(read(ROOT, 'config', 'env.example'), /^VITE_SUBGRAPH_URL=$/m);
  const sponsors = JSON.parse(read(ROOT, 'config', 'sponsors.json'));
  assert.ok(sponsors.sponsors.some((s) => s.keys.some((k) => k.env === 'VITE_SUBGRAPH_URL')));
  const runbook = read(ROOT, 'docs', 'RUNBOOK.md');
  assert.match(runbook, /^## Cockpit Live/m);
  assert.match(runbook, /VITE_SUBGRAPH_URL/);
  assert.match(read(WEB, 'README.md'), /VITE_SUBGRAPH_URL/);
});

test('cockpit files present (Vite + React + XYFlow)', () => {
  for (const rel of [
    'vite.config.js', 'index.html', 'src/main.jsx', 'src/App.jsx', 'src/styles.css',
    'src/components/CockpitGraph.jsx', 'src/components/EscrowNode.jsx', 'src/components/ModeSwitch.jsx',
    'src/components/ScenarioPicker.jsx', 'src/components/ScenarioScreen.jsx', 'src/components/StepsLevel.jsx',
  ]) assert.ok(existsSync(join(WEB, rel)), `${rel} missing`);
  assert.match(read(WEB, 'src', 'main.jsx'), /@xyflow\/react\/dist\/style\.css/);
  const graph = read(WEB, 'src', 'components', 'CockpitGraph.jsx');
  assert.match(graph, /from '@xyflow\/react'/);
  // nodeTypes / edgeTypes declared at module level (outside render).
  assert.match(graph, /^const NODE_TYPES = /m);
  assert.match(graph, /^const EDGE_TYPES = /m);
  const config = read(WEB, 'vite.config.js');
  assert.match(config, /from 'vite'/);
  assert.match(config, /from '@vitejs\/plugin-react'/);
});

const COMPOSITED = new Set(['transform', 'opacity', 'stroke-dashoffset']);

/** Splits a CSS list on top-level commas (outside the parentheses of cubic-bezier(…)). */
function splitTopLevel(value) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  return parts;
}

/** Properties animated by @keyframes and transitions of a CSS sheet. */
export function animatedProperties(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const props = [];
  for (const m of clean.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) {
    for (const d of m[1].matchAll(/([a-z-]+)\s*:/g)) props.push({ where: 'keyframes', prop: d[1] });
  }
  for (const m of clean.matchAll(/(?:^|[;{\s])transition\s*:\s*([^;}]+)/g)) {
    for (const part of splitTopLevel(m[1])) props.push({ where: 'transition', prop: part.trim().split(/\s+/)[0] });
  }
  for (const m of clean.matchAll(/transition-property\s*:\s*([^;}]+)/g)) {
    for (const part of splitTopLevel(m[1])) props.push({ where: 'transition-property', prop: part.trim() });
  }
  return props;
}

test('styles.css: animations and transitions limited to transform, opacity, stroke-dashoffset', () => {
  const css = read(WEB, 'src', 'styles.css');
  const props = animatedProperties(css);
  assert.ok(props.some((p) => p.where === 'keyframes' && p.prop === 'stroke-dashoffset'), 'edge animation expected');
  for (const { where, prop } of props) assert.ok(COMPOSITED.has(prop), `${where}: non-composited property ${prop}`);
});

test('(mutation) an animation of width or a transition of all is detected', () => {
  const bad = '@keyframes grow { from { width: 0; } to { width: 10px; } }\n.a { transition: all 1s; }\n.b { transition: opacity 1s cubic-bezier(0.3, 1.4, 0.5, 1), height 2s; }';
  const props = animatedProperties(bad).map((p) => p.prop);
  assert.ok(props.includes('width'));
  assert.ok(props.includes('all'));
  assert.ok(props.includes('height'));
  assert.ok(!props.includes('1.4'));
});

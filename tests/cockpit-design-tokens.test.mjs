// Cockpit design pass: design tokens, WCAG AA contrast computed from
// styles.css, no colour literal in the components, durations ≤ 300 ms, 1280×720 and 390 px layouts,
// self-contained SVG logo/favicon, demo script timing, no added dependency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { DEMO_SECONDS, DEMO_STEPS } from '../apps/web/src/logic/demo-script.js';
import { graphPanelSize, minFitHeight } from '../apps/web/src/logic/graph-fit.js';

const WEB = join(ROOT, 'apps', 'web');
const read = (...p) => readFileSync(join(...p), 'utf8');
const CSS = read(WEB, 'src', 'styles.css');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// ---------- reading the tokens ----------

/** First :root block of the sheet, without comments. */
function rootBlock(css) {
  const m = /:root\s*\{([^}]*)\}/.exec(stripComments(css));
  assert.ok(m, ':root block missing');
  return m[1];
}

/** --oe-* tokens declared in :root: { name: raw value }. */
export function readTokens(css) {
  const out = {};
  for (const m of rootBlock(css).matchAll(/(--oe-[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** Resolved value of a token (follows nested var(--oe-…)). */
function resolve(tokens, name, seen = new Set()) {
  assert.ok(name in tokens, `token ${name} missing`);
  assert.ok(!seen.has(name), `circular reference ${name}`);
  seen.add(name);
  const v = tokens[name];
  const ref = /^var\((--oe-[\w-]+)\)$/.exec(v);
  return ref ? resolve(tokens, ref[1], seen) : v;
}

/** '#rgb' | '#rrggbb' → [r, g, b] (0-255). */
function hexToRgb(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  assert.ok(m, `opaque hexadecimal colour expected: ${hex}`);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

/** Luminance relative WCAG 2.x. */
function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a, b) {
  const [l1, l2] = [luminance(hexToRgb(a)), luminance(hexToRgb(b))].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

const TOKENS = readTokens(CSS);
const color = (name) => resolve(TOKENS, name);

const REQUIRED_TOKENS = [
  '--oe-bg', '--oe-surface', '--oe-surface-2', '--oe-border', '--oe-text', '--oe-text-muted',
  '--oe-accent', '--oe-accent-contrast',
  '--oe-state-locked', '--oe-state-verified', '--oe-state-released', '--oe-state-refunded', '--oe-state-fallback',
  '--oe-space-1', '--oe-space-2', '--oe-space-3', '--oe-space-4', '--oe-space-5', '--oe-space-6',
  '--oe-radius-sm', '--oe-radius-md', '--oe-radius-lg',
  '--oe-font-sans', '--oe-font-mono',
  '--oe-dur-fast', '--oe-dur-base',
  '--oe-shadow',
];
const STATE_TOKENS = ['--oe-state-locked', '--oe-state-verified', '--oe-state-released', '--oe-state-refunded', '--oe-state-fallback'];

// ---------- Tokens ----------

test('styles.css declares every design token in :root', () => {
  for (const name of REQUIRED_TOKENS) assert.ok(TOKENS[name], `${name} missing from :root`);
  // Espacements croissants, rayons croissants.
  const px = (n) => Number(/^(\d+)px$/.exec(resolve(TOKENS, n))?.[1]);
  const spaces = [1, 2, 3, 4, 5, 6].map((i) => px(`--oe-space-${i}`));
  assert.ok(spaces.every((v, i) => Number.isFinite(v) && (i === 0 || v > spaces[i - 1])), `espacements ${spaces}`);
  const radii = ['sm', 'md', 'lg'].map((r) => px(`--oe-radius-${r}`));
  assert.ok(radii[0] < radii[1] && radii[1] < radii[2], `rayons ${radii}`);
  assert.match(TOKENS['--oe-font-sans'], /system-ui/);
  assert.match(TOKENS['--oe-font-mono'], /ui-monospace/);
  // Five state colours, pairwise distinct.
  assert.equal(new Set(STATE_TOKENS.map(color).map((c) => c.toLowerCase())).size, 5);
});

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
const CSS_NAMED = /\b(?:fill|stroke|color|background|borderColor|backgroundColor)\s*[=:]\s*["'{]?\s*["']?(?:red|green|blue|white|black|gray|grey|orange|yellow|purple|pink|cyan|magenta)\b/;

function uiFiles() {
  const dir = join(WEB, 'src', 'components');
  return [...readdirSync(dir).filter((f) => f.endsWith('.jsx')).map((f) => join(dir, f)), join(WEB, 'src', 'App.jsx')];
}

test('no colour literal in components/*.jsx or App.jsx', () => {
  const files = uiFiles();
  assert.ok(files.length >= 10, `interface files: ${files.length}`);
  for (const file of files) {
    const text = read(file);
    const hit = COLOR_LITERAL.exec(text);
    assert.equal(hit, null, `${file}: colour literal ${hit?.[0]}`);
    assert.doesNotMatch(text, CSS_NAMED, `${file}: CSS colour name`);
  }
});

test('(mutation) the detector catches #hex, rgb(, rgba(, hsl( and a colour name', () => {
  for (const bad of ['color: "#fff"', "style={{ color: '#0b1020' }}", 'rgb(1,2,3)', 'rgba(0,0,0,.5)', 'hsl(10 20% 30%)']) {
    assert.match(bad, COLOR_LITERAL, bad);
  }
  assert.match('stroke="red"', CSS_NAMED);
  assert.doesNotMatch('escrow #{data.escrowId}', COLOR_LITERAL);
  assert.doesNotMatch("stroke=\"currentColor\"", CSS_NAMED);
});

test('styles.css: outside :root, colours go through var(--oe-…) (no literal)', () => {
  const clean = stripComments(CSS);
  const rest = clean.replace(/:root\s*\{[^}]*\}/, '');
  const hit = COLOR_LITERAL.exec(rest);
  assert.equal(hit, null, `colour literal outside :root: ${hit?.[0]}`);
  // Every var(--oe-…) used is declared (except --oe-tone, set by the components from theme/state-style.js).
  for (const m of rest.matchAll(/var\((--oe-[\w-]+)/g)) {
    if (m[1] === '--oe-tone') continue;
    assert.ok(m[1] in TOKENS, `${m[1]} used but not declared`);
  }
});

// ---------- Contrast ----------

test('WCAG AA contrast computed from the tokens', () => {
  const pairs = [
    ['--oe-text', '--oe-bg', 4.5],
    ['--oe-text', '--oe-surface', 4.5],
    ['--oe-text', '--oe-surface-2', 4.5],
    ['--oe-text-muted', '--oe-bg', 4.5],
    ['--oe-text-muted', '--oe-surface', 4.5],
    ['--oe-accent-contrast', '--oe-accent', 4.5],
    ...STATE_TOKENS.map((s) => [s, '--oe-surface', 3]),
    // State badge text (12 px bold): AA normal text.
    ...STATE_TOKENS.map((s) => ['--oe-on-state', s, 4.5]),
  ];
  for (const [fg, bg, min] of pairs) {
    const ratio = contrast(color(fg), color(bg));
    assert.ok(ratio >= min, `${fg} on ${bg}: ${ratio.toFixed(2)}:1 < ${min}:1`);
  }
});

test('(mutation) the contrast computation follows the WCAG formula (black/white = 21:1, mid grey < 4.5:1)', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 1e-9);
  assert.ok(Math.abs(contrast('#fff', '#fff') - 1) < 1e-9);
  assert.ok(contrast('#777777', '#808080') < 4.5);
  assert.throws(() => hexToRgb('rgb(0,0,0)'));
});

test('index.html: meta theme-color = token --oe-bg', () => {
  const html = read(WEB, 'index.html');
  const theme = /<meta name="theme-color" content="([^"]+)"/.exec(html)?.[1];
  assert.ok(theme, 'meta theme-color missing');
  assert.equal(theme.toLowerCase(), color('--oe-bg').toLowerCase());
  // English title (copy key app.documentTitle).
  assert.match(html, /<title>Omni-Escrow · Cockpit<\/title>/);
});

// ---------- Motion ----------

/** CSS duration → ms ('240ms', '.3s', var(--oe-dur-x)). */
function toMs(value) {
  const ref = /^var\((--oe-[\w-]+)\)$/.exec(value);
  if (ref) return toMs(resolve(TOKENS, ref[1]));
  const m = /^(\d*\.?\d+)(ms|s)$/.exec(value);
  assert.ok(m, `unreadable duration: ${value}`);
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
}

/** Durations declared in the transition / animation properties of the sheet. */
export function declaredDurations(css) {
  const clean = stripComments(css);
  const out = [];
  for (const m of clean.matchAll(/(?:^|[;{\s])(transition|transition-duration|animation|animation-duration)\s*:\s*([^;}]+)/g)) {
    for (const d of m[2].matchAll(/var\(--oe-dur-[\w-]+\)|(?<![\w.(-])\d*\.?\d+m?s\b/g)) out.push({ prop: m[1], raw: d[0], ms: toMs(d[0]) });
  }
  return out;
}

test('--oe-dur-* tokens and every transition/animation duration of styles.css ≤ 300 ms', () => {
  const durTokens = Object.keys(TOKENS).filter((n) => n.startsWith('--oe-dur-'));
  assert.ok(durTokens.length >= 2);
  for (const n of durTokens) assert.ok(toMs(TOKENS[n]) <= 300, `${n} = ${TOKENS[n]}`);
  const found = declaredDurations(CSS);
  assert.ok(found.length >= 5, `durations found: ${found.length}`);
  for (const { prop, raw, ms } of found) assert.ok(ms <= 300, `${prop}: ${raw} (${ms} ms) > 300 ms`);
});

test('(mutation) a duration of 400 ms or 0.5s is detected', () => {
  const ms = declaredDurations('.a { transition: transform 400ms cubic-bezier(0.3, 1.4, 0.5, 1); } .b { animation: x .5s ease; }').map((d) => d.ms);
  assert.deepEqual(ms, [400, 500]);
});

test('reduced motion and animated properties limited to transform, opacity, stroke-dashoffset, filter', () => {
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)\s*\{/);
  const clean = stripComments(CSS);
  const allowed = new Set(['transform', 'opacity', 'stroke-dashoffset', 'filter']);
  for (const m of clean.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) {
    for (const d of m[1].matchAll(/([a-z-]+)\s*:/g)) assert.ok(allowed.has(d[1]), `keyframes: ${d[1]}`);
  }
  for (const m of clean.matchAll(/(?:^|[;{\s])transition\s*:\s*([^;}]+)/g)) {
    for (const part of m[1].split(/,(?![^(]*\))/)) assert.ok(allowed.has(part.trim().split(/\s+/)[0]), `transition: ${part}`);
  }
  // FlowEdge: pulse through stroke-dashoffset, colour through a token (EDGE_STYLE), no JS transition.
  const edge = read(WEB, 'src', 'components', 'FlowEdge.jsx');
  assert.match(edge, /className="flow-pulse"/);
  assert.match(edge, /EDGE_STYLE/);
});

// ---------- Layout ----------

/** Body of an @media rule (up to the top-level closing brace). */
function mediaBody(css, query) {
  const start = css.indexOf(`@media ${query}`);
  assert.ok(start >= 0, `@media ${query} missing`);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(css.indexOf('{', start) + 1, i);
    }
  }
  throw new Error('unclosed media');
}

test('1280×720 layout: full height (100vh/100dvh), grid areas, fixed-height bars', () => {
  const clean = stripComments(CSS);
  const cockpit = /^\.cockpit \{([^}]*)\}/m.exec(clean)?.[1] ?? '';
  assert.match(cockpit, /height:\s*100d?vh/);
  assert.match(cockpit, /height:\s*100dvh/);
  // The page scrolls only when the window is too short for the readable graph (CockpitGraph min-height,
  // graph-fit.js minFitHeight); at 1280×720 the graph panel, minus the story and replay bars, is taller: no scroll.
  assert.match(clean, /\.cockpit \{ --panel-width: 360px; overflow-x: hidden; overflow-y: auto; \}/, 'no sideways scrolling');
  const panel = graphPanelSize({ width: 1280, height: 720 });
  assert.ok(minFitHeight(panel.width) <= panel.height - 120, 'no page scrolling at 1280×720');
  const layout = /^\.layout \{([^}]*)\}/m.exec(clean)?.[1] ?? '';
  assert.match(layout, /display:\s*grid/);
  assert.match(layout, /grid-template-areas:\s*"graph"/);
  // Panes: steps on the left, wallet on the right (Your wallet), each in its own grid column (the graph is never covered).
  assert.match(clean, /\.layout\.has-steps\.has-wallet \{[^}]*grid-template-areas:\s*"steps graph side"/);
  assert.match(clean, /^\.panel \{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\)/m, 'step trail then scrolling log');
  const m1280 = mediaBody(clean, '(max-width: 1280px)');
  assert.match(m1280, /\.topbar \{[^}]*height:\s*56px/);
  assert.match(m1280, /\.command-bar \{[^}]*height:\s*52px/);
});

// On a phone the layout stacks story → graph →
// steps, and pins the command bar at the bottom of the screen (56 px).
test('@media (max-width: 480px): story, graph and steps stacked, command bar pinned at the bottom', () => {
  const clean = stripComments(CSS);
  const m = mediaBody(clean, '(max-width: 480px)');
  assert.match(m, /\.layout(?:, [^{]*)? \{[^}]*grid-template-columns:\s*1fr;[^}]*grid-template-areas:\s*"graph" "side" "steps"/);
  assert.match(m, /\.panel \{[^}]*flex-direction:\s*column/);
  assert.match(m, /\.topbar \{[^}]*height:\s*auto[^}]*flex-wrap:\s*wrap/);
  assert.match(m, /\.command-bar \{[^}]*position:\s*fixed;[^}]*bottom:\s*0;[^}]*height:\s*56px/);
  // Placed after the 1280/900 media queries to override them.
  assert.ok(clean.indexOf('@media (max-width: 480px)') > clean.indexOf('@media (max-width: 900px)'));
  // Scenario screen: story + graph area (stage) and steps panel kept separate.
  const screen = read(WEB, 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /className="stage"/);
  assert.match(screen, /<StoryLevel\b/);
  assert.match(screen, /<StepsLevel\b/);
  assert.match(read(WEB, 'src', 'components', 'StepsLevel.jsx'), /className="panel steps-panel"/);
});

// ---------- Logo ----------

function checkSvg(rel) {
  const svg = read(WEB, 'public', rel);
  assert.match(svg.trim(), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[\d.\s-]+"/, `${rel}: svg root with viewBox`);
  assert.match(svg.trim(), /<\/svg>$/);
  assert.match(svg, /<title[^>]*>Omni-Escrow<\/title>/, `${rel}: <title>`);
  assert.doesNotMatch(svg, /<text\b/i, `${rel}: <text>`);
  assert.doesNotMatch(svg, /@font-face|font-family|<style\b/i, `${rel}: font`);
  assert.doesNotMatch(svg, /<script\b|\bon[a-z]+\s*=/i, `${rel}: script`);
  assert.doesNotMatch(svg, /(?:xlink:)?href\s*=/i, `${rel}: reference (href)`);
  assert.doesNotMatch(svg, /url\(/i, `${rel}: url()`);
  // Only tolerated URL: the SVG namespace.
  const urls = [...svg.matchAll(/https?:\/\/[^\s"']+/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(urls)], ['http://www.w3.org/2000/svg'], `${rel}: external URL`);
  // Rough tag balance (well-formed SVG).
  const open = (svg.match(/<(?!\/|!)[a-z]+\b[^>]*[^/]>/gi) ?? []).length;
  const close = (svg.match(/<\/[a-z]+>/gi) ?? []).length;
  assert.equal(open, close, `${rel}: unclosed tags`);
  // Valid XML comments (never "--" inside).
  for (const m of svg.matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!m[1].includes('--'), `${rel}: "--" in a comment`);
  // Logo colours = values of the design tokens.
  const palette = new Set(Object.keys(TOKENS).filter((n) => /^#/.test(TOKENS[n])).map((n) => TOKENS[n].toLowerCase()));
  for (const m of svg.matchAll(/#[0-9a-fA-F]{6}\b/g)) assert.ok(palette.has(m[0].toLowerCase()), `${rel}: colour ${m[0]} outside the design tokens`);
  return svg;
}

test('logo.svg and favicon.svg: self-contained SVG (viewBox, title, no text, font, script or external resource)', () => {
  checkSvg('logo.svg');
  const fav = checkSvg('favicon.svg');
  assert.ok(fav.length < read(WEB, 'public', 'logo.svg').length, 'simplified favicon');
  const html = read(WEB, 'index.html');
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/);
  // Logo served from public/, prefixed by the Vite base path (relative build: GitHub Pages under /<repo>/).
  assert.match(read(WEB, 'src', 'components', 'TopBar.jsx'), /src=\{`\$\{import\.meta\.env\.BASE_URL\}logo\.svg`\}/, 'logo in the header');
  assert.match(read(WEB, 'src', 'App.jsx'), /<TopBar\b/, 'header of the home page');
});

// ---------- Demo script ----------
// The design notes (palette rationale, contrast table, screenshots) are not part of the repository; the contrast
// itself is computed from styles.css above. What stays checkable: the timed demo script and docs/DEMO.md agree.

test('demo script: cumulative timing ≤ DEMO_SECONDS, each step documented in docs/DEMO.md', () => {
  const total = DEMO_STEPS.reduce((sum, step) => sum + step.durationMs, 0);
  assert.ok(total <= DEMO_SECONDS * 1000, `demo: ${total} ms > ${DEMO_SECONDS} s`);
  const demo = read(ROOT, 'docs', 'DEMO.md');
  for (const step of DEMO_STEPS) {
    assert.ok(demo.includes(`\`${step.id}\``), `${step.id} missing from docs/DEMO.md`);
    assert.ok(Number.isInteger(step.durationMs) && step.durationMs > 0, `${step.id}: positive duration`);
  }
});

// ---------- Dependencies ----------

test('no dependency added outside the list (noble: throwaway key S3/E6); dist/ ignored', () => {
  const web = JSON.parse(read(WEB, 'package.json'));
  const deps = { ...(web.dependencies ?? {}), ...(web.devDependencies ?? {}) };
  assert.deepEqual(Object.keys(deps).sort(), ['@noble/curves', '@noble/hashes', '@vitejs/plugin-react', '@xyflow/react', 'react', 'react-dom', 'vite']);
  assert.ok(read(WEB, '.gitignore').split('\n').map((l) => l.trim()).includes('dist/'));
  assert.ok(existsSync(join(WEB, 'src', 'theme', 'state-style.js')));
});

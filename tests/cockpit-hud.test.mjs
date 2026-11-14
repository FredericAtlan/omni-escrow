// "Obsidian Telemetry" HUD layer (apps/web/src/hud.css, TopBar, recorder footer, level 2 drawer, level 3 receipt):
// same design rules as styles.css, layout heights unchanged (graph-fit), honest texts. The
// "Release by · Reactive callback" seal was removed: the top bar carries
// "Connect your wallet" and the "?" help in its place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { COPY, t } from '../apps/web/src/copy/en.js';

const SRC = join(ROOT, 'apps', 'web', 'src');
const read = (...p) => readFileSync(join(SRC, ...p), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const HUD = strip(read('hud.css'));
const ROOT_TOKENS = new Set([...(/:root\s*\{([^}]*)\}/.exec(strip(read('styles.css')))?.[1] ?? '').matchAll(/(--oe-[\w-]+)\s*:/g)].map((m) => m[1]));

test('HUD: hud.css imported by App.jsx (after styles.css, imported by main.jsx)', () => {
  assert.match(read('App.jsx'), /^import '\.\/hud\.css';$/m);
  const main = read('main.jsx');
  assert.ok(main.indexOf("import './styles.css'") < main.indexOf("import App from './App.jsx'"), 'styles.css before App (and so before hud.css)');
});

test('HUD: colours only through the declared --oe-* tokens (no literal)', () => {
  const hit = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.exec(HUD);
  assert.equal(hit, null, `colour literal: ${hit?.[0]}`);
  for (const m of HUD.matchAll(/var\((--oe-[\w-]+)/g)) assert.ok(ROOT_TOKENS.has(m[1]), `${m[1]} not declared in :root`);
});

test('HUD: animations use transform and opacity only, durations through --oe-dur-*, reduced motion', () => {
  for (const m of HUD.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) {
    for (const d of m[1].matchAll(/([a-z-]+)\s*:/g)) assert.ok(['transform', 'opacity'].includes(d[1]), `keyframes: ${d[1]}`);
  }
  for (const m of HUD.matchAll(/(?:^|[;{\s])(transition|animation)\s*:\s*([^;}]+)/g)) {
    if (m[2].trim() === 'none') continue;
    if (m[1] === 'transition') assert.ok(['transform', 'opacity'].includes(m[2].trim().split(/\s+/)[0]), `transition: ${m[2]}`);
    assert.doesNotMatch(m[2], /(?<![\w.(-])\d*\.?\d+m?s\b/, `${m[1]}: literal duration (use --oe-dur-*): ${m[2]}`);
    assert.match(m[2], /var\(--oe-dur-(fast|base)\)/, `${m[1]}: ${m[2]}`);
  }
  assert.match(HUD, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*\.cockpit \.steps-panel \{ animation: none; \}/);
});

test('HUD: heights of the top bar and of the command bar unchanged (logic/graph-fit.js)', () => {
  for (const sel of ['\\.topbar', '\\.hud-topbar', '\\.command-bar', '\\.hud-command']) {
    for (const m of HUD.matchAll(new RegExp(`(^|\\})\\s*${sel}\\s*\\{([^}]*)\\}`, 'g'))) {
      assert.doesNotMatch(m[2], /(^|[;\s])(min-|max-)?height\s*:/, `${sel}: height redefined`);
    }
  }
  // The level 2 drawer keeps its grid column: no overlap with the graph.
  assert.doesNotMatch(HUD, /\.steps-panel\s*\{[^}]*position:\s*(absolute|fixed)/);
});

test('HUD: top bar: seal removed, "Connect your wallet" and "?" help in its place; never "0 signers"', () => {
  // No interface text claims "0 signers" / "human signers 0/0": the designated signer signs the proof.
  for (const [k, v] of Object.entries(COPY)) assert.doesNotMatch(v, /signers?\s*:?\s*0\b|\b0\s*\/\s*0\b|bypass/i, `${k}: ${v}`);
  assert.equal(Object.keys(COPY).filter((k) => k.startsWith('hud.seal.')).length, 0, 'seal keys removed');
  const bar = read('components', 'TopBar.jsx');
  assert.doesNotMatch(bar, /TelemetrySeal|sealPulse/);
  assert.match(bar, /<span className="hud-subtitle">\{t\('app.subtitle'\)\}<\/span>\s*<HelpButton \/>/, '"?" help next to the subtitle, on every page');
  assert.match(bar, /<WalletButton \/>/);
  assert.doesNotMatch(HUD, /hud-seal/);
  assert.doesNotMatch(read('components', 'ScenarioScreen.jsx'), /sealPulse|callbackReleases/);
  assert.equal(t('wallet.button.connect'), 'Connect your wallet');
});

test('HUD: recorder footer: one mark per step, Live timestamp only, steps button kept', () => {
  const screen = read('components', 'ScenarioScreen.jsx');
  assert.match(screen, /className="caption-bar hud-recorder"/);
  assert.match(screen, /<p className="caption" aria-live="polite">\{caption\}<\/p>/);
  assert.match(screen, /marks\.map\(\(mark, i\) =>/);
  assert.match(screen, /const lastBlock = view\.mode === 'live' \? lastBlockTime\(live\.observations\) : null;/, 'no block time in Simulate');
  assert.match(screen, /viewDispatch\(\{ type: 'toggleSteps' \}\)/);
});

test('HUD: level 2 Expected ═══ Actual is decorative; level 3 "simulated" receipt distinct, no invented hash', () => {
  const steps = read('components', 'StepsLevel.jsx');
  assert.match(steps, /className=\{`step-link status-\$\{row\.status \?\? 'neutral'\}`\} aria-hidden="true"/);
  const proof = read('components', 'ProofLevel.jsx');
  assert.match(proof, /hud-receipt \$\{simulated \? 'is-sim' : 'is-live'\}/);
  assert.match(proof, /t\(simulated \? 'proof\.receipt\.kicker\.sim' : 'proof\.receipt\.kicker\.live'\)/);
  assert.match(t('proof.receipt.kicker.sim'), /no on-chain hash/);
  assert.match(proof, /<HashValue value=\{obs\?\.txHash \?\? null\} simulated=\{simulated\} \/>/);
});

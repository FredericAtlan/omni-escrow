// The 3D page (apps/web/pool-3d.html and apps/web/src/pool3d/): no hash or address in the source, one external module
// script under the same Content-Security-Policy as the cockpit, a 2D view in the DOM with its fallbacks, English text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { poolRun } from '../apps/web/src/pool3d/run-data.js';
import { readReplayOptions } from '../apps/web/src/pool3d/replay.js';
import { renderPlanView } from '../apps/web/src/pool3d/plan-view.js';
import { EXPLORERS } from '../apps/web/src/logic/explorers.js';
import { declaredGroups, LIT_CLASS, litGroups, PLAN_LABELS, renderPlanSvg } from '../apps/web/src/pool3d/blueprint.js';
import { groupsForStep, PLAN_GROUPS } from '../apps/web/src/pool3d/plan-groups.js';
import { initialRoute, medallionTitle, nextScreen, planViewReachable } from '../apps/web/src/pool3d/opening.js';
import { p4SceneModel } from '../apps/web/src/pool3d/streams-3d.js';
import { playToEnd } from '../apps/web/src/pool3d/scenarios-3d.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';

const WEB = join(ROOT, 'apps', 'web');
const POOL3D = join(WEB, 'src', 'pool3d');
const read = (...p) => readFileSync(join(...p), 'utf8');
const HTML = read(WEB, 'pool-3d.html');
const INDEX = read(WEB, 'index.html');
const MODULES = ['run-data.js', 'scene.js', 'phone.js', 'replay.js', 'main.js', 'plan-view.js', 'opening.js', 'blueprint.js'];
const sources = () => readdirSync(POOL3D).map((name) => ({ name, text: read(POOL3D, name) }));
const cspOf = (html) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)" \/>/.exec(html)?.[1];

test('the five modules of the page exist', () => {
  for (const m of MODULES) assert.ok(existsSync(join(POOL3D, m)), `${m} missing`);
});

test('no transaction hash (0x + 64 hex) and no address (0x + 40 hex) in the page or its modules', () => {
  for (const { name, text } of [...sources(), { name: 'pool-3d.html', text: HTML }]) {
    assert.doesNotMatch(text, /0x[0-9a-fA-F]{64}/, `${name}: hard-coded hash`);
    assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/, `${name}: hard-coded address`);
  }
});

test('title, one external module script, no inline script, no import map, no inline handler', () => {
  assert.match(HTML, /<title>Omni-Escrow · the pool project in 3D<\/title>/);
  const scripts = [...HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'exactly one script');
  const [, attrs, body] = scripts[0];
  assert.match(attrs, /\btype="module"/);
  assert.match(attrs, /\bsrc="\.\/src\/pool3d\/main\.js"/);
  assert.equal(body.trim(), '', 'no inline code');
  assert.doesNotMatch(HTML, /importmap/i);
  assert.doesNotMatch(HTML, /\son[a-z]+\s*=/i, 'no on* attribute');
  assert.doesNotMatch(HTML, /https?:\/\//, 'no external URL in the page');
});

test('the CSP meta of the page is the one of index.html', () => {
  const csp = cspOf(HTML);
  assert.ok(csp, 'CSP meta present, in the form the build plugin rewrites');
  assert.equal(csp, cspOf(INDEX));
  assert.equal(csp, "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'");
});

test('plan view in the DOM (it replaces the old flat view); main.js fills it from run-data.js and handles no WebGL and the Plan view button', () => {
  assert.match(HTML, /<main id="planview" aria-label="Plan view" hidden><\/main>/);
  assert.doesNotMatch(HTML, /2D view/, 'no 2D view button any more');
  assert.match(HTML, /id="plan-view"[^>]*>Plan view</);
  const main = read(POOL3D, 'main.js');
  assert.match(main, /from '\.\/run-data\.js'/);
  assert.match(main, /planView\.innerHTML = renderPlanView\(scenarioId/);
  assert.match(main, /getContext\('webgl2'\) \|\| probe\.getContext\('webgl'\)/, 'WebGL probe');
  assert.match(main, /if \(!hasWebGL\(\)\) \{ webgl = false;/, 'no WebGL: the plan view, 3D button disabled');
  // 20/11: a scene failure is now told apart from no WebGL (loadFailed: its own note and a retry button).
  assert.match(main, /console\.error\(e\); webgl = false; loadFailed = true; loading\.hidden = true; show\('plan'\);/, 'scene failure: plan view');
  assert.match(main, /getElementById\('plan-view'\)\.onclick = \(\) => go\('planView'\)/, 'user button Plan view');
  assert.match(main, /import\('\.\/replay\.js'\)/, 'three loaded only with WebGL');
  assert.doesNotMatch(main, /^import .* from 'three/m);
});

test('plan view of P1: the six rows of the real run with their 17 proof links from logic/explorers.js; fallback without WebGL', () => {
  const html = renderPlanView('P1', { webgl: true });
  assert.match(html, /<th scope="col">Stage<\/th>[\s\S]*<th scope="col">Amount<\/th>[\s\S]*<th scope="col">State<\/th>[\s\S]*<th scope="col">Proofs<\/th>[\s\S]*<tbody id="rows">/);
  const rows = [...html.matchAll(/<tr class="step-row"/g)];
  assert.equal(rows.length, 6, 'six escrows: five steps and the heating step locked again');
  assert.equal(poolRun.length, 6);
  const links = [...html.matchAll(/<a href="([^"]+)" target="_blank" rel="noopener" data-proof-link="(?:lock|approval|callback)">/g)].map((m) => m[1]);
  assert.equal(links.length, 17, 'lock, approval and callback links');
  assert.equal([...html.matchAll(/data-proof-link=/g)].length, 17, 'every proof link carries data-proof-link');
  assert.match(html, /data-plan-svg/);
  assert.match(html, /data-plan-list/);
  assert.equal([...html.matchAll(/<tr class="step-row" tabindex="0" data-step="/g)].length, 6, 'one [data-step] row per escrow');
  const expected = poolRun.flatMap((s) => [s.proofs.lock, s.proofs.approval, s.proofs.callback].filter(Boolean));
  assert.deepEqual(links, expected);
  for (const href of links) assert.ok(href.startsWith(`${EXPLORERS.sepolia}/tx/`) || href.startsWith(`${EXPLORERS.lasna}/tx/`), href);
  assert.equal(links.filter((h) => h.startsWith(EXPLORERS.lasna)).length, 6, 'one Reactive callback per escrow');
  const flat = renderPlanView('P1', { webgl: false });
  assert.match(flat, /id="plan-start" disabled/, 'no WebGL: the 3D button is disabled');
  assert.equal([...flat.matchAll(/<a href=[^>]*data-proof-link=/g)].length, 17, 'no WebGL: the same proofs');
  assert.match(flat, /<svg /, 'no WebGL: the plan is still drawn');
});

test('plan view after the choice: [data-plan-svg] declares every group and the labels, [data-plan-list]; hover lights its groups only', () => {
  const GROUPS = ['excavation', 'shell', 'plumbing', 'electrical', 'liner', 'plant-room', 'heating', 'garden'];
  for (const id of ['P1', 'P4']) {
    const html = renderPlanView(id);
    const svg = /<div class="plan-drawing" id="plan-drawing" data-plan-svg>([\s\S]*?<\/svg>)<\/div>/.exec(html)?.[1];
    assert.ok(svg, `${id}: plan SVG in [data-plan-svg]`);
    assert.deepEqual(declaredGroups(svg), GROUPS, `${id}: every group declared`);
    for (const l of PLAN_LABELS) assert.ok(svg.includes(`>${l}</text>`), `${id}: ${l}`);
    assert.match(html, /<div class="plan-right" data-plan-list>/);
    const rows = [...html.matchAll(/<tr class="step-row" tabindex="0" data-step="[^"]+" data-groups="([^"]*)"/g)].map((m) => m[1].split(' '));
    assert.equal(rows.length, id === 'P1' ? 6 : 8);
    for (const groups of rows) {
      // main.js lights a hovered row by redrawing the plan with lit = its groups.
      const lit = renderPlanSvg({ variant: 'full', lit: groups });
      const on = new Set([...lit.matchAll(new RegExp(`data-group="([^"]+)"[^>]*class="${LIT_CLASS}"`, 'g'))].map((m) => m[1]));
      assert.deepEqual(GROUPS.filter((g) => on.has(g)), GROUPS.filter((g) => groups.includes(g)), `${id}: ${groups}`);
    }
  }
  const main = read(POOL3D, 'main.js');
  assert.match(main, /row\.addEventListener\('mouseenter', \(\) => light\(groups\)\)/);
  assert.match(main, /row\.addEventListener\('touchstart', \(\) => light\(groups\)/);
});

// Run 9 on Sepolia (17/11) recorded liveScenarios.P4R: the P4 plan view shows its proofs, never 'Simulated'.
test('P4 plan view: proof links of the recorded run on every step and material, no Simulated; no 2D view in the sources', () => {
  const html = renderPlanView('P4');
  assert.doesNotMatch(html, /Simulated/);
  assert.ok([...html.matchAll(/data-proof-link=/g)].length >= 8 + 8, 'every step and every material has a proof link');
  // Full addresses only in the Addresses block (explorer links and their title), never in the steps or materials.
  assert.doesNotMatch(html.replace(/<table class="addresses"[\s\S]*?<\/table>/, '').replace(/https:\/\/[^"]+/g, ''), /0x[0-9a-fA-F]{40}/, 'no address outside the Addresses block');
  for (const { name, text } of [...sources(), { name: 'pool-3d.html', text: HTML }]) assert.ok(!text.includes('2D view'), `${name}: 2D view left`);
});

test('journey entry -> plan view -> 3D -> plan view, with the button labels; no WebGL and reduced motion keep the plan view', () => {
  let s = 'entry';
  for (const [action, want] of [['choose', 'plan'], ['start', 'scene'], ['planView', 'plan'], ['changeScenario', 'entry']]) {
    s = nextScreen(s, action); assert.equal(s, want, action);
  }
  assert.match(renderPlanView('P4'), />Replay the real run in 3D</, 'P4 replays its recorded run');
  assert.match(renderPlanView('P1'), />Replay the real run in 3D</);
  assert.match(renderPlanView('P1'), />Change scenario</);
  assert.match(HTML, />Plan view</);
  assert.match(renderPlanView('P4', { webgl: false }), /id="plan-start" disabled/);
  assert.equal(nextScreen('plan', 'start', { webgl: false }), 'plan');
  assert.equal(planViewReachable({ webgl: false }), true);
  assert.equal(planViewReachable({ webgl: true, reduced: true }), true);
  assert.deepEqual({ ...initialRoute('?scenario=P1&view=3d', { webgl: false }) }, { screen: 'plan', scenarioId: 'P1' });
});

test('B11: with WebGL the flat plan view is no screen of the journey; it stays the fallback without WebGL or under reduced motion', () => {
  const main = read(POOL3D, 'main.js');
  // 'plan' is the 3D planning (body[data-screen="scene"], the right panel) unless flat() (no WebGL or reduced motion).
  assert.match(main, /const flat = \(\) => !webgl \|\| reducedMotion;/);
  assert.match(main, /const planning3d = next === 'plan' && !flat\(\);/);
  assert.match(main, /planView\.hidden = next !== 'plan' \|\| planning3d;/);
  assert.match(main, /document\.body\.dataset\.screen = planning3d \? 'scene' : next;/);
  assert.match(HTML, /<aside id="planpanel" aria-label="Plan" hidden>/);
});

test('medallion [data-plan-medallion]: every group declared, title Plan · <step>, only the groups of the step in colour, foldable on phones', () => {
  assert.match(HTML, /<div id="medallion" data-plan-medallion hidden>/);
  const groups = groupsForStep('P4', 6);
  const svg = renderPlanSvg({ variant: 'medallion', lit: groups, title: medallionTitle('Plant room: filtration & heat pump') });
  assert.deepEqual(declaredGroups(svg), [...PLAN_GROUPS]);
  assert.deepEqual(litGroups(svg), PLAN_GROUPS.filter((g) => groups.includes(g)));
  assert.match(svg, /aria-label="Plan · Plant room: filtration &amp; heat pump"/);
  assert.match(read(POOL3D, 'opening.js'), /setMedal\(!phone\)/);
  assert.match(HTML, /#medallion\.folded \.medal-view/);
});

test('P4 scene model without WebGL: coin emitters active while a stream flows and off from the pause, counters, 8 trucks, 7 trades, Real run', () => {
  const inc = P4.incident;
  const m0 = p4SceneModel(0);
  assert.equal(m0.simulated, 'Real run', 'liveScenarios.P4R recorded (run 9 on Sepolia, 17/11)');
  assert.equal(m0.trades.length, 7);
  assert.equal(m0.trucks.length, 8);
  assert.ok(m0.emitters.every((e) => !e.active));
  const flowing = p4SceneModel(4);
  assert.equal(flowing.emitters.find((e) => e.stepId === 'excavation').active, true);
  assert.match(flowing.counters.find((c) => c.stepId === 'excavation').text, /^0\.\d{4} \/ 0\.10 test USDC$/);
  assert.equal(p4SceneModel(inc.pausedAt - 0.5).emitters.find((e) => e.stepId === 'garden').active, true);
  const paused = p4SceneModel(inc.pausedAt);
  assert.equal(paused.emitters.find((e) => e.stepId === 'garden').active, false, 'off at the pause');
  assert.equal(paused.pauseSign, 'Paused by Reactive · no check-in');
  const end = p4SceneModel(1e6);
  assert.ok(end.trucks.every((d) => d.delivered));
  assert.equal(end.finished, true);
  assert.equal(playToEnd('P1').finished, true, 'P1 still plays to its end');
});

test('replay.js reads prefers-reduced-motion, ?auto and ?speed=N; Best view and key B', () => {
  const replay = read(POOL3D, 'replay.js');
  assert.match(replay, /prefers-reduced-motion: reduce/);
  assert.match(replay, /params\.has\('auto'\)/);
  assert.match(replay, /params\.get\('speed'\)/);
  assert.match(replay, /e\.key === 'b' \|\| e\.key === 'B'/);
  assert.match(HTML, /⌖ Best view/);
  const options = readReplayOptions;
  assert.match(replay, /import\('\.\/scene\.js'\)/, 'the scene (and three) loads with the replay');
  assert.deepEqual({ ...options({ search: '?auto&speed=1.5', matchMedia: () => ({ matches: false }) }) }, { auto: true, speed: 1.5, reduced: false, music: 'afro' });
  assert.deepEqual({ ...options({ search: '', matchMedia: () => ({ matches: false }) }) }, { auto: false, speed: 1, reduced: false, music: 'afro' });
  assert.deepEqual({ ...options({ search: '?speed=-3', matchMedia: () => ({ matches: false }) }) }, { auto: false, speed: 1, reduced: false, music: 'afro' });
  const reduced = options({ search: '?auto&speed=1.5', matchMedia: (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) });
  assert.equal(reduced.reduced, true);
  assert.ok(reduced.speed >= 20, 'reduced motion: the replay jumps through');
});

test('three is imported from its package name only (aliased to apps/web/vendor/three), never from a URL', () => {
  for (const { name, text } of sources()) {
    for (const m of text.matchAll(/from '([^']+)'/g)) {
      assert.ok(m[1].startsWith('.') || /^three(\/addons\/[\w/]+\.js)?$/.test(m[1]), `${name}: unexpected import ${m[1]}`);
    }
  }
  const scene = read(POOL3D, 'scene.js');
  assert.match(scene, /from 'three\/addons\/controls\/OrbitControls\.js'/);
  assert.match(scene, /from 'three\/addons\/environments\/RoomEnvironment\.js'/);
  assert.match(scene, /from 'three\/addons\/geometries\/RoundedBoxGeometry\.js'/);
});

// Displayed text: string literals of the modules and text of the page (tags and attributes names removed).
function displayedText() {
  const strings = sources().flatMap(({ text }) => [...text.matchAll(/'([^'\\\n]*)'|`([^`]*)`/g)].map((m) => m[1] ?? m[2]));
  const page = HTML.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ');
  const attrs = [...HTML.matchAll(/(?:title|aria-label|content)="([^"]*)"/g)].map((m) => m[1]);
  return [...strings, page, ...attrs].join('\n');
}

const FRENCH_WORDS = [
  'étape', 'etape', 'propriétaire', 'proprietaire', 'artisan', 'remboursé', 'rembourse', 'retour', 'vue', 'chantier',
  'piscine', 'paiement', 'payé', 'montant', 'preuve', 'preuves', 'échéance', 'rejouer', 'meilleure', 'vers', 'avec',
  'dans', 'le', 'la', 'les', 'des', 'une', 'est', 'et', 'du', 'au',
];

test('every displayed text is in English', () => {
  const text = displayedText();
  assert.doesNotMatch(text, /[éèêëàâîïôûùüçœÉÈÊÀÇ]/, 'no French accented letter');
  const words = new Set(text.toLowerCase().split(/[^a-zà-ÿ]+/).filter(Boolean));
  for (const w of FRENCH_WORDS) assert.ok(!words.has(w), `French word: ${w}`);
  assert.match(text, /Back to the cockpit/);
  assert.match(text, /Replay the real run/);
});

test('imposed labels: the five stages and the trades', () => {
  const replay = read(POOL3D, 'replay.js');
  for (const stage of ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']) {
    assert.ok(replay.includes(`'${stage}'`) || replay.includes(`${stage}(S`), `stage animation ${stage}`);
    assert.ok(poolRun.some((s) => s.title === stage), `stage ${stage} in the run`);
  }
  for (const trade of ['Excavation crew', 'Pool builder', 'Heating installer', 'New heating installer']) {
    assert.ok(replay.includes(`'${trade}'`), `trade ${trade} in the replay`);
    assert.ok(poolRun.some((s) => s.trade === trade), `trade ${trade} in the run`);
  }
});

// B11 brief (17/11): before its stream starts, step 1 (excavation, by the day) was announced as paid by the task.
test('P4 narration: the next step says its own payment mode (by the day for a stream, by the task otherwise)', () => {
  const src = read(POOL3D, 'streams-3d.js');
  const narrate = src.slice(src.indexOf('function narrate('), src.indexOf('function update('));
  assert.match(narrate, /next\.mode === 'by-the-day'/);
  assert.match(narrate, /is paid continuously \(\$\{next\.amountLabel\}\)/);
  assert.match(narrate, /is paid per task \(\$\{next\.amountLabel\}\), once it is approved/);
});

test('the title of the chosen scenario sits under "Omni-Escrow · the pool project", top left', () => {
  const html = readFileSync(join(ROOT, 'apps', 'web', 'pool-3d.html'), 'utf8');
  assert.match(html, /<h1>Omni-Escrow · the pool project<small id="hud-scenario" class="hud-scenario"><\/small><\/h1>/);
  assert.match(html, /\.hud-scenario \{ display:block;/);
  const main = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8');
  assert.match(main, /hudScenario\.textContent = SCENARIOS_3D\[id\]\?\.choiceLabel \?\? ''/);
});

// The 3D page (apps/web/pool-3d.html and apps/web/src/pool3d/): no hash or address in the source, one external module
// script under the same Content-Security-Policy as the cockpit, a 2D view in the DOM with its fallbacks, English text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { poolRun } from '../apps/web/src/pool3d/run-data.js';
import { readReplayOptions } from '../apps/web/src/pool3d/replay.js';

const WEB = join(ROOT, 'apps', 'web');
const POOL3D = join(WEB, 'src', 'pool3d');
const read = (...p) => readFileSync(join(...p), 'utf8');
const HTML = read(WEB, 'pool-3d.html');
const INDEX = read(WEB, 'index.html');
const MODULES = ['run-data.js', 'scene.js', 'phone.js', 'replay.js', 'main.js'];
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

test('2D view in the DOM; main.js fills its table from run-data.js and handles no WebGL and the 2D toggle', () => {
  assert.match(HTML, /<main id="flat">/);
  assert.match(HTML, /<table>[\s\S]*<th scope="col">Stage<\/th>[\s\S]*<th scope="col">Amount<\/th>[\s\S]*<th scope="col">Outcome<\/th>[\s\S]*<th scope="col">Proofs<\/th>[\s\S]*<tbody id="rows"><\/tbody>/);
  assert.match(HTML, /id="toggle"[^>]*>2D view</);
  const main = read(POOL3D, 'main.js');
  assert.match(main, /from '\.\/run-data\.js'/);
  assert.match(main, /getElementById\('rows'\)\.innerHTML = RUN\.map/);
  assert.match(main, /getContext\('webgl2'\) \|\| probe\.getContext\('webgl'\)/, 'WebGL probe');
  assert.match(main, /if \(!hasWebGL\(\)\) \{ setFlat\(true\);/, 'no WebGL: 2D view');
  assert.match(main, /catch\(\(e\) => \{ console\.error\(e\); setFlat\(true\); \}\)/, 'scene failure: 2D view');
  assert.match(main, /toggle\.onclick = \(\) => setFlat\(/, 'user toggle');
  assert.match(main, /import\('\.\/replay\.js'\)/, 'three loaded only with WebGL');
  assert.doesNotMatch(main, /^import .* from 'three/m);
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
  assert.deepEqual({ ...options({ search: '?auto&speed=1.5', matchMedia: () => ({ matches: false }) }) }, { auto: true, speed: 1.5, reduced: false });
  assert.deepEqual({ ...options({ search: '', matchMedia: () => ({ matches: false }) }) }, { auto: false, speed: 1, reduced: false });
  assert.deepEqual({ ...options({ search: '?speed=-3', matchMedia: () => ({ matches: false }) }) }, { auto: false, speed: 1, reduced: false });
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

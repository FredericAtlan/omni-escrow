// The realistic people of the 3D site (apps/web/src/pool3d/people.js, apps/web/assets/people): which model each
// figure becomes, the GLB files (binary glTF 2.0, WebP textures only, light enough for the page), the vendored
// loader files listed in the vendor README, and imports that stay local (no URL).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const MODELS = ['worker-m', 'worker-f', 'worker-m2', 'owner', 'guest-f', 'guest-m', 'swim-f1', 'swim-m1', 'swim-f2', 'swim-m2', 'swim-f3'];
const SWIMMERS = MODELS.filter((m) => m.startsWith('swim-'));

/** JSON chunk of a binary glTF file. */
function glbJson(path) {
  const b = readFileSync(new URL(path, root));
  assert.equal(b.toString('latin1', 0, 4), 'glTF', `${path}: binary glTF magic`);
  assert.equal(b.readUInt32LE(4), 2, `${path}: glTF 2.0`);
  const len = b.readUInt32LE(12);
  return JSON.parse(b.toString('utf8', 20, 20 + len));
}

test('people.js: trades alternate between the two workers, the phone holder is the homeowner', async () => {
  const src = read('apps/web/src/pool3d/people.js');
  // modelFor is pure: evaluate it without three (the module imports three at the top).
  const body = src.slice(src.indexOf('export function modelFor'), src.indexOf('// Blender exports'));
  const modelFor = new Function(`${body.replace('export ', '')}; return modelFor;`)();
  assert.equal(modelFor({ vest: 0xffffff }, 0), 'worker-m');
  assert.equal(modelFor({ vest: 0xffffff }, 1), 'worker-f');
  assert.equal(modelFor({ vest: 0xffffff }, 2), 'worker-m2');
  assert.equal(modelFor({ model: 'swim-f2', print: true }), 'swim-f2');
  assert.equal(modelFor({ vest: 0xffffff, longHair: true }, 0), 'worker-f');
  assert.equal(modelFor({ tool: 'phone' }), 'owner');
  assert.equal(modelFor({ longHair: true }), 'guest-f');
});

test('people.js and scene.js: three from its package name, models by relative path, no URL', () => {
  const src = read('apps/web/src/pool3d/people.js');
  assert.doesNotMatch(src, /https?:\/\//);
  assert.match(src, /new URL\(`\.\.\/\.\.\/assets\/people\/\$\{name\}\.glb`, import\.meta\.url\)/);
  for (const m of MODELS) assert.match(src, new RegExp(`'${m}'`), `${m} is listed in SITE_PEOPLE or PARTY_PEOPLE`);
  assert.match(src, /from 'three\/addons\/loaders\/GLTFLoader\.js'/);
  assert.match(src, /from 'three\/addons\/utils\/SkeletonUtils\.js'/);
  const scene = read('apps/web/src/pool3d/scene.js');
  assert.match(scene, /import \{ loadPeople, modelFor, PARTY_PEOPLE, rigPerson, SITE_PEOPLE, syncRig \} from '\.\/people\.js'/);
  // Swimmers keep the simple figure; a failed load too.
  assert.match(scene, /if \(!kind \|\| !humans\[kind\]\) return simplePerson\(o\)/);
  assert.match(read('apps/web/src/pool3d/replay.js'), /await world\.partyReady;/);
  assert.match(read('apps/web/src/pool3d/replay.js'), /await world\.peopleReady;/);
  assert.match(read('apps/web/src/pool3d/replay.js'), /world\.syncPeople\(\);\n\s+renderer\.render\(scene, camera\);/);
});

test('adults only: every preset of the generator is at least 25 (MakeHuman age 0.5)', () => {
  const py = read('scripts/generate-people.py');
  const ages = [...py.matchAll(/"age": ([0-9.]+)/g)].map((m) => Number(m[1]));
  assert.ok(ages.length >= MODELS.length);
  assert.ok(ages.every((a) => a >= 0.5), ages.join(', '));
  assert.match(py, /assert all\(p\["macros"\]\["age"\] >= 0\.5/);
});

test('the homeowner and every party guest wear the names of the two chains on a white T-shirt', () => {
  const src = read('apps/web/src/pool3d/people.js');
  assert.match(src, /fillText\('ETHEREUM'/);
  assert.match(src, /fillText\('REACTIVE'/);
  assert.match(src, /if \(print\) chestPrint\(body, bones, g\)/);
  // At shoulder height, measured on each body (heights differ).
  assert.match(src, /bones\.upperarm_l\.getWorldPosition/);
  assert.match(read('apps/web/src/pool3d/scene.js'), /\{ print: o\.tool === 'phone' \|\| o\.print === true \}/);
  const py = read('scripts/generate-people.py');
  for (const m of ['owner', 'guest-f', 'guest-m', ...SWIMMERS]) assert.match(py, new RegExp(`"${m}": dict\\([^)]*male_casualsuit06`, 's'), `${m}: the white T-shirt`);
  for (const m of SWIMMERS) assert.match(py, new RegExp(`"${m}": dict\\([^)]*shorts=True`, 's'), `${m}: shorts`);
  assert.doesNotMatch(py, /swimsuit/);
  assert.doesNotMatch(src, /swimsuit/);
  // GLB textures are read as data: URLs: the page's CSP (img-src 'self' data:) needs no blob:.
  assert.match(src, /readAsDataURL/);
  assert.doesNotMatch(src, /createObjectURL/);
});

test('every person: binary glTF 2.0, one skin with the 53-bone rig, WebP textures only, under 2 MB', () => {
  for (const m of MODELS) {
    const path = `apps/web/assets/people/${m}.glb`;
    assert.ok(statSync(new URL(path, root)).size < 2 * 1024 * 1024, `${path} under 2 MB`);
    const j = glbJson(path);
    assert.deepEqual(j.extensionsUsed ?? [], ['EXT_texture_webp'], `${path}: no extension three would need a decoder for`);
    assert.equal(j.skins.length, 1);
    const joints = j.skins[0].joints.map((i) => j.nodes[i].name);
    assert.equal(joints.length, 53);
    for (const b of ['upperarm_l', 'upperarm_r', 'thigh_l', 'thigh_r', 'head', 'hand_l']) assert.ok(joints.includes(b), `${path}: bone ${b}`);
    assert.ok((j.images ?? []).every((im) => !im.uri), `${path}: textures embedded, nothing fetched`);
  }
  // Party guests: the white T-shirt's material, no swimsuit region.
  for (const m of [...SWIMMERS, 'guest-m', 'guest-f']) {
    const names = glbJson(`apps/web/assets/people/${m}.glb`).materials.map((x) => x.name);
    assert.ok(names.some((n) => /casualsuit06/.test(n)), `${m}: party T-shirt`);
    assert.ok(!names.includes('swimsuit'), `${m}: no swimsuit`);
  }
  const readme = read('apps/web/assets/people/README.md');
  assert.match(readme, /CC0/);
  for (const m of MODELS) assert.match(readme, new RegExp(`${m}\\.glb`));
});

test('vendored loader files are listed in the vendor README', () => {
  const readme = read('apps/web/vendor/three/README.md');
  for (const f of ['examples/jsm/loaders/GLTFLoader.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/utils/SkeletonUtils.js']) {
    assert.match(readme, new RegExp(f.replace(/[.]/g, '\\.')));
    assert.ok(statSync(new URL(`apps/web/vendor/three/${f}`, root)).size > 1000);
  }
});

// Publication airlock, final pass — history scan and coverage of the 3D page files.
// Fixture repositories live in os.tmpdir(); planted values are assembled at run time (opsec-helpers.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { scanRepository } from '../scripts/opsec/secret-scan.mjs';
import { commitAll, gitIn, initRepo, makeFixtures, put, rm, runNode, tmp } from './opsec-helpers.mjs';

const SCAN = join(ROOT, 'scripts', 'opsec', 'secret-scan.mjs');
const EMPTY = { _comment: 'empty', entries: [] };
const CONTENT_RULES = {
  hex64: 'PRIVATE_KEY_HEX64', skApi: 'SK_API_TOKEN', skOrV1: 'SK_OR_V1_TOKEN', google: 'GOOGLE_AIZA',
  github: 'GITHUB_GHP', localPath: 'LOCAL_PATH_USERS', email: 'EMAIL',
};

/** Each finding planted in its own file and its own commit, then everything removed in a last commit. */
function plantedRepo(fx) {
  const repo = initRepo();
  const planted = {};
  put(repo, 'README.md', '# fixture\n');
  commitAll(repo, 'base');
  for (const [name, rule] of Object.entries(CONTENT_RULES)) {
    const file = `src/${name}.js`;
    put(repo, file, `// fixture\nexport const v = '${fx[name]}';\n`);
    planted[rule] = { file, commit: commitAll(repo, `add ${name}`) };
  }
  put(repo, 'apps/.env', 'API_URL=local\n');
  planted.DOTENV_FILE = { file: 'apps/.env', commit: commitAll(repo, 'add env') };
  gitIn(repo, ['rm', '-q', '-r', 'src', 'apps']);
  const last = commitAll(repo, 'cleanup');
  return { repo, planted, last };
}

test('history scan — every planted finding is reported, even when it only exists in an earlier commit (file, commit, BLOCKING)', async () => {
  const fx = makeFixtures();
  const { repo, planted, last } = plantedRepo(fx);
  try {
    // The last commit holds none of them anymore.
    assert.deepEqual(gitIn(repo, ['ls-tree', '-r', '--name-only', last]).trim().split('\n'), ['README.md']);
    const r = await scanRepository({ repoDir: repo, allowlist: EMPTY });
    assert.equal(r.verdict, 'BLOCKED');
    assert.equal(r.scannedCommits, 10);
    for (const [rule, where] of Object.entries(planted)) {
      const hits = r.findings.filter((f) => f.rule === rule && f.file === where.file);
      assert.equal(hits.length, 1, `${rule} in ${where.file}`);
      assert.equal(hits[0].commit, where.commit, rule);
      assert.equal(hits[0].decision, 'BLOCKING', rule);
      if (rule !== 'DOTENV_FILE') assert.equal(hits[0].line, 2, rule);
    }
    for (const where of Object.values(planted)) assert.ok(r.scannedPaths.includes(where.file), where.file);
  } finally {
    rm(repo);
  }
});

test('history scan — CLI: exit code ≠ 0 and JSON report (--json) listing file, commit and decision, values masked', () => {
  const fx = makeFixtures();
  const { repo, planted } = plantedRepo(fx);
  const out = tmp('opsec-hist-out-');
  try {
    const allow = join(out, 'allow.json');
    writeFileSync(allow, JSON.stringify(EMPTY));
    const json = join(out, 'report', 'scan.json');
    const r = runNode(SCAN, ['--repo', repo, '--out', out, '--allowlist', allow, '--json', json]);
    assert.notEqual(r.status, 0);
    assert.equal(r.status, 1, r.stderr);
    const text = readFileSync(json, 'utf8');
    const report = JSON.parse(text);
    assert.equal(report.verdict, 'BLOCKED');
    assert.ok(report.scannedCommits >= 10 && Array.isArray(report.scannedPaths));
    for (const [rule, where] of Object.entries(planted)) {
      assert.ok(report.findings.some((f) => f.rule === rule && f.file === where.file && f.commit === where.commit && f.decision === 'BLOCKING'), rule);
    }
    for (const [name, value] of Object.entries(fx)) assert.ok(!text.includes(value), `${name} in clear`);
  } finally {
    rm(repo);
    rm(out);
  }
});

test('3D coverage — no path exemption in the secret scan: a value planted under apps/web/vendor/three/ is BLOCKING', async () => {
  const fx = makeFixtures();
  const repo = initRepo();
  try {
    put(repo, 'apps/web/vendor/three/build/three.module.js', `const k = '${fx.hex64}';\n`);
    put(repo, 'apps/web/src/pool3d/main.js', `const t = '${fx.github}';\n`);
    const c = commitAll(repo, 'vendor');
    const r = await scanRepository({ repoDir: repo, allowlist: EMPTY });
    const vendor = r.findings.find((f) => f.file === 'apps/web/vendor/three/build/three.module.js');
    assert.deepEqual([vendor.rule, vendor.commit, vendor.decision], ['PRIVATE_KEY_HEX64', c, 'BLOCKING']);
    const pool = r.findings.find((f) => f.file === 'apps/web/src/pool3d/main.js');
    assert.deepEqual([pool.rule, pool.decision], ['GITHUB_GHP', 'BLOCKING']);
  } finally {
    rm(repo);
  }
});

test('3D coverage — real repository: the 3D page, its sources, three.js and the 3D prototype are in scannedPaths, with no blocking finding', async () => {
  const r = await scanRepository({ repoDir: ROOT, includeHistory: false });
  assert.notEqual(r.verdict, 'INCOMPLETE', r.error);
  const expected = [
    'apps/web/pool-3d.html',
    'apps/web/src/pool3d/main.js',
    'apps/web/src/pool3d/phone.js',
    'apps/web/src/pool3d/replay.js',
    'apps/web/src/pool3d/run-data.js',
    'apps/web/src/pool3d/scene.js',
    'apps/web/vendor/three/build/three.module.js',
    'apps/web/vendor/three/README.md',
    'apps/web/licenses/three.LICENSE',
    'docs/design/pool-3d-prototype.html',
  ];
  for (const p of expected) assert.ok(r.scannedPaths.includes(p), `${p} not scanned`);
  const blocking = r.findings.filter((f) => f.decision === 'BLOCKING' && expected.includes(f.file));
  assert.deepEqual(blocking.map((f) => `${f.rule} ${f.file}:${f.line}`), []);
});

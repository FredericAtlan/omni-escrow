import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT, RepoError, listTrackedFiles, scanSecrets, parseBaseline, checkRepo, sha256,
} from '../scripts/check-repo.mjs';
import {
  git, gitStatus, makeRepo, makeTmpDir, write, cleanup, fakeHexKey, fakeToken, fakePemHeader,
  runCheckRepo, copyProject,
} from './helpers.mjs';

const GITIGNORE = readFileSync(join(ROOT, '.gitignore'), 'utf8');

function withRepo(fn) {
  const root = makeRepo();
  try {
    return fn(root);
  } finally {
    cleanup(root);
  }
}

test('fake secret in a tracked file at the root: detected, CLI exit code 1, value never printed', () => withRepo((root) => {
  const hex = fakeHexKey();
  write(root, 'app.js', `// configuration\nconst deployerPrivateKey = "${hex}";\n`);
  git(root, ['add', 'app.js']);
  const findings = scanSecrets({ cwd: root, baseline: [] });
  assert.deepEqual(findings, [{ file: 'app.js', line: 2, rule: 'hex-private-key', sha256: sha256(hex) }]);
  assert.ok(!JSON.stringify(findings).includes(hex));
  const r = runCheckRepo(['--cwd', root, '--secrets-only']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^app\.js:2 hex-private-key$/m);
  assert.ok(!r.stderr.includes(hex) && !r.stdout.includes(hex));
  assert.equal(runCheckRepo(['--cwd', root]).status, 1);
}));

test('rules: PEM, SECRET/API_KEY/TOKEN variables, sponsor key; no obvious false positive', () => withRepo((root) => {
  write(root, 'deploy/key.pem', `${fakePemHeader()}\nabc\n`);
  write(root, 'conf.yml', `api_key: ${fakeHexKey()}\nclient_secret = '${fakeHexKey()}'\nGITHUB_TOKEN=${fakeHexKey()}\n`);
  write(root, 'deploy.env', `GRAPH_DEPLOY_KEY=${fakeToken()}\nREACTIVE_RPC_URL=\nPUSH_ENV= # to fill in\nPUSH_ENV=<staging_or_prod>\nPUSH_ENV=<${fakeToken()}> extra\n`);
  write(root, 'config/env.example', `GRAPH_DEPLOY_KEY=${fakeToken()}\n`);
  write(root, 'notes.md', `TX_HASH=${fakeHexKey()}\nUSDC_ADDRESS_DOC=see docs\n`);
  git(root, ['add', '-A']);
  const got = scanSecrets({ cwd: root, baseline: [] }).map((f) => `${f.file}:${f.line} ${f.rule}`).sort();
  assert.deepEqual(got, [
    'conf.yml:1 hex-private-key',
    'conf.yml:2 hex-private-key',
    'conf.yml:3 hex-private-key',
    'deploy.env:1 sponsor-env-assignment',
    'deploy.env:5 sponsor-env-assignment',
    'deploy/key.pem:1 pem-private-key',
  ]);
}));

test('fake secret in a tracked file under packages/lib/: detected', () => withRepo((root) => {
  write(root, '.gitignore', GITIGNORE);
  write(root, 'packages/lib/signer.ts', `export const PRIVATE_KEY = "${fakeHexKey()}";\n`);
  git(root, ['add', '-A']);
  assert.ok(listTrackedFiles(root).includes('packages/lib/signer.ts'));
  const findings = scanSecrets({ cwd: root, baseline: [] });
  assert.deepEqual(findings.map((f) => `${f.file}:${f.line} ${f.rule}`), ['packages/lib/signer.ts:1 hex-private-key']);
  const r = runCheckRepo(['--cwd', root, '--secrets-only']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^packages\/lib\/signer\.ts:1 hex-private-key$/m);
}));

test('no folder spared: tracked files (even forced) under lib/forge-std, node_modules, out, artifacts', () => withRepo((root) => {
  write(root, '.gitignore', GITIGNORE);
  const files = ['lib/forge-std/src/Leak.sol', 'node_modules/pkg/index.js', 'out/build.json', 'artifacts/a.json', 'cache/c.txt'];
  for (const f of files) write(root, f, `// x\nconst privateKey = "${fakeHexKey()}";\n`);
  git(root, ['add', '-f', ...files]);
  const got = scanSecrets({ cwd: root, baseline: [] }).map((f) => f.file).sort();
  assert.deepEqual(got, [...files].sort());
}));

test('file ignored by .gitignore or never added: not detected', () => withRepo((root) => {
  write(root, '.gitignore', GITIGNORE);
  write(root, '.env', `DEPLOYER_PRIVATE_KEY=${fakeHexKey()}\n`);
  write(root, '.env.local', `GRAPH_DEPLOY_KEY=${fakeToken()}\n`);
  write(root, 'out/leak.json', `{"privateKey": "${fakeHexKey()}"}\n`);
  write(root, 'README.md', '# clean\n');
  git(root, ['add', '-A']);
  write(root, 'scratch.txt', `${fakePemHeader()}\n`);
  assert.deepEqual(listTrackedFiles(root).sort(), ['.gitignore', 'README.md']);
  assert.deepEqual(scanSecrets({ cwd: root, baseline: [] }), []);
  const r = runCheckRepo(['--cwd', root, '--secrets-only']);
  assert.equal(r.status, 0, r.stderr);
  git(root, ['add', 'scratch.txt']);
  assert.deepEqual(scanSecrets({ cwd: root, baseline: [] }).map((f) => f.rule), ['pem-private-key']);
}));

test('check-repo source: git ls-files is the only file source, no hard-coded exclusion', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'check-repo.mjs'), 'utf8');
  assert.match(src, /'ls-files', '-z'/);
  const subs = new Set([...src.matchAll(/\bgit\(\s*[^,()]+,\s*\[\s*'([a-z-]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...subs].sort(), ['ls-files', 'rev-parse']);
  assert.equal((src.match(/execFileSync\(/g) || []).length, 1, 'a single process call, through git()');
  assert.doesNotMatch(src, /\b(readdirSync|readdir|opendirSync|opendir|globSync|glob|walk)\b/);
  assert.doesNotMatch(src, /node_modules/);
  assert.doesNotMatch(src, /['"`]\.?\/?(lib|out|artifacts|cache|\.git|dist|build|vendor)\/?['"`]/);
  assert.doesNotMatch(src, /\b(EXCLUDE|IGNORE)[A-Z_]*\b/);
});

test('baseline {file,line,sha256}: removes only that occurrence', () => withRepo((root) => {
  const hex = fakeHexKey();
  write(root, 'keys.txt', `apiToken=${hex}\n\napiToken=${hex}\n`);
  write(root, 'other.txt', `apiToken=${hex}\n`);
  git(root, ['add', '-A']);
  const all = scanSecrets({ cwd: root, baseline: [] });
  assert.deepEqual(all.map((f) => `${f.file}:${f.line}`).sort(), ['keys.txt:1', 'keys.txt:3', 'other.txt:1']);
  const entry = { file: 'keys.txt', line: 1, sha256: sha256(hex) };
  assert.deepEqual(scanSecrets({ cwd: root, baseline: [entry] }).map((f) => `${f.file}:${f.line}`).sort(), ['keys.txt:3', 'other.txt:1']);
  assert.equal(scanSecrets({ cwd: root, baseline: [{ ...entry, sha256: sha256('other') }] }).length, 3);
  assert.equal(scanSecrets({ cwd: root, baseline: [{ ...entry, line: 2 }] }).length, 3);
  write(root, 'config/secret-scan-baseline.json', JSON.stringify([entry]));
  assert.equal(scanSecrets({ cwd: root }).length, 2, 'repository baseline loaded by default');
}));

test('baseline: exact paths only, folders and wildcards rejected; shipped baseline is empty', () => {
  const sha = sha256('x');
  assert.equal(parseBaseline([{ file: 'a/b.txt', line: 3, sha256: sha }]).size, 1);
  for (const bad of [
    { file: 'packages/*', line: 1, sha256: sha },
    { file: 'packages/lib/', line: 1, sha256: sha },
    { file: 'a.txt', sha256: sha },
    { file: 'a.txt', line: 0, sha256: sha },
    { file: 'a.txt', line: 1, sha256: 'abc' },
    { file: 'a.txt', line: 1, sha256: sha, dir: 'lib' },
  ]) {
    assert.throws(() => parseBaseline([bad]), RepoError, JSON.stringify(bad));
  }
  assert.throws(() => parseBaseline({ fingerprints: [] }), RepoError);
  assert.deepEqual(JSON.parse(readFileSync(join(ROOT, 'config/secret-scan-baseline.json'), 'utf8')), []);
});

test('shipped .gitignore: packages/lib/ never ignored; lib/forge-std, out, artifacts, .env ignored', () => withRepo((root) => {
  write(root, '.gitignore', GITIGNORE);
  const ignored = ['lib/forge-std/src/Test.sol', 'out/a.json', 'artifacts/b.json', 'cache/c.txt', '.env', '.env.local', 'node_modules/x/i.js'];
  const kept = ['packages/lib/index.ts', 'packages/lib/forge-std/x.sol', 'packages/lib/out/x.txt', 'packages/contracts/out/y.txt', 'lib/other/z.sol'];
  for (const f of [...ignored, ...kept]) write(root, f, 'x\n');
  for (const f of ignored) assert.equal(gitStatus(root, ['check-ignore', '-q', f]), 0, `${f} should be ignored`);
  for (const f of kept) assert.equal(gitStatus(root, ['check-ignore', '-q', f]), 1, `${f} must not be ignored`);
  git(root, ['add', '-A']);
  const tracked = listTrackedFiles(root);
  for (const f of kept) assert.ok(tracked.includes(f), f);
  for (const f of ignored) assert.ok(!tracked.includes(f), f);
}));

test('outside a git repository: explicit error, no disk walk; CLI exit code 1', () => {
  const dir = makeTmpDir('omni-nogit-');
  try {
    write(dir, 'leak.txt', `privateKey=${fakeHexKey()}\n`);
    assert.throws(() => listTrackedFiles(dir), (e) => e instanceof RepoError && /is not a git repository/.test(e.message));
    assert.throws(() => scanSecrets({ cwd: dir }), RepoError);
    const r = runCheckRepo(['--cwd', dir]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Error: .*is not a git repository/);
    assert.doesNotMatch(r.stderr, /leak\.txt/);
  } finally {
    cleanup(dir);
  }
  withRepo((root) => {
    mkdirSync(join(root, 'sub'));
    assert.throws(() => listTrackedFiles(join(root, 'sub')), /root of the git repository/);
  });
  assert.throws(() => listTrackedFiles(''), RepoError);
});

test('shipped repository (git-tracked copy): no secret, complete layout, CLI exit code 0; leak under packages/lib detected', () => withRepo((root) => {
  copyProject(root);
  git(root, ['add', '-A']);
  const files = listTrackedFiles(root);
  assert.ok(files.includes('packages/contracts/src/EscrowTypes.sol'));
  assert.deepEqual(scanSecrets({ cwd: root }), []);
  const report = checkRepo({ cwd: root });
  assert.equal(report.ok, true, JSON.stringify({ findings: report.findings, missing: report.missing, hardhat: report.hardhat }));
  const r = runCheckRepo(['--cwd', root]);
  assert.equal(r.status, 0, r.stderr);
  write(root, '.env', `REACTIVE_PRIVATE_KEY=${fakeHexKey()}\n`);
  git(root, ['add', '-A']);
  assert.equal(runCheckRepo(['--cwd', root]).status, 0, '.env ignored, hence not scanned');
  write(root, 'packages/lib/leak.txt', `REACTIVE_PRIVATE_KEY=${fakeToken()}\n`);
  git(root, ['add', '-A']);
  const r2 = runCheckRepo(['--cwd', root]);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /^packages\/lib\/leak\.txt:1 sponsor-env-assignment$/m);
  write(root, 'hardhat.config.js', 'module.exports = {};\n');
  git(root, ['add', 'hardhat.config.js']);
  assert.ok(checkRepo({ cwd: root }).hardhat.length > 0);
}));

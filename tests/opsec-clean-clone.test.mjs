// Clean-clone check on a fake repository with a stub command.
// This test never runs the project's full test command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { DEFAULT_TEST_CMD, GUARD_VAR, cleanCloneCheck } from '../scripts/opsec/clean-clone-check.mjs';
import { commitAll, initRepo, put, rm, tmp } from './opsec-helpers.mjs';

const NODE = JSON.stringify(process.execPath);
/** Stub command: succeeds if the given files exist in the clone (cwd), otherwise exit code 3. */
const requireFiles = (...files) => `${NODE} -e "const fs=require('fs');for(const f of ${JSON.stringify(files).replace(/"/g, "'")}){if(!fs.existsSync(f))process.exit(3)}"`;
/** Stub command that leaves a trace outside the clone: proves it was (or was not) run. */
const touch = (path) => `${NODE} -e "require('fs').writeFileSync(${JSON.stringify(path).replace(/"/g, "'")}, 'ran')"`;

/** Environment without the guard, even if these tests themselves run in a clean clone. */
function envWithoutGuard() {
  const env = { ...process.env };
  delete env[GUARD_VAR];
  return env;
}

function stubRepo() {
  const repo = initRepo();
  put(repo, '.gitignore', 'lib/\nneeded-untracked.txt\n');
  put(repo, 'needed.txt', 'tracked\n');
  put(repo, 'package.json', '{"name":"stub","private":true}\n');
  commitAll(repo, 'stub');
  return repo;
}

test('clean clone — OK verdict when the command succeeds in the clone; temporary folder removed', () => {
  const repo = stubRepo();
  try {
    const r = cleanCloneCheck({ repoDir: repo, testCmd: requireFiles('needed.txt', 'package.json'), linkDeps: [], env: envWithoutGuard() });
    assert.equal(r.verdict, 'OK', r.reason ?? '');
    assert.equal(r.exitCode, 0);
    assert.equal(r.prepared, true);
    assert.ok(r.cloneDir && !existsSync(r.cloneDir), 'clone removed');
    assert.ok(!existsSync(join(r.cloneDir, '..')), 'temporary folder removed');
  } finally {
    rm(repo);
  }
});

test('clean clone — FAILED verdict if a required file is not tracked by git (missing from the clone)', () => {
  const repo = stubRepo();
  try {
    put(repo, 'needed-untracked.txt', 'on disk, never committed\n');
    put(repo, 'not-added.txt', 'never added\n');
    for (const f of ['needed-untracked.txt', 'not-added.txt']) {
      const r = cleanCloneCheck({ repoDir: repo, testCmd: requireFiles('needed.txt', f), linkDeps: [], env: envWithoutGuard() });
      assert.equal(r.verdict, 'FAILED', f);
      assert.equal(r.exitCode, 3);
      assert.ok(!existsSync(r.cloneDir));
    }
  } finally {
    rm(repo);
  }
});

test('clean clone — offline preparation: lib/ linked from the workspace; missing dependency → FAILED, nothing run', () => {
  const repo = stubRepo();
  const trace = tmp('opsec-trace-');
  try {
    put(repo, 'lib/dep/marker.txt', 'installed\n'); // ignored by git: exists in the clone only through the link
    const ok = cleanCloneCheck({ repoDir: repo, testCmd: requireFiles('lib/dep/marker.txt'), linkDeps: ['lib'], env: envWithoutGuard() });
    assert.equal(ok.verdict, 'OK', ok.reason ?? '');
    assert.ok(ok.notes.some((n) => n.startsWith('lib/ linked')));
    assert.ok(existsSync(join(repo, 'lib', 'dep', 'marker.txt')), 'cleanup does not follow the link to the workspace');

    const sentinel = join(trace, 'sentinel.txt');
    const missing = cleanCloneCheck({ repoDir: repo, testCmd: touch(sentinel), linkDeps: ['lib', 'node_modules'], env: envWithoutGuard() });
    assert.equal(missing.verdict, 'FAILED');
    assert.equal(missing.prepared, false);
    assert.match(missing.reason, /node_modules\/.*no download attempted/);
    assert.equal(existsSync(sentinel), false, 'command not run');
    assert.ok(!existsSync(missing.cloneDir));
  } finally {
    rm(repo);
    rm(trace);
  }
});

test('clean clone — guard: OPSEC_CLEAN_CLONE_ACTIVE=1 → SKIPPED_RECURSION, nothing cloned or run', () => {
  const repo = stubRepo();
  const trace = tmp('opsec-trace-');
  try {
    const sentinel = join(trace, 'sentinel.txt');
    const r = cleanCloneCheck({ repoDir: repo, testCmd: touch(sentinel), linkDeps: [], env: { ...envWithoutGuard(), [GUARD_VAR]: '1' } });
    assert.equal(r.verdict, 'SKIPPED_RECURSION');
    assert.equal(r.cloneDir, null);
    assert.equal(r.exitCode, null);
    assert.equal(existsSync(sentinel), false);
    // Control: without the guard, the same command does run, with the guard set for its children.
    const ran = cleanCloneCheck({ repoDir: repo, testCmd: `${touch(sentinel)} && ${NODE} -e "process.exit(process.env.${GUARD_VAR}==='1'?0:4)"`, linkDeps: [], env: envWithoutGuard() });
    assert.equal(ran.verdict, 'OK', ran.reason ?? '');
    assert.equal(readFileSync(sentinel, 'utf8'), 'ran');
  } finally {
    rm(repo);
    rm(trace);
  }
});

test('clean clone — default command = project test command; non-git folder → FAILED', () => {
  assert.ok(DEFAULT_TEST_CMD.startsWith('forge test -vv && node --test && '));
  assert.match(DEFAULT_TEST_CMD, /graph codegen && \.\.\/\.\.\/node_modules\/\.bin\/graph build/);
  assert.match(DEFAULT_TEST_CMD, /vite build --configLoader runner/);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['opsec:clean-clone'], 'node scripts/opsec/clean-clone-check.mjs');
  const dir = tmp('opsec-nogit-');
  try {
    const r = cleanCloneCheck({ repoDir: dir, testCmd: 'exit 0', linkDeps: [], env: envWithoutGuard() });
    assert.equal(r.verdict, 'FAILED');
  } finally {
    rm(dir);
  }
});

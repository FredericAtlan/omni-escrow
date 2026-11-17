// Publication airlock, final pass — clean clone statuses: prepare ok / skipped-offline, test ok / failed,
// temporary folder removed, source repository untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cleanCloneCheck } from '../scripts/opsec/clean-clone-check.mjs';
import { commitAll, fingerprint, gitIn, initRepo, put, rm } from './opsec-helpers.mjs';

function fixture() {
  const repo = initRepo();
  put(repo, 'a.txt', 'a\n');
  put(repo, 'remappings.txt', '');
  commitAll(repo, 'fixture');
  return repo;
}

test('clean clone — clone, offline preparation ok, test command run: statuses reported, temp folder removed, repo unchanged', () => {
  const repo = fixture();
  try {
    const status = gitIn(repo, ['status', '--porcelain']);
    const files = fingerprint(repo);
    const ok = cleanCloneCheck({ repoDir: repo, testCmd: 'test -f a.txt', linkDeps: [], env: {} });
    assert.deepEqual([ok.prepare, ok.test, ok.verdict], ['ok', 'ok', 'OK']);
    assert.ok(ok.clonedTo && !ok.clonedTo.startsWith(repo));
    assert.equal(ok.cleanedUp, true);
    assert.equal(existsSync(ok.clonedTo), false);
    const ko = cleanCloneCheck({ repoDir: repo, testCmd: 'test -f missing.txt', linkDeps: [], env: {} });
    assert.deepEqual([ko.prepare, ko.test, ko.verdict], ['ok', 'failed', 'FAILED']);
    assert.equal(existsSync(ko.clonedTo), false);
    assert.equal(gitIn(repo, ['status', '--porcelain']), status);
    assert.deepEqual(fingerprint(repo), files);
  } finally {
    rm(repo);
  }
});

test('clean clone — a dependency that would need the network: prepare "skipped-offline", never "ok", nothing reported as passed', () => {
  const repo = fixture();
  try {
    const r = cleanCloneCheck({ repoDir: repo, testCmd: 'true', linkDeps: ['lib'], env: {} });
    assert.equal(r.prepare, 'skipped-offline');
    assert.notEqual(r.test, 'ok');
    assert.equal(r.verdict, 'FAILED');
    assert.match(r.reason, /no download attempted/);
    assert.equal(r.cleanedUp, true);
    assert.equal(gitIn(repo, ['status', '--porcelain']), '');
  } finally {
    rm(repo);
  }
});

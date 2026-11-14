import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, REQUIRED_PATHS } from '../scripts/check-repo.mjs';

const WORKSPACES = ['apps/web', 'packages/contracts', 'packages/reactive', 'packages/subgraph', 'packages/notifier'];

function readJson(rel) {
  return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
}

test('root package.json: private:true, apps/* and packages/* workspaces, node scripts only', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.private, true);
  assert.ok(Array.isArray(pkg.workspaces));
  assert.ok(pkg.workspaces.includes('apps/*'));
  assert.ok(pkg.workspaces.includes('packages/*'));
  for (const s of ['check:repo', 'checklist', 'scan:secrets']) assert.ok(pkg.scripts[s], `script ${s} missing`);
  for (const [name, cmd] of Object.entries(pkg.scripts)) assert.match(cmd, /^node /, `script ${name} is not a node script`);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

test('every workspace has a private package.json and a README.md', () => {
  for (const ws of WORKSPACES) {
    assert.ok(statSync(join(ROOT, ws)).isDirectory(), `${ws} missing`);
    assert.ok(existsSync(join(ROOT, ws, 'README.md')), `${ws}/README.md missing`);
    const pkg = readJson(`${ws}/package.json`);
    assert.equal(pkg.private, true, `${ws} must be private`);
    assert.match(pkg.name, /^@omni-escrow\//);
  }
});

test('top-level folders of the monorepo', () => {
  for (const d of ['apps', 'packages', 'config', 'docs', 'scripts', 'tests']) {
    assert.ok(statSync(join(ROOT, d)).isDirectory(), `${d}/ missing`);
  }
});

test('the contracts workspace delegates to forge', () => {
  const pkg = readJson('packages/contracts/package.json');
  assert.ok(Object.keys(pkg.scripts).length > 0);
  for (const cmd of Object.values(pkg.scripts)) assert.match(cmd, /^forge /);
});

test('layout: every path required by check-repo exists', () => {
  const missing = REQUIRED_PATHS.filter((p) => !existsSync(join(ROOT, p)));
  assert.deepEqual(missing, []);
});

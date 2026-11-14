// Shared test utilities (not run as a test: does not match *.test.mjs).
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { ROOT, gitEnv } from '../scripts/check-repo.mjs';

/** Isolated git environment: global and system config neutralized (excludesFile, hooks, signing). */
export const TEST_ENV = { ...gitEnv(), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };

export function git(cwd, args) {
  return execFileSync('git', args, { cwd, env: TEST_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function gitStatus(cwd, args) {
  return spawnSync('git', args, { cwd, env: TEST_ENV, encoding: 'utf8' }).status;
}

export function makeTmpDir(prefix = 'omni-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function makeRepo() {
  const root = makeTmpDir('omni-repo-');
  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'omni-test']);
  git(root, ['config', 'user.email', 'omni-test@example.invalid']);
  return root;
}

export function write(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

export function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

/** Fake secrets generated at run time: no plaintext value in the sources. */
export function fakeHexKey() {
  return '0x' + randomBytes(32).toString('hex');
}

export function fakeToken() {
  return randomBytes(20).toString('hex');
}

export function fakePemHeader() {
  return ['-----BEGIN', 'EC', 'PRIVATE', 'KEY-----'].join(' ');
}

export function runCheckRepo(args) {
  return spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-repo.mjs'), ...args], { encoding: 'utf8', env: TEST_ENV });
}

/** Shipped project files copied into a temporary repository (fixed list, specific to the test). */
export const PROJECT_ENTRIES = [
  'README.md', 'package.json', 'foundry.toml', 'remappings.txt', '.gitignore',
  'config', 'scripts', 'tests', 'packages', 'apps', 'docs/CHECKLIST_KEYS.md',
];

export function copyProject(dest) {
  for (const e of PROJECT_ENTRIES) {
    const to = join(dest, e);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(ROOT, e), to, { recursive: true });
  }
}

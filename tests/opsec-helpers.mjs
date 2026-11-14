// Helpers for the OpSec airlock tests. Not a test file (name outside the *.test.mjs pattern).
// Repositories are created by git init in os.tmpdir(), with a fake @example.invalid identity passed through
// process environment variables: nothing is written to any git configuration, global or local.
// Sensitive fixture values are assembled at run time: no detectable literal in this file.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { TEST_ENV } from './helpers.mjs';

export const FAKE_IDENTITY = {
  GIT_AUTHOR_NAME: 'opsec-fixture',
  GIT_AUTHOR_EMAIL: ['opsec-fixture', 'example.invalid'].join('@'),
  GIT_COMMITTER_NAME: 'opsec-fixture',
  GIT_COMMITTER_EMAIL: ['opsec-fixture', 'example.invalid'].join('@'),
};

export function tmp(prefix = 'opsec-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function rm(dir) {
  rmSync(dir, { recursive: true, force: true });
}

export function gitIn(cwd, args, extraEnv = {}) {
  return execFileSync('git', args, { cwd, env: { ...TEST_ENV, ...FAKE_IDENTITY, ...extraEnv }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function initRepo() {
  const dir = tmp('opsec-repo-');
  gitIn(dir, ['init', '-q', '-b', 'main']);
  return dir;
}

export function put(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

export function commitAll(root, message, extraEnv = {}) {
  gitIn(root, ['add', '-A']);
  gitIn(root, ['commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', message], extraEnv);
  return gitIn(root, ['rev-parse', 'HEAD']).trim();
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function alnum(n) {
  const bytes = randomBytes(n);
  return [...bytes].map((b) => ALNUM[b % ALNUM.length]).join('');
}

/** Fake secrets and personal data, built at run time. */
export function makeFixtures() {
  return {
    hex64: '0x' + randomBytes(32).toString('hex'),
    skApi: ['sk', alnum(40)].join('-'),
    skOrV1: [['sk', 'or', 'v1'].join('-'), randomBytes(32).toString('hex')].join('-'),
    google: ['A', 'Iza', alnum(35)].join(''),
    github: ['gh', 'p_', alnum(36)].join(''),
    localPath: ['', 'Users', `person${alnum(6)}`, 'projects', 'key.txt'].join('/'),
    email: [`dev.${alnum(6).toLowerCase()}`, 'mail-fixture.org'].join('@'),
  };
}

export function runNode(script, args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [script, ...args], { cwd, env: { ...TEST_ENV, ...env }, encoding: 'utf8', timeout: 120000 });
}

/** Fingerprint of every file in a folder (except .git): path -> sha256. */
export function fingerprint(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name === '.git') continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p).split(sep).join('/')] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

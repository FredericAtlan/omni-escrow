// OpSec airlock — read-only git access, shared by the airlock scripts.
// Only process spawned: git (spawnSync, no shell). No network subcommand is used.
// Global and system configuration neutralized: the result does not depend on the machine (hooks, aliases, excludesFile).
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { resolve } from 'node:path';

const REDIRECT_VARS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
];

/** Git subcommands allowed in the airlock (local reads, local clone, archive). */
export const ALLOWED_SUBCOMMANDS = new Set(['rev-parse', 'log', 'ls-tree', 'cat-file', 'ls-files', 'archive', 'clone', 'status']);

export class GitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GitError';
  }
}

/** Isolated git environment: only `cwd` designates the repository, user configuration ignored, no prompt. */
export function isolatedGitEnv(base = process.env) {
  const env = { ...base };
  for (const v of REDIRECT_VARS) delete env[v];
  env.GIT_CONFIG_GLOBAL = devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  return env;
}

/** Runs git; returns { status, stdout (Buffer), stderr (string) }. Throws if the subcommand is not allowed. */
export function runGit(cwd, args, { input, env } = {}) {
  const sub = args[0];
  if (!ALLOWED_SUBCOMMANDS.has(sub)) throw new GitError(`git subcommand refused by the airlock: ${sub}`);
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd,
    env: env ?? isolatedGitEnv(),
    input,
    maxBuffer: 4 * 1024 * 1024 * 1024,
  });
  if (r.error) throw new GitError(`git ${sub} failed to start: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8') };
}

/** Like runGit, but throws a GitError if git exits with an error. */
export function git(cwd, args, opts) {
  const r = runGit(cwd, args, opts);
  if (r.status !== 0) throw new GitError(`git ${args[0]} failed (${r.status}): ${r.stderr.trim().split('\n')[0] ?? ''}`);
  return r.stdout;
}

/** True if `dir` is exactly the root of a git repository (never an enclosing parent folder). */
export function isRepoRoot(dir) {
  let top;
  try {
    const r = runGit(resolve(dir), ['rev-parse', '--show-toplevel']);
    if (r.status !== 0) return false;
    top = r.stdout.toString('utf8').trim();
    return realpathSync(resolve(dir)) === realpathSync(top);
  } catch {
    return false;
  }
}

/**
 * Tracked files of the working tree, relative to the root; with untracked=true, also the untracked, non-ignored
 * files (those a "git add -A" would add).
 */
export function listWorktreeFiles(repoDir, paths = [], { untracked = false } = {}) {
  const args = ['ls-files', '-z', '--cached'];
  if (untracked) args.push('--others', '--exclude-standard');
  if (paths.length > 0) args.push('--', ...paths);
  const out = git(repoDir, args).toString('utf8');
  return [...new Set(out.split('\0').filter((p) => p.length > 0))].sort();
}

/** Batched read of git objects (cat-file --batch); returns Map<oid, Buffer>. */
export function readBlobs(repoDir, oids, chunk = 400) {
  const out = new Map();
  for (let i = 0; i < oids.length; i += chunk) {
    const part = oids.slice(i, i + chunk);
    const buf = git(repoDir, ['cat-file', '--batch'], { input: part.join('\n') + '\n' });
    let off = 0;
    while (off < buf.length) {
      const nl = buf.indexOf(0x0a, off);
      if (nl < 0) break;
      const header = buf.subarray(off, nl).toString('utf8').split(' ');
      off = nl + 1;
      if (header[1] === 'missing' || header.length < 3) continue;
      const size = Number(header[2]);
      out.set(header[0], buf.subarray(off, off + size));
      off += size + 1;
    }
  }
  return out;
}

/** True if the content looks binary (null byte within the first 8000 bytes, like git). */
export function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

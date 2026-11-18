// Start commit of this working copy, for the tests that check frozen files. The worktree is created on the commit the
// current work starts from, so the oldest entry of the HEAD reflog of this worktree is that commit; every later commit
// sits on top of it. `git diff <base>` then compares that start with the working tree, committed changes included.
// Not a test file (no .test.mjs suffix).
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const git = (args) => execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] });

/** { git: false } without git (exported tree); otherwise { git: true, base: sha }. */
export function startCommit() {
  try {
    git(['rev-parse', '--git-dir']);
  } catch {
    return Object.freeze({ git: false, base: null });
  }
  // Only a linked worktree (a pass's working copy: its git dir differs from the common one) has a start commit. In the
  // main checkout the reflog goes back to the repository's first days, so the base is HEAD: the frozen paths must then
  // have no uncommitted change, and the fixed fingerprints of the tests still catch any committed one.
  let base = null;
  const dir = (flag) => git(['rev-parse', flag]).toString('utf8').trim();
  const worktree = (() => {
    try {
      return realpathSync(resolve(ROOT, dir('--git-dir'))) !== realpathSync(resolve(ROOT, dir('--git-common-dir')));
    } catch {
      return false;
    }
  })();
  if (worktree) {
    try {
      const list = git(['reflog', 'show', '--format=%H', 'HEAD']).toString('utf8').split('\n').filter(Boolean);
      base = list.at(-1) ?? null;
    } catch {
      base = null;
    }
  }
  if (!base) base = git(['rev-parse', 'HEAD']).toString('utf8').trim();
  return Object.freeze({ git: true, base });
}

/** Tracked files that differ between the base and the working tree, and new untracked files, under the paths. */
export function changedSince(base, paths) {
  const diff = git(['diff', '--name-only', base, '--', ...paths]).toString('utf8').split('\n').filter(Boolean);
  const added = git(['ls-files', '-o', '--exclude-standard', '--', ...paths]).toString('utf8').split('\n').filter(Boolean);
  return [...diff, ...added];
}

/** Bytes of a file at the base commit. */
export function fileAt(base, path) {
  return git(['show', `${base}:${path}`]);
}

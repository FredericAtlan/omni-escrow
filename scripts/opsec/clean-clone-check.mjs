#!/usr/bin/env node
// OpSec airlock — installation check from a clean clone, offline.
// 1) LOCAL git clone of the workspace into a temporary folder (only committed files are there: a required but
//    untracked file makes the command fail);
// 2) offline preparation: links to lib/ and node_modules/ already installed in the workspace, then the @reactive/
//    remapping added by the project setup. A missing dependency yields FAILED with its reason, without any
//    download attempt;
// 3) test command (the project's default) run in the clone with OPSEC_CLEAN_CLONE_ACTIVE=1;
// 4) verdict, then removal of the temporary folder (unless --keep).
// Anti-recursion guard: if OPSEC_CLEAN_CLONE_ACTIVE=1 is already set, nothing is run (SKIPPED_RECURSION).
//
// CLI: node scripts/opsec/clean-clone-check.mjs [--repo <dir>] [--test-cmd "<cmd>"] [--keep]
// Exit codes: 0 = OK or SKIPPED_RECURSION; 1 = FAILED; 2 = error.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT, isMainModule } from './secret-scan.mjs';
import { isRepoRoot, runGit } from './git.mjs';

export const GUARD_VAR = 'OPSEC_CLEAN_CLONE_ACTIVE';

/** Default test command of the project. */
export const DEFAULT_TEST_CMD =
  'forge test -vv && node --test && (test ! -f packages/subgraph/subgraph.yaml || (cd packages/subgraph && ../../node_modules/.bin/graph codegen && ../../node_modules/.bin/graph build)) && (test ! -f apps/web/vite.config.js -a ! -f apps/web/vite.config.ts || (cd apps/web && ../../node_modules/.bin/vite build --configLoader runner))';

/** Remapping added by the project setup when reactive-lib-omni is present. */
export const REACTIVE_REMAPPING = '@reactive/=lib/reactive-lib-omni/';

function offlinePrepare({ repoDir, cloneDir, linkDeps }) {
  const notes = [];
  for (const dep of linkDeps) {
    const src = join(repoDir, dep);
    if (!existsSync(src)) {
      return { prepared: false, reason: `dependency missing in the workspace: ${dep}/ (no download attempted; run the project setup first)`, notes };
    }
    const dst = join(cloneDir, dep);
    if (existsSync(dst)) {
      notes.push(`${dep}/ already present in the clone (tracked by git): not linked`);
      continue;
    }
    symlinkSync(realpathSync(src), dst, 'dir');
    notes.push(`${dep}/ linked to the existing installation`);
  }
  const remap = join(cloneDir, 'remappings.txt');
  if (existsSync(join(cloneDir, 'lib', 'reactive-lib-omni')) && existsSync(remap)) {
    const text = readFileSync(remap, 'utf8');
    if (!/^@reactive\//m.test(text)) {
      appendFileSync(remap, `${text.endsWith('\n') || text === '' ? '' : '\n'}${REACTIVE_REMAPPING}\n`);
      notes.push('@reactive/ remapping added (offline preparation)');
    }
  }
  return { prepared: true, reason: null, notes };
}

/**
 * Clean clone + test command. Returns { cloneDir, prepared, exitCode, verdict: 'OK' | 'FAILED' | 'SKIPPED_RECURSION', reason, notes }.
 * env: reference environment (process.env by default); it carries the anti-recursion guard.
 */
export function cleanCloneCheck({ repoDir = ROOT, testCmd = DEFAULT_TEST_CMD, linkDeps = ['lib', 'node_modules'], keep = false, env = process.env, timeoutMs = 30 * 60 * 1000 } = {}) {
  if (env[GUARD_VAR] === '1') {
    return { cloneDir: null, prepared: false, exitCode: null, verdict: 'SKIPPED_RECURSION', reason: `${GUARD_VAR}=1: check already running, nothing is started again`, notes: [] };
  }
  const source = resolve(repoDir);
  if (!isRepoRoot(source)) {
    return { cloneDir: null, prepared: false, exitCode: null, verdict: 'FAILED', reason: `${source} is not the root of a git repository`, notes: [] };
  }
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'opsec-clean-clone-')));
  const cloneDir = join(work, 'repo');
  try {
    const clone = runGit(work, ['clone', '--quiet', '--no-hardlinks', source, cloneDir]);
    if (clone.status !== 0) {
      return { cloneDir, prepared: false, exitCode: clone.status, verdict: 'FAILED', reason: `local git clone failed: ${clone.stderr.trim().split('\n')[0] ?? ''}`, notes: [] };
    }
    const prep = offlinePrepare({ repoDir: source, cloneDir, linkDeps });
    if (!prep.prepared) return { cloneDir, prepared: false, exitCode: null, verdict: 'FAILED', reason: prep.reason, notes: prep.notes };
    const r = spawnSync(testCmd, {
      cwd: cloneDir,
      shell: true,
      env: { ...env, [GUARD_VAR]: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
      timeout: timeoutMs,
    });
    const exitCode = r.status ?? 1;
    const tail = `${r.stdout?.toString('utf8') ?? ''}${r.stderr?.toString('utf8') ?? ''}`.trim().split('\n').slice(-15).join('\n');
    return {
      cloneDir,
      prepared: true,
      exitCode,
      verdict: exitCode === 0 ? 'OK' : 'FAILED',
      reason: exitCode === 0 ? null : r.error ? `command interrupted: ${r.error.message}` : `test command failed (code ${exitCode})`,
      notes: prep.notes,
      outputTail: tail,
    };
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true });
  }
}

export function main(argv) {
  try {
    const opts = { repoDir: ROOT, testCmd: DEFAULT_TEST_CMD, keep: false };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--keep') opts.keep = true;
      else if (a === '--repo' || a === '--test-cmd') {
        const v = argv[++i];
        if (!v) throw new Error(`${a} requires a value`);
        if (a === '--repo') opts.repoDir = resolve(v);
        else opts.testCmd = v;
      } else throw new Error(`unknown argument: ${a}`);
    }
    const r = cleanCloneCheck(opts);
    process.stdout.write(`Clean clone: ${r.verdict}${r.reason ? ` — ${r.reason}` : ''}\n`);
    for (const n of r.notes) process.stdout.write(`  · ${n}\n`);
    if (r.verdict === 'FAILED' && r.outputTail) process.stdout.write(`${r.outputTail}\n`);
    if (opts.keep && r.cloneDir) process.stdout.write(`Clone kept: ${r.cloneDir}\n`);
    return r.verdict === 'FAILED' ? 1 : 0;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));

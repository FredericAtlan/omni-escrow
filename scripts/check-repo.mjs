#!/usr/bin/env node
// Repository check: monorepo layout, no Hardhat, no secrets.
// Single source of scanned files: `git ls-files -z` run at the repository root.
// No list of excluded folders: every tracked file is read, wherever it lives; an ignored or never-added
// file is never read. Only exemption: a {file, line, sha256} entry of the baseline.
// CLI: node scripts/check-repo.mjs [--cwd <dir>] [--baseline <file.json>] [--secrets-only]
// Output: exit code 0 when everything is clean, 1 otherwise; one "file:line rule" line per leak on stderr.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE_PATH = 'config/secret-scan-baseline.json';
export const SPONSORS_PATH = 'config/sponsors.json';
export const ENV_TEMPLATE_PATH = 'config/env.example';

/** Expected monorepo layout (checked on disk, relative to the repository root). */
export const REQUIRED_PATHS = [
  'package.json',
  'foundry.toml',
  'remappings.txt',
  '.gitignore',
  'README.md',
  'config/sponsors.json',
  'config/env.example',
  'config/secret-scan-baseline.json',
  'docs/CHECKLIST_KEYS.md',
  'scripts/generate-checklist.mjs',
  'scripts/check-repo.mjs',
  'scripts/setup-forge-std.mjs',
  'packages/contracts/package.json',
  'packages/contracts/README.md',
  'packages/contracts/src/EscrowTypes.sol',
  'packages/contracts/test/EscrowTypes.t.sol',
  'packages/contracts/templates/EscrowTypes.forge-std.t.sol.tmpl',
  'packages/reactive/package.json',
  'packages/reactive/README.md',
  'packages/subgraph/package.json',
  'packages/subgraph/README.md',
  'packages/notifier/package.json',
  'packages/notifier/README.md',
  'apps/web/package.json',
  'apps/web/README.md',
];

export class RepoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RepoError';
  }
}

const GIT_REDIRECT_VARS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
];

/** Git environment without any variable that would redirect to another repository: only `cwd` counts. */
export function gitEnv(base = process.env) {
  const env = { ...base };
  for (const v of GIT_REDIRECT_VARS) delete env[v];
  return env;
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1024 * 1024 * 1024,
  });
}

export function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/**
 * Paths tracked by git, relative to the root. Throws an explicit RepoError when `cwd` is not the root
 * of a git repository: never falls back to walking the disk.
 */
export function listTrackedFiles(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new RepoError('listTrackedFiles: cwd is required');
  const root = resolve(cwd);
  if (!existsSync(root)) throw new RepoError(`${root}: folder not found`);
  let top;
  try {
    top = git(root, ['rev-parse', '--show-toplevel']).toString('utf8').trim();
  } catch {
    throw new RepoError(`${root} is not a git repository: git ls-files unavailable, no file scanned`);
  }
  let a;
  let b;
  try {
    a = realpathSync(root);
    b = realpathSync(top);
  } catch (err) {
    throw new RepoError(`${root}: unreadable path (${err.message})`);
  }
  if (a !== b) throw new RepoError(`${root} is not the root of the git repository (root: ${top})`);
  let out;
  try {
    out = git(root, ['ls-files', '-z']).toString('utf8');
  } catch (err) {
    throw new RepoError(`git ls-files failed in ${root} (${err.message})`);
  }
  return [...new Set(out.split('\0').filter((p) => p.length > 0))];
}

// ---------- Rules ----------

const HEX_ASSIGN_RE =
  /([A-Za-z0-9_]*(?:PRIVATE_?KEY|SECRET|API_?KEY|TOKEN)[A-Za-z0-9_]*)["'`]?\s*[:=]\s*["'`]?(0x[0-9a-fA-F]{64})(?![0-9a-fA-F])/gi;
const PEM_RE = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g;
const ENV_ASSIGN_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

export const RULES = [
  {
    id: 'hex-private-key',
    find(line) {
      return [...line.matchAll(HEX_ASSIGN_RE)].map((m) => m[2]);
    },
  },
  {
    id: 'pem-private-key',
    find(line) {
      return [...line.matchAll(PEM_RE)].map((m) => m[0]);
    },
  },
  {
    // Non-empty assignment of a key declared in sponsors.json, except in the config/env.example template and except a
    // value that is entirely a <PLACEHOLDER>.
    id: 'sponsor-env-assignment',
    appliesTo: (file) => file !== ENV_TEMPLATE_PATH,
    find(line, ctx) {
      const m = ENV_ASSIGN_RE.exec(line);
      if (!m || !ctx.sponsorKeys.has(m[1])) return [];
      let v = m[2].trim();
      if (v === '' || v.startsWith('#')) return [];
      v = v.replace(/^(["'])(.*)\1$/, '$2').trim();
      // A value that is entirely a <PLACEHOLDER> is a template to fill in, not a secret.
      if (/^<[^<>\s]+>$/.test(v)) return [];
      return v === '' ? [] : [line.trim()];
    },
  },
];

/** Scans a text; returns findings {file, line, rule, sha256} without the detected value. */
export function scanText(file, text, { sponsorKeys = new Set() } = {}) {
  const ctx = { sponsorKeys };
  const active = RULES.filter((r) => !r.appliesTo || r.appliesTo(file));
  const findings = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    for (const rule of active) {
      for (const match of rule.find(line, ctx)) {
        findings.push({ file, line: i + 1, rule: rule.id, sha256: sha256(match) });
      }
    }
  });
  return findings;
}

// ---------- Baseline ----------

/** Validates a baseline (array of {file, line, sha256} entries); returns the set of accepted keys. */
export function parseBaseline(value) {
  if (!Array.isArray(value)) throw new RepoError('invalid baseline: array expected');
  const errors = [];
  const set = new Set();
  value.forEach((e, i) => {
    const at = `baseline[${i}]`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) {
      errors.push(`${at}: object expected`);
      return;
    }
    for (const k of Object.keys(e)) {
      if (k !== 'file' && k !== 'line' && k !== 'sha256') errors.push(`${at}: field "${k}" rejected`);
    }
    const okFile =
      typeof e.file === 'string' && e.file.length > 0 && !/[*?[\]{}\\]/.test(e.file) &&
      !e.file.endsWith('/') && !isAbsolute(e.file) && !e.file.split('/').includes('..');
    if (!okFile) errors.push(`${at}: file must be an exact file path (no folder, no wildcard)`);
    if (!Number.isInteger(e.line) || e.line < 1) errors.push(`${at}: line must be an integer >= 1`);
    if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) errors.push(`${at}: sha256 must be hex (64 lowercase characters)`);
    set.add(`${e.file}\0${e.line}\0${e.sha256}`);
  });
  if (errors.length > 0) throw new RepoError(`invalid baseline: ${errors.join('; ')}`);
  return set;
}

export function readBaselineFile(path) {
  if (!existsSync(path)) return [];
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new RepoError(`baseline ${path} unreadable (${err.message})`);
  }
}

/** Sponsor key names: config/sponsors.json of the scanned repository, otherwise the project's own. */
export function loadSponsorKeys(root) {
  for (const base of [root, ROOT]) {
    const p = join(base, SPONSORS_PATH);
    if (!existsSync(p)) continue;
    let cfg;
    try {
      cfg = JSON.parse(readFileSync(p, 'utf8'));
    } catch (err) {
      throw new RepoError(`${p}: unreadable JSON (${err.message})`);
    }
    const keys = new Set();
    for (const s of Array.isArray(cfg?.sponsors) ? cfg.sponsors : []) {
      for (const k of Array.isArray(s?.keys) ? s.keys : []) {
        if (typeof k?.env === 'string' && k.env.length > 0) keys.add(k.env);
      }
    }
    return keys;
  }
  return new Set();
}

// ---------- Checks ----------

/**
 * Scans the files tracked by git (and only those).
 * baseline: array of {file, line, sha256}; defaults to the repository's config/secret-scan-baseline.json if present.
 */
export function scanSecrets({ cwd = process.cwd(), baseline, sponsorKeys } = {}) {
  const root = resolve(cwd);
  const files = listTrackedFiles(root);
  const allowed = parseBaseline(baseline === undefined ? readBaselineFile(join(root, BASELINE_PATH)) : baseline);
  const keys = sponsorKeys ? new Set(sponsorKeys) : loadSponsorKeys(root);
  const findings = [];
  const seen = new Set();
  for (const file of files) {
    let buf;
    try {
      const abs = join(root, file);
      if (!lstatSync(abs).isFile()) continue;
      buf = readFileSync(abs);
    } catch {
      continue;
    }
    if (buf.includes(0)) continue;
    for (const f of scanText(file, buf.toString('utf8'), { sponsorKeys: keys })) {
      if (allowed.has(`${f.file}\0${f.line}\0${f.sha256}`)) continue;
      const id = `${f.file}\0${f.line}\0${f.rule}\0${f.sha256}`;
      if (seen.has(id)) continue;
      seen.add(id);
      findings.push(f);
    }
  }
  return findings;
}

/** Tracked files that reveal Hardhat (configuration, or a package.json that references it). */
export function checkHardhat(root, files) {
  const problems = [];
  for (const f of files) {
    const name = basename(f);
    if (/^hardhat\.config\./i.test(name)) problems.push(`${f}: Hardhat configuration not allowed (Foundry only)`);
    if (name === 'package.json') {
      let text = '';
      try {
        text = readFileSync(join(root, f), 'utf8');
      } catch {
        continue;
      }
      if (/hardhat|@nomicfoundation\//i.test(text)) problems.push(`${f}: Hardhat reference not allowed (Foundry only)`);
    }
  }
  return problems;
}

export function checkRepo({ cwd = process.cwd(), baseline, secretsOnly = false } = {}) {
  const root = resolve(cwd);
  const files = listTrackedFiles(root);
  const findings = scanSecrets({ cwd: root, baseline });
  const missing = secretsOnly ? [] : REQUIRED_PATHS.filter((p) => !existsSync(join(root, p)));
  const hardhat = secretsOnly ? [] : checkHardhat(root, files);
  return {
    ok: findings.length === 0 && missing.length === 0 && hardhat.length === 0,
    files,
    findings,
    missing,
    hardhat,
  };
}

// ---------- CLI ----------

export function parseArgs(argv) {
  const opts = { cwd: process.cwd(), baseline: undefined, secretsOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--secrets-only') {
      opts.secretsOnly = true;
    } else if (a === '--cwd' || a === '--baseline') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new RepoError(`${a} requires a value`);
      if (a === '--cwd') opts.cwd = resolve(v);
      else opts.baseline = readBaselineFile(resolve(v));
    } else {
      throw new RepoError(`unknown argument: ${a}`);
    }
  }
  return opts;
}

export function main(argv) {
  try {
    const opts = parseArgs(argv);
    const report = checkRepo(opts);
    for (const f of report.findings) process.stderr.write(`${f.file}:${f.line} ${f.rule}\n`);
    for (const p of report.missing) process.stderr.write(`layout: missing path ${p}\n`);
    for (const p of report.hardhat) process.stderr.write(`hardhat : ${p}\n`);
    if (report.ok) {
      process.stdout.write(`Repository check: OK (${report.files.length} tracked files scanned).\n`);
      return 0;
    }
    return 1;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) process.exitCode = main(process.argv.slice(2));

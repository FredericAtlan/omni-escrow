#!/usr/bin/env node
// OpSec airlock — secrets and personal-data scan over the WHOLE git history, offline.
// Covers: every revision of every file of all reachable commits (all branches, tags, reflog), deleted files
// included; author and committer; messages (trailers included); tracked working tree.
// Only process spawned: git (see git.mjs). No exclusion by file or pattern: the only exemption is the
// exact-value allowlist (config/opsec-allowlist.json), each entry having a reason and a source.
//
// CLI: node scripts/opsec/secret-scan.mjs [--repo <dir>] [--out <dir>] [--allowlist <file>] [--worktree-only]
// Exit codes: 0 = no blocking finding; 1 = at least one BLOCKING finding; 2 = error or missing history.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findInPath, findInText, maskValue, normalizeValue } from './patterns.mjs';
import { git, isBinary, isRepoRoot, listWorktreeFiles, readBlobs } from './git.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ALLOWLIST_PATH = 'config/opsec-allowlist.json';
export const LEGACY_BASELINE_PATH = 'config/secret-scan-baseline.json';
export const REPORT_DIR = 'reports/opsec';

/**
 * Allowlist categories: CRON topic, function selector, official address, test vector, public library or curve
 * constant, and deployment proof (public transaction hash or address recorded after a testnet deployment or proof
 * run). Documented in config/opsec-allowlist.json.
 */
export const ALLOWLIST_KINDS = ['cron-topic', 'selector', 'official-address', 'test-vector', 'public-constant', 'deployment-proof'];

export class AllowlistError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AllowlistError';
  }
}

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

/** Validates an allowlist; returns Map<normalized value, entry>. Any incomplete entry is rejected. */
export function parseAllowlist(raw) {
  if (raw === undefined || raw === null) return new Map();
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new AllowlistError('allowlist: object { _comment, entries } expected');
  for (const k of Object.keys(raw)) {
    if (k !== '_comment' && k !== 'entries') throw new AllowlistError(`allowlist: key "${k}" refused (no global exclusion)`);
  }
  if (!Array.isArray(raw.entries)) throw new AllowlistError('allowlist: entries array expected');
  const map = new Map();
  const errors = [];
  raw.entries.forEach((e, i) => {
    const at = `entries[${i}]`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) {
      errors.push(`${at}: object expected`);
      return;
    }
    for (const k of Object.keys(e)) {
      if (!['kind', 'value', 'reason', 'source'].includes(k)) errors.push(`${at}: field "${k}" refused`);
    }
    if (!ALLOWLIST_KINDS.includes(e.kind)) errors.push(`${at}: invalid kind (${ALLOWLIST_KINDS.join(', ')})`);
    if (!nonEmpty(e.value) || !/^(?:0x)?[0-9a-fA-F]+$/.test(e.value.trim())) {
      errors.push(`${at}: value must be an exact hexadecimal value (no wildcard, no pattern)`);
    }
    if (!nonEmpty(e.reason)) errors.push(`${at}: reason required`);
    if (!nonEmpty(e.source)) errors.push(`${at}: source required`);
    if (nonEmpty(e.value)) map.set(normalizeValue(e.value), e);
  });
  if (errors.length > 0) throw new AllowlistError(`invalid allowlist: ${errors.join('; ')}`);
  return map;
}

export function readAllowlistFile(path) {
  if (!existsSync(path)) throw new AllowlistError(`allowlist not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new AllowlistError(`unreadable allowlist ${path} (${err.message})`);
  }
}

/** Default allowlist: the scanned repository's own if it has one, otherwise this project's. */
export function defaultAllowlist(repoDir) {
  const own = join(repoDir, ALLOWLIST_PATH);
  return readAllowlistFile(existsSync(own) ? own : join(ROOT, ALLOWLIST_PATH));
}

/** State of the legacy baseline: never a silent exclusion, only reported. */
export function legacyBaselineNote(repoDir) {
  const p = join(repoDir, LEGACY_BASELINE_PATH);
  if (!existsSync(p)) return `${LEGACY_BASELINE_PATH} missing: nothing to carry over.`;
  let value;
  try {
    value = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return `${LEGACY_BASELINE_PATH} unreadable: ignored by the airlock.`;
  }
  const n = Array.isArray(value) ? value.length : 0;
  if (n === 0) return `${LEGACY_BASELINE_PATH} empty: no entry to carry over into ${ALLOWLIST_PATH}.`;
  return `${LEGACY_BASELINE_PATH}: ${n} {file, line, sha256} entry(ies) IGNORED by the airlock (fingerprint format, no value or reason); carry them over one by one into ${ALLOWLIST_PATH} if justified.`;
}

// ---------- Findings ----------

class Collector {
  constructor(allowlist) {
    this.allowlist = allowlist;
    this.byKey = new Map();
    /** Every path scanned (history revisions and tree files): no path is exempted, third-party code included. */
    this.paths = new Set();
  }

  add({ rule, value, file, commit, location, line }) {
    const key = [rule, location, file ?? '', normalizeValue(value)].join('\0');
    const prev = this.byKey.get(key);
    if (prev) {
      prev.occurrences += 1;
      return;
    }
    const entry = this.allowlist.get(normalizeValue(value));
    this.byKey.set(key, {
      rule,
      file: file ?? null,
      commit: commit ?? null,
      location,
      line: line ?? null,
      excerptMasked: maskValue(value),
      decision: entry ? 'ALLOWLISTED' : 'BLOCKING',
      reason: entry ? entry.reason : null,
      occurrences: 1,
    });
  }

  scanText(text, ctx) {
    String(text).split(/\r?\n/).forEach((lineText, i) => {
      for (const f of findInText(lineText)) this.add({ ...ctx, rule: f.rule, value: f.value, line: ctx.location === 'content' ? i + 1 : null });
    });
  }

  scanPath(path, commit) {
    this.paths.add(path);
    for (const f of findInPath(path)) this.add({ rule: f.rule, value: f.value, file: path, commit, location: 'path', line: null });
  }

  get findings() {
    return [...this.byKey.values()];
  }
}

function verdictOf(findings) {
  return findings.some((f) => f.decision === 'BLOCKING') ? 'BLOCKED' : 'CLEAN';
}

function parseLog(buf) {
  return buf
    .toString('utf8')
    .split('\x1e')
    .map((rec) => rec.replace(/^\n/, ''))
    .filter((rec) => rec.length > 0)
    .map((rec) => {
      const [sha, an, ae, cn, ce, ...body] = rec.split('\0');
      return { sha, author: `${an} <${ae}>`, committer: `${cn} <${ce}>`, message: body.join('\0') };
    });
}

function scanHistory(repoDir, collector) {
  const log = git(repoDir, ['log', '--all', '--reflog', '--date-order', '--reverse', '--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x1e']);
  const commits = parseLog(log);
  const firstSeen = new Map(); // oid\0path -> commit
  const blobs = new Set();
  for (const c of commits) {
    collector.scanText(c.author, { file: null, commit: c.sha, location: 'author' });
    collector.scanText(c.committer, { file: null, commit: c.sha, location: 'committer' });
    collector.scanText(c.message, { file: null, commit: c.sha, location: 'message' });
    const tree = git(repoDir, ['ls-tree', '-r', '-z', '--full-tree', c.sha]).toString('utf8');
    for (const rec of tree.split('\0')) {
      if (!rec) continue;
      const tab = rec.indexOf('\t');
      const [, type, oid] = rec.slice(0, tab).split(' ');
      const path = rec.slice(tab + 1);
      if (type !== 'blob') continue;
      const k = `${oid}\0${path}`;
      if (firstSeen.has(k)) continue;
      firstSeen.set(k, c.sha);
      blobs.add(oid);
    }
  }
  const contents = readBlobs(repoDir, [...blobs]);
  let skippedBinary = 0;
  for (const [k, commit] of firstSeen) {
    const [oid, path] = k.split('\0');
    collector.scanPath(path, commit);
    const buf = contents.get(oid);
    if (!buf) continue;
    if (isBinary(buf)) {
      skippedBinary += 1;
      continue;
    }
    collector.scanText(buf.toString('utf8'), { file: path, commit, location: 'content' });
  }
  return { scannedCommits: commits.length, scannedRevisions: firstSeen.size, skippedBinary };
}

function scanFiles(rootDir, files, collector) {
  let skippedBinary = 0;
  let scannedFiles = 0;
  for (const file of files) {
    collector.scanPath(file, null);
    const abs = join(rootDir, file);
    let buf;
    try {
      if (!lstatSync(abs).isFile()) continue;
      buf = readFileSync(abs);
    } catch {
      continue; // deleted from the working tree: the history covers it
    }
    if (isBinary(buf)) {
      skippedBinary += 1;
      continue;
    }
    scannedFiles += 1;
    collector.scanText(buf.toString('utf8'), { file, commit: null, location: 'content' });
  }
  return { scannedFiles, skippedBinary };
}

function toAllowlistMap(allowlist, repoDir) {
  if (allowlist instanceof Map) return allowlist;
  return parseAllowlist(allowlist === undefined ? defaultAllowlist(repoDir) : allowlist);
}

/**
 * Scan of a git repository. includeHistory=false: working tree only (tracked files, optional `paths`;
 * includeUntracked=true adds untracked, non-ignored files).
 * Returns { target, scannedCommits, findings, verdict: 'CLEAN' | 'BLOCKED' | 'INCOMPLETE', ... }.
 * Throws AllowlistError if the allowlist is invalid.
 */
export async function scanRepository({ repoDir, allowlist, includeHistory = true, paths = [], includeUntracked = false } = {}) {
  const target = resolve(repoDir ?? process.cwd());
  const map = toAllowlistMap(allowlist, target);
  if (!existsSync(target) || !isRepoRoot(target)) {
    return { target, scannedCommits: 0, findings: [], verdict: 'INCOMPLETE', error: `${target} is not the root of a git repository: history missing, scan incomplete` };
  }
  const collector = new Collector(map);
  let history = { scannedCommits: 0, scannedRevisions: 0, skippedBinary: 0 };
  if (includeHistory) {
    history = scanHistory(target, collector);
    if (history.scannedCommits === 0) {
      return { target, scannedCommits: 0, findings: [], verdict: 'INCOMPLETE', error: 'no commit: history missing, scan incomplete' };
    }
  }
  const work = scanFiles(target, listWorktreeFiles(target, paths, { untracked: includeUntracked }), collector);
  const findings = collector.findings;
  return {
    target,
    mode: includeHistory ? 'history' : 'worktree-only',
    scannedCommits: history.scannedCommits,
    scannedRevisions: history.scannedRevisions,
    scannedWorktreeFiles: work.scannedFiles,
    skippedBinary: history.skippedBinary + work.skippedBinary,
    baselineNote: legacyBaselineNote(target),
    scannedPaths: [...collector.paths].sort(),
    findings,
    verdict: verdictOf(findings),
  };
}

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === '.git' ? [] : walk(p, base);
    return d.isFile() ? [relative(base, p).split(sep).join('/')] : [];
  });
}

/** Scan of a folder that is not a repository (publishable export): all its files, without exception. */
export async function scanTree({ rootDir, allowlist }) {
  const target = resolve(rootDir);
  const map = toAllowlistMap(allowlist, target);
  const collector = new Collector(map);
  const work = scanFiles(target, walk(target).sort(), collector);
  const findings = collector.findings;
  return { target, mode: 'tree', scannedCommits: 0, scannedWorktreeFiles: work.scannedFiles, skippedBinary: work.skippedBinary, scannedPaths: [...collector.paths].sort(), findings, verdict: verdictOf(findings) };
}

// ---------- Reports ----------

export function renderMarkdown(result, title = 'Secrets and personal-data scan') {
  const lines = [
    `# ${title}`,
    '',
    `- Target: \`${result.mode === 'tree' ? 'export' : 'repository'}\` (${result.mode ?? 'history'})`,
    `- Verdict: **${result.verdict}**`,
    `- Commits scanned: ${result.scannedCommits}`,
  ];
  if (result.scannedRevisions !== undefined) lines.push(`- File revisions scanned: ${result.scannedRevisions}`);
  if (result.scannedWorktreeFiles !== undefined) lines.push(`- Tree files scanned: ${result.scannedWorktreeFiles}`);
  if (result.skippedBinary) lines.push(`- Binary files skipped: ${result.skippedBinary}`);
  if (result.baselineNote) lines.push(`- Legacy baseline: ${result.baselineNote}`);
  if (result.error) lines.push(`- Error: ${result.error}`);
  const blocking = result.findings.filter((f) => f.decision === 'BLOCKING').length;
  lines.push(`- Findings: ${result.findings.length} (${blocking} BLOCKING)`, '');
  if (result.findings.length > 0) {
    lines.push('| Rule | File | Commit | Location | Line | Masked excerpt | Occurrences | Decision | Reason |', '|---|---|---|---|---|---|---|---|---|');
    for (const f of result.findings) {
      lines.push(`| ${f.rule} | ${f.file ?? '—'} | ${f.commit ? f.commit.slice(0, 12) : '—'} | ${f.location} | ${f.line ?? '—'} | \`${f.excerptMasked}\` | ${f.occurrences ?? 1} | ${f.decision} | ${f.reason ?? '—'} |`);
    }
    lines.push('');
  }
  lines.push('Full values never appear in this report (masked excerpt).', '');
  return lines.join('\n');
}

/** Writes secret-scan.json and secret-scan.md (or <name>.json/.md) into outDir; returns the paths. */
export function writeReports(result, outDir, name = 'secret-scan') {
  mkdirSync(outDir, { recursive: true });
  const json = join(outDir, `${name}.json`);
  const md = join(outDir, `${name}.md`);
  writeFileSync(json, JSON.stringify(result, null, 2) + '\n');
  writeFileSync(md, renderMarkdown(result));
  return { json, md };
}

// ---------- CLI ----------

export function parseArgs(argv) {
  const opts = { repo: process.cwd(), out: undefined, allowlist: undefined, json: undefined, worktreeOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--worktree-only') opts.worktreeOnly = true;
    else if (a === '--repo' || a === '--out' || a === '--allowlist' || a === '--json') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} requires a value`);
      opts[a.slice(2)] = resolve(v);
    } else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

export async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
    const allowlist = opts.allowlist ? readAllowlistFile(opts.allowlist) : undefined;
    const result = await scanRepository({ repoDir: opts.repo, allowlist, includeHistory: !opts.worktreeOnly });
    const outDir = opts.out ?? join(opts.repo, REPORT_DIR);
    const paths = writeReports(result, outDir);
    if (opts.json) {
      mkdirSync(dirname(opts.json), { recursive: true });
      writeFileSync(opts.json, JSON.stringify(result, null, 2) + '\n');
    }
    const blocking = result.findings.filter((f) => f.decision === 'BLOCKING');
    for (const f of blocking) process.stderr.write(`${f.rule} ${f.file ?? `(${f.location})`} ${f.commit ? f.commit.slice(0, 12) : 'tree'} ${f.excerptMasked}\n`);
    process.stdout.write(`Scan ${result.verdict} — ${result.findings.length} finding(s), ${blocking.length} blocking. Report: ${relative(process.cwd(), paths.md) || paths.md}\n`);
    if (result.verdict === 'INCOMPLETE') {
      process.stderr.write(`Incomplete scan: ${result.error}\n`);
      return 2;
    }
    return result.verdict === 'BLOCKED' ? 1 : 0;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

export function isMainModule(url) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));

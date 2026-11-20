#!/usr/bin/env node
// OpSec airlock — lexical audit. Reports only: never modifies, renames or fixes any file.
// 1) Forbidden public terms per path scope (config/lexical-audit.json, rules): content and path.
// 2) Non-blocking warnings on file names (pathWarnings).
// 3) Private terms from an untracked local denylist (config/lexical-denylist.local.json or OPSEC_PRIVATE_TERMS_FILE),
//    applied to the whole tree; they are never written in clear in the output ("private term #i").
//
// CLI: node scripts/opsec/lexical-audit.mjs [--repo <dir>] [--config config/lexical-audit.json] [--source <repo>] [--require-private]
// On an export tree, --source resolves the private denylist from the source repository; a missing list is reported
// (warning, or exit 2 with --require-private or when the variable points to a missing file), never skipped silently.
// Exit codes: 0 = no blocking term; 1 = at least one BLOCKING term; 2 = configuration error.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ROOT, isMainModule } from './secret-scan.mjs';
import { isBinary, isRepoRoot, listWorktreeFiles } from './git.mjs';

export const CONFIG_PATH = 'config/lexical-audit.json';

export class LexicalConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LexicalConfigError';
  }
}

function checkRules(list, name) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new LexicalConfigError(`${name}: array expected`);
  return list.map((r, i) => {
    if (!r || !Array.isArray(r.scopes) || r.scopes.length === 0 || !Array.isArray(r.terms) || r.terms.length === 0) {
      throw new LexicalConfigError(`${name}[${i}]: non-empty scopes and terms required`);
    }
    for (const s of r.scopes) {
      if (typeof s !== 'string' || s.length === 0 || isAbsolute(s) || s.split('/').includes('..') || /[*?[\]{}]/.test(s)) {
        throw new LexicalConfigError(`${name}[${i}]: invalid scope ${JSON.stringify(s)} (exact relative path prefix)`);
      }
    }
    return {
      id: r.id ?? `${name}[${i}]`,
      scopes: r.scopes.map((s) => (s.endsWith('/') ? s : `${s}/`)),
      terms: r.terms.map((t) => String(t).toLowerCase()).filter((t) => t.length > 0),
      severity: r.severity === 'WARNING' ? 'WARNING' : 'BLOCKING',
    };
  });
}

export function loadConfig(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new LexicalConfigError(`unreadable lexical configuration ${path} (${err.message})`);
  }
  return raw;
}

/**
 * Private terms: file from OPSEC_PRIVATE_TERMS_FILE, otherwise the config's local file in rootDir, otherwise (audit of
 * an export tree, which never carries the untracked list) the same file in sourceDir, the source repository.
 * Audit M12: a list that is expected but cannot be found is never skipped silently:
 *  - the variable is set but its file is missing, or requirePrivate is set and no list is found: LexicalConfigError;
 *  - an export tree (not a git repository) audited without any list: no error (compatible), but `warning` is returned.
 */
export function loadPrivateTerms({ rootDir, config, env = process.env, sourceDir, requirePrivate = false }) {
  const spec = config?.privateTerms ?? {};
  const fromEnv = spec.env ? env[spec.env] : undefined;
  if (fromEnv && !existsSync(resolve(fromEnv))) {
    throw new LexicalConfigError(`private denylist: ${spec.env} is set but its file does not exist`);
  }
  let path = fromEnv ? resolve(fromEnv) : spec.file ? join(rootDir, spec.file) : null;
  let fromSource = false;
  if ((!path || !existsSync(path)) && sourceDir && spec.file) {
    const alt = join(resolve(sourceDir), spec.file);
    if (existsSync(alt)) {
      path = alt;
      fromSource = true;
    }
  }
  if (!path || !existsSync(path)) {
    if (requirePrivate) throw new LexicalConfigError('private denylist required but not found (variable, tree, or --source repository)');
    const exportTree = !isRepoRoot(rootDir);
    return {
      terms: [],
      source: 'no local list',
      warning: exportTree ? 'WARNING: export tree audited WITHOUT the private denylist (not found; pass --source <repository> or set the variable)' : undefined,
    };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new LexicalConfigError(`unreadable private denylist (${err.message})`);
  }
  const terms = Array.isArray(raw) ? raw : raw?.terms;
  if (!Array.isArray(terms)) throw new LexicalConfigError('private denylist: { "terms": [...] } expected');
  return { terms: terms.map(String).filter((t) => t.trim().length > 0), source: fromEnv ? `variable ${spec.env}` : fromSource ? `${spec.file} (source repository)` : spec.file, path };
}

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === '.git' ? [] : walk(p, base);
    return d.isFile() ? [relative(base, p).split(sep).join('/')] : [];
  });
}

/** Audited files: tracked and non-ignored if rootDir is a git repository, otherwise every file of the folder (export). */
export function listAuditedFiles(rootDir) {
  return isRepoRoot(rootDir) ? listWorktreeFiles(rootDir) : walk(rootDir).sort();
}

function scanFile(text, file, terms, push) {
  const lowerPath = file.toLowerCase();
  for (const t of terms) if (lowerPath.includes(t.term)) push(t, file, null);
  if (text === null) return;
  text.split(/\r?\n/).forEach((line, i) => {
    const l = line.toLowerCase();
    for (const t of terms) if (l.includes(t.term)) push(t, file, i + 1);
  });
}

/**
 * Lexical audit of a folder. config: object from config/lexical-audit.json; privateTerms: array (otherwise loaded).
 * Returns { findings: [{ term, file, line, scope, severity, rule, private }], verdict: 'CLEAN' | 'BLOCKED', ... }.
 */
export function auditLexicon({ rootDir, config, privateTerms, env = process.env, sourceDir, requirePrivate = false } = {}) {
  const root = resolve(rootDir ?? process.cwd());
  const cfg = config ?? loadConfig(existsSync(join(root, CONFIG_PATH)) ? join(root, CONFIG_PATH) : join(ROOT, CONFIG_PATH));
  const rules = checkRules(cfg.rules, 'rules');
  const warnings = checkRules(cfg.pathWarnings, 'pathWarnings');
  const priv = privateTerms !== undefined ? { terms: privateTerms.map(String).filter((t) => t.trim()), source: 'parameter' } : loadPrivateTerms({ rootDir: root, config: cfg, env, sourceDir, requirePrivate });
  const privateSeverity = cfg.privateTerms?.severity === 'WARNING' ? 'WARNING' : 'BLOCKING';
  const privateFile = cfg.privateTerms?.file;
  const findings = [];
  const files = listAuditedFiles(root);
  for (const file of files) {
    if (privateFile && file === privateFile) continue; // the private list itself (never tracked)
    let text = null;
    try {
      const buf = readFileSync(join(root, file));
      if (!isBinary(buf)) text = buf.toString('utf8');
    } catch {
      continue;
    }
    const active = [];
    for (const r of rules) {
      const scope = r.scopes.find((s) => file.startsWith(s));
      if (scope) for (const term of r.terms) active.push({ term, scope, severity: r.severity, rule: r.id, private: false, contentToo: true });
    }
    priv.terms.forEach((term, i) => active.push({ term: term.toLowerCase(), original: term, index: i + 1, scope: '*', severity: privateSeverity, rule: 'PRIVATE_DENYLIST', private: true, contentToo: true }));
    scanFile(text, file, active, (t, f, line) => findings.push({ term: t.original ?? t.term, file: f, line, scope: t.scope, severity: t.severity, rule: t.rule, private: t.private, privateIndex: t.index ?? null }));
    const pathOnly = [];
    for (const w of warnings) {
      const scope = w.scopes.find((s) => file.startsWith(s));
      if (scope) for (const term of w.terms) pathOnly.push({ term, scope, severity: w.severity, rule: w.id, private: false });
    }
    scanFile(null, file, pathOnly, (t, f, line) => findings.push({ term: t.term, file: f, line, scope: t.scope, severity: t.severity, rule: t.rule, private: false, privateIndex: null }));
  }
  const blocking = findings.filter((f) => f.severity === 'BLOCKING');
  return {
    target: root,
    scannedFiles: files.length,
    privateTermsSource: priv.source,
    privateTermsCount: priv.terms.length,
    warnings: priv.warning ? [priv.warning] : [],
    findings,
    verdict: blocking.length > 0 ? 'BLOCKED' : 'CLEAN',
  };
}

/** Printable label of a finding: a private term is never written in clear. */
export function describeFinding(f) {
  const term = f.private ? `private term #${f.privateIndex}` : `"${f.term}"`;
  return `${f.severity} ${f.rule} ${term} ${f.file}${f.line ? `:${f.line}` : ' (file name)'} [scope ${f.scope}]`;
}

/** Blocking findings of an audit as { file, line, term }; a private term is never written in clear. */
export function finalViolations(result) {
  return result.findings
    .filter((f) => f.severity === 'BLOCKING')
    .map((f) => ({ file: f.file, line: f.line, term: f.private ? `private term #${f.privateIndex}` : f.term }));
}

export function renderMarkdown(result) {
  const lines = ['# Lexical audit', '', `- Verdict: **${result.verdict}**`, `- Audited files: ${result.scannedFiles}`, `- Private denylist: ${result.privateTermsSource} (${result.privateTermsCount} term(s))`, ''];
  for (const w of result.warnings ?? []) lines.push(`- ${w}`);
  if (result.findings.length === 0) lines.push('No finding.');
  for (const f of result.findings) lines.push(`- ${describeFinding(f)}`);
  lines.push('', 'The audit reports only: no file is modified.', '');
  return lines.join('\n');
}

export function main(argv) {
  try {
    let repo = process.cwd();
    let configPath;
    let final = false;
    let sourceDir;
    let requirePrivate = false;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      const v = argv[i + 1];
      if (a === '--final') final = true;
      else if (a === '--require-private') requirePrivate = true;
      else if (a === '--repo' || a === '--tree' || a === '--config' || a === '--source') {
        if (!v || v.startsWith('--')) throw new Error(`${a} requires a value`);
        if (a === '--config') configPath = resolve(v);
        else if (a === '--source') sourceDir = resolve(v);
        else repo = resolve(v);
        i++;
      } else throw new Error(`unknown argument: ${a}`);
    }
    const config = configPath ? loadConfig(configPath) : undefined;
    const result = auditLexicon({ rootDir: repo, config, sourceDir, requirePrivate });
    process.stdout.write(renderMarkdown(result));
    // Final lot: machine-readable list of violations { file, line, term } (private terms masked).
    if (final) {
      const violations = finalViolations(result);
      process.stdout.write(`${JSON.stringify({ final: true, violations })}\n`);
    }
    return result.verdict === 'BLOCKED' ? 1 : 0;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));

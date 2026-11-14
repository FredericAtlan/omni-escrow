#!/usr/bin/env node
// OpSec airlock — export of the publishable tree: tracked content of HEAD (git archive), minus the exclusions of
// config/release-manifest.json, written to a temporary folder; then secret scan and lexical audit on that export.
// This script creates no repository, no commit, no remote and sends nothing: publishing belongs to the maintainer.
//
// CLI: node scripts/opsec/export-release-tree.mjs [--out <dir>]
// Exit codes: 0 = clean export; 1 = blocking finding in the export; 2 = error.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { ROOT, isMainModule, scanTree } from './secret-scan.mjs';
import { auditLexicon, describeFinding } from './lexical-audit.mjs';
import { git } from './git.mjs';

export const MANIFEST_PATH = 'config/release-manifest.json';

export class ManifestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Validates the manifest: { _comment, exclude: [exact relative paths; "folder/" excludes the whole folder] }. */
export function parseManifest(raw) {
  if (raw === undefined || raw === null) return { exclude: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ManifestError('manifest: object { _comment, exclude } expected');
  const exclude = raw.exclude ?? [];
  if (!Array.isArray(exclude)) throw new ManifestError('manifest: exclude must be an array');
  for (const e of exclude) {
    if (typeof e !== 'string' || e.length === 0 || isAbsolute(e) || e.split('/').includes('..') || /[*?[\]{}\\]/.test(e)) {
      throw new ManifestError(`manifest: invalid path ${JSON.stringify(e)} (exact relative path, no wildcard)`);
    }
  }
  return { exclude };
}

export function readManifest(repoDir) {
  for (const base of [repoDir, ROOT]) {
    const p = join(base, MANIFEST_PATH);
    if (existsSync(p)) {
      try {
        return parseManifest(JSON.parse(readFileSync(p, 'utf8')));
      } catch (err) {
        if (err instanceof ManifestError) throw err;
        throw new ManifestError(`unreadable manifest ${p} (${err.message})`);
      }
    }
  }
  return { exclude: [] };
}

export function isExcluded(path, exclude) {
  return exclude.some((e) => (e.endsWith('/') ? path.startsWith(e) : path === e || path.startsWith(`${e}/`)));
}

// ---------- Reading a tar archive (format produced by git archive: ustar + pax headers) ----------

function cstr(buf, start, len) {
  const s = buf.subarray(start, start + len);
  const nul = s.indexOf(0);
  return s.subarray(0, nul < 0 ? s.length : nul).toString('utf8');
}

function octal(buf, start, len) {
  const s = cstr(buf, start, len).trim();
  return s === '' ? 0 : parseInt(s, 8);
}

function paxRecords(data) {
  const out = {};
  let off = 0;
  while (off < data.length) {
    const sp = data.indexOf(0x20, off);
    if (sp < 0) break;
    const len = Number(data.subarray(off, sp).toString('utf8'));
    if (!len) break;
    const rec = data.subarray(sp + 1, off + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    out[rec.slice(0, eq)] = rec.slice(eq + 1);
    off += len;
  }
  return out;
}

/** Entries of a tar archive: [{ path, type: 'file' | 'dir' | 'symlink' | 'other', mode, data }]. */
export function parseTar(buf) {
  const entries = [];
  let off = 0;
  let pax = {};
  let longName = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = cstr(h, 0, 100);
    const mode = octal(h, 100, 8);
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h, 345, 155);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') continue; // global header (commit id)
    if (type === 'x') {
      pax = paxRecords(data);
      continue;
    }
    if (type === 'L') {
      longName = cstr(data, 0, data.length);
      continue;
    }
    const path = (pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name)).replace(/\/$/, '');
    pax = {};
    longName = null;
    const kind = type === '0' || type === '\0' || type === '7' ? 'file' : type === '5' ? 'dir' : type === '2' ? 'symlink' : 'other';
    entries.push({ path, type: kind, mode, data });
  }
  return entries;
}

function safeRelative(p) {
  return p.length > 0 && !isAbsolute(p) && !p.split('/').includes('..');
}

/**
 * Exports the tracked tree of HEAD to a folder (temporary by default), minus the manifest exclusions.
 * Returns { exportDir, files, excluded }. Symbolic links are not copied (listed in excluded).
 */
export function exportReleaseTree({ repoDir = ROOT, manifest, outDir } = {}) {
  const repo = resolve(repoDir);
  const { exclude } = manifest === undefined ? readManifest(repo) : parseManifest(manifest);
  const tar = git(repo, ['archive', '--format=tar', 'HEAD']);
  let exportDir;
  if (outDir) {
    exportDir = resolve(outDir);
    if (existsSync(exportDir) && readdirSync(exportDir).length > 0) throw new ManifestError(`${exportDir} is not empty: export refused`);
    mkdirSync(exportDir, { recursive: true });
  } else {
    exportDir = join(realpathSync(mkdtempSync(join(tmpdir(), 'opsec-export-'))), 'tree');
    mkdirSync(exportDir);
  }
  const files = [];
  const excluded = [];
  for (const e of parseTar(tar)) {
    if (e.type === 'dir') continue;
    if (!safeRelative(e.path)) {
      excluded.push(`${e.path} (path refused)`);
      continue;
    }
    if (isExcluded(e.path, exclude)) {
      excluded.push(e.path);
      continue;
    }
    if (e.type !== 'file') {
      excluded.push(`${e.path} (${e.type} not copied)`);
      continue;
    }
    const abs = join(exportDir, e.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, e.data);
    chmodSync(abs, e.mode & 0o111 ? 0o755 : 0o644);
    files.push(e.path);
  }
  return { exportDir, files: files.sort(), excluded: excluded.sort() };
}

export async function main(argv) {
  try {
    let out;
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--out') {
        out = argv[++i];
        if (!out) throw new Error('--out requires a value');
      } else throw new Error(`unknown argument: ${argv[i]}`);
    }
    const ex = exportReleaseTree({ repoDir: ROOT, outDir: out });
    process.stdout.write(`Export: ${ex.exportDir} (${ex.files.length} files, ${ex.excluded.length} excluded)\n`);
    const scan = await scanTree({ rootDir: ex.exportDir });
    const lex = auditLexicon({ rootDir: ex.exportDir });
    for (const f of scan.findings.filter((x) => x.decision === 'BLOCKING')) process.stdout.write(`  BLOCKING ${f.rule} ${f.file}:${f.line ?? '—'} ${f.excerptMasked}\n`);
    for (const f of lex.findings) process.stdout.write(`  ${describeFinding(f)}\n`);
    process.stdout.write(`Export scan: ${scan.verdict}; lexical audit: ${lex.verdict}\n`);
    return scan.verdict === 'CLEAN' && lex.verdict === 'CLEAN' ? 0 : 1;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));

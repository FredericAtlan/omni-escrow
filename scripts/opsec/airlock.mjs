#!/usr/bin/env node
// OpSec airlock — aggregator. Five checks: scan of the working history, scan of the publishable export, lexical
// audit of the export, README (proof slots filled), license. Verdict BLOCKED as soon as one check fails,
// otherwise READY_TO_PUBLISH. The airlock only prepares: publishing itself is done by the maintainer.
// Writes reports/opsec/airlock.md and airlock.json (ignored by git).
//
// Routes (--route):
//   strict     (default): any BLOCKING finding in the history blocks ("any result blocks").
//   fresh-repo          : main route (new public repository with a single commit built from the export); the working
//                         history stays private, its findings are reported without blocking. The export itself must
//                         be clean. The route is the maintainer's choice.
//
// CLI: node scripts/opsec/airlock.mjs [--repo <dir>] [--route strict|fresh-repo] [--out <dir>]
// Exit codes: 0 = READY_TO_PUBLISH; 1 = BLOCKED; 2 = error.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ROOT, REPORT_DIR, defaultAllowlist, isMainModule, parseAllowlist, renderMarkdown as renderScan, scanRepository, scanTree } from './secret-scan.mjs';
import { auditLexicon, describeFinding } from './lexical-audit.mjs';
import { exportReleaseTree } from './export-release-tree.mjs';
import { checkLicense, checkReadme } from './readme-check.mjs';

export const ROUTES = ['strict', 'fresh-repo'];

const blockingOf = (scan) => scan.findings.filter((f) => f.decision === 'BLOCKING');

/** Runs the airlock. Returns { checks: { historyScan, exportScan, lexical, readme, license }, verdict, route, reportPath }. */
export async function runAirlock({ repoDir = ROOT, route = 'strict', outDir, writeReport = true } = {}) {
  if (!ROUTES.includes(route)) throw new Error(`unknown route: ${route} (${ROUTES.join(', ')})`);
  const repo = resolve(repoDir);
  const allowlist = parseAllowlist(defaultAllowlist(repo));
  const checks = {};

  const history = await scanRepository({ repoDir: repo, allowlist, includeHistory: true });
  const historyBlocking = blockingOf(history);
  const historyOk = history.verdict !== 'INCOMPLETE' && (route === 'fresh-repo' || historyBlocking.length === 0);
  checks.historyScan = {
    ok: historyOk,
    verdict: history.verdict,
    blocking: historyBlocking.length,
    note: route === 'fresh-repo' && historyBlocking.length > 0 ? 'private working history, not published (fresh-repo route): reported without blocking' : null,
    result: history,
  };

  let exp = null;
  try {
    exp = exportReleaseTree({ repoDir: repo });
  } catch (err) {
    checks.exportScan = { ok: false, verdict: 'INCOMPLETE', blocking: 0, note: `export failed: ${err.message}`, result: null };
  }
  try {
    if (exp) {
      const scan = await scanTree({ rootDir: exp.exportDir, allowlist });
      checks.exportScan = { ok: scan.verdict === 'CLEAN', verdict: scan.verdict, blocking: blockingOf(scan).length, files: exp.files.length, excluded: exp.excluded, result: scan };
      const lex = auditLexicon({ rootDir: exp.exportDir });
      // A private term is never written in clear in the reports.
      const findings = lex.findings.map((f) => (f.private ? { ...f, term: `private term #${f.privateIndex}` } : f));
      checks.lexical = { ok: lex.verdict === 'CLEAN', verdict: lex.verdict, findings };
      const readme = checkReadme({ rootDir: exp.exportDir, allowlist, requireFilled: true });
      checks.readme = { ok: readme.ok, problems: readme.problems };
      const license = checkLicense({ rootDir: exp.exportDir, requireHolder: true });
      checks.license = { ok: license.ok, problems: license.problems };
    } else {
      checks.lexical = { ok: false, verdict: 'INCOMPLETE', findings: [] };
      checks.readme = { ok: false, problems: ['export unavailable'] };
      checks.license = { ok: false, problems: ['export unavailable'] };
    }
  } finally {
    if (exp) rmSync(dirname(exp.exportDir), { recursive: true, force: true });
  }

  const verdict = Object.values(checks).every((c) => c.ok) ? 'READY_TO_PUBLISH' : 'BLOCKED';
  const result = { route, checks, verdict };
  if (writeReport) {
    const dir = outDir ? resolve(outDir) : join(repo, REPORT_DIR);
    mkdirSync(dir, { recursive: true });
    result.reportPath = join(dir, 'airlock.md');
    writeFileSync(result.reportPath, renderAirlock(result));
    writeFileSync(join(dir, 'airlock.json'), JSON.stringify(result, null, 2) + '\n');
  }
  return result;
}

const mark = (ok) => (ok ? 'OK' : 'FAIL');

export function renderAirlock(r) {
  const c = r.checks;
  const lines = [
    '# Publication airlock — report',
    '',
    `**Verdict: ${r.verdict}** (route ${r.route}). Publishing itself is done by the maintainer.`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    `| Working history scan | ${mark(c.historyScan.ok)} | ${c.historyScan.verdict}, ${c.historyScan.blocking} blocking${c.historyScan.note ? ` — ${c.historyScan.note}` : ''} |`,
    `| Publishable export scan | ${mark(c.exportScan.ok)} | ${c.exportScan.verdict}, ${c.exportScan.blocking} blocking${c.exportScan.note ? ` — ${c.exportScan.note}` : ''} |`,
    `| Export lexical audit | ${mark(c.lexical.ok)} | ${c.lexical.verdict}, ${c.lexical.findings.length} finding(s) |`,
    `| README | ${mark(c.readme.ok)} | ${c.readme.problems.length} problem(s) |`,
    `| License | ${mark(c.license.ok)} | ${c.license.problems.length} problem(s) |`,
    '',
  ];
  if (c.readme.problems.length || c.license.problems.length) {
    lines.push('## README and license problems', '');
    for (const p of [...c.readme.problems, ...c.license.problems]) lines.push(`- ${p}`);
    lines.push('');
  }
  if (c.lexical.findings.length) {
    lines.push('## Lexical audit', '');
    for (const f of c.lexical.findings) lines.push(`- ${describeFinding(f)}`);
    lines.push('');
  }
  if (c.exportScan.result) lines.push(renderScan(c.exportScan.result, 'Publishable export scan').replace(/^# /, '## '), '');
  if (c.historyScan.result) lines.push(renderScan(c.historyScan.result, 'Working history scan (private)').replace(/^# /, '## '), '');
  return lines.join('\n');
}

export async function main(argv) {
  try {
    const opts = { repoDir: ROOT, route: 'strict', outDir: undefined };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      const v = argv[i + 1];
      if (a === '--repo' || a === '--route' || a === '--out') {
        if (!v || v.startsWith('--')) throw new Error(`${a} requires a value`);
        if (a === '--repo') opts.repoDir = resolve(v);
        else if (a === '--route') opts.route = v;
        else opts.outDir = resolve(v);
        i++;
      } else throw new Error(`unknown argument: ${a}`);
    }
    const r = await runAirlock(opts);
    for (const [name, c] of Object.entries(r.checks)) process.stdout.write(`${mark(c.ok).padEnd(5)} ${name}\n`);
    process.stdout.write(`Verdict: ${r.verdict} — report: ${r.reportPath}\n`);
    return r.verdict === 'READY_TO_PUBLISH' ? 0 : 1;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));

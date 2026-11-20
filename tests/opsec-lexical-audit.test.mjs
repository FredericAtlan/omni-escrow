// Lexical audit: forbidden term per scope, local private term, no file modified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { auditLexicon, describeFinding, LexicalConfigError } from '../scripts/opsec/lexical-audit.mjs';
import { fingerprint, put, rm, runNode, tmp } from './opsec-helpers.mjs';

const CONFIG = JSON.parse(readFileSync(join(ROOT, 'config', 'lexical-audit.json'), 'utf8'));
const CLI = join(ROOT, 'scripts', 'opsec', 'lexical-audit.mjs');
// Private term assembled at run time: never written as is in the repository.
const PRIVATE = ['zq', 'private', 'workspace'].join('-');

function fixtureTree() {
  const dir = tmp('opsec-lex-');
  put(dir, 'packages/contracts/src/Fake.sol', '// Generic module\ncontract Fake { string constant N = "Hackathon demo"; }\n');
  put(dir, 'docs/notes.md', '# Notes\nShown at the hackathon, outside the scope of the generic module.\n');
  put(dir, 'apps/web/src/x.js', `// tool ${PRIVATE.toUpperCase()} cited by mistake\n`);
  return dir;
}

test('lexical audit — forbidden term reported under packages/contracts/src, not outside the scope; local private term reported', () => {
  const dir = fixtureTree();
  const outside = tmp('opsec-lex-private-');
  try {
    const listPath = join(outside, 'denylist.json');
    writeFileSync(listPath, JSON.stringify({ terms: [PRIVATE] }));
    const r = auditLexicon({ rootDir: dir, config: CONFIG, env: { OPSEC_PRIVATE_TERMS_FILE: listPath } });
    const pub = r.findings.filter((f) => !f.private);
    assert.deepEqual(pub.map((f) => [f.term, f.file, f.line, f.scope, f.severity]), [['hackathon', 'packages/contracts/src/Fake.sol', 2, 'packages/contracts/src/', 'BLOCKING']]);
    assert.ok(!r.findings.some((f) => f.file === 'docs/notes.md'), 'outside the scope: not reported');
    const priv = r.findings.filter((f) => f.private);
    assert.deepEqual(priv.map((f) => [f.file, f.line, f.severity]), [['apps/web/src/x.js', 1, 'BLOCKING']]);
    assert.equal(r.verdict, 'BLOCKED');
    assert.ok(!describeFinding(priv[0]).includes(PRIVATE), 'private term never written in clear');
    // Same result through the local file ignored by git (config/lexical-denylist.local.json).
    put(dir, 'config/lexical-denylist.local.json', JSON.stringify({ terms: [PRIVATE] }));
    const r2 = auditLexicon({ rootDir: dir, config: CONFIG, env: {} });
    assert.equal(r2.findings.filter((f) => f.private).length, 1);
    assert.equal(r2.findings.some((f) => f.file === 'config/lexical-denylist.local.json'), false);
    // Without a private list: only the public term remains.
    const r3 = auditLexicon({ rootDir: dir, config: CONFIG, privateTerms: [] });
    assert.equal(r3.findings.filter((f) => f.private).length, 0);
  } finally {
    rm(dir);
    rm(outside);
  }
});

test('lexical audit — no file modified (identical fingerprints before and after, module and CLI)', () => {
  const dir = fixtureTree();
  try {
    const before = fingerprint(dir);
    auditLexicon({ rootDir: dir, config: CONFIG, privateTerms: [PRIVATE] });
    const r = runNode(CLI, ['--repo', dir, '--config', join(ROOT, 'config', 'lexical-audit.json')], { env: { OPSEC_PRIVATE_TERMS_FILE: '' } });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /hackathon/);
    assert.deepEqual(fingerprint(dir), before);
  } finally {
    rm(dir);
  }
});

test('lexical audit — real repository: no contest name in packages/contracts/src; OmniEscrowReactive.sol as a non-blocking warning', () => {
  const r = auditLexicon({ rootDir: ROOT, config: CONFIG, privateTerms: [] });
  assert.deepEqual(r.findings.filter((f) => f.severity === 'BLOCKING'), []);
  const warn = r.findings.filter((f) => f.severity === 'WARNING');
  assert.ok(warn.some((f) => f.file === 'packages/contracts/src/reactive/OmniEscrowReactive.sol' && f.line === null));
  assert.equal(r.verdict, 'CLEAN');
});

test('lexical audit — config: exact scopes without wildcards; empty tracked private-list example, real list ignored', () => {
  assert.throws(() => auditLexicon({ rootDir: ROOT, config: { rules: [{ scopes: ['packages/*'], terms: ['x'] }] }, privateTerms: [] }), LexicalConfigError);
  assert.throws(() => auditLexicon({ rootDir: ROOT, config: { rules: [{ scopes: [], terms: ['x'] }] }, privateTerms: [] }), LexicalConfigError);
  const rule = CONFIG.rules.find((r) => r.scopes.includes('packages/contracts/src/'));
  for (const t of ['buildathon', 'hackathon', 'dorahacks']) assert.ok(rule.terms.includes(t), t);
  assert.equal(CONFIG.privateTerms.file, 'config/lexical-denylist.local.json');
  assert.equal(CONFIG.privateTerms.env, 'OPSEC_PRIVATE_TERMS_FILE');
  assert.deepEqual(JSON.parse(readFileSync(join(ROOT, 'config', 'lexical-denylist.example.json'), 'utf8')).terms, []);
  const ignored = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  assert.ok(ignored.includes('config/lexical-denylist.local.json'));
});

// Audit M12: the private denylist is resolved from the source repository when the audited tree is an export,
// and a list that is expected but missing is never skipped silently.
test('lexical audit M12 — export tree: denylist resolved from the source repository, missing list reported', () => {
  const exportTree = fixtureTree(); // not a git repository: an export
  const source = tmp('opsec-lex-source-');
  try {
    put(source, 'config/lexical-denylist.local.json', JSON.stringify({ terms: [PRIVATE] }));
    // Resolved from the source: the private term in the export is found, source named, no warning.
    const r = auditLexicon({ rootDir: exportTree, config: CONFIG, env: {}, sourceDir: source });
    assert.equal(r.findings.filter((f) => f.private).length, 1);
    assert.match(r.privateTermsSource, /source repository/);
    assert.deepEqual(r.warnings, []);
    // No list anywhere: clear warning on an export tree (the audit does not pretend to be complete).
    const none = auditLexicon({ rootDir: exportTree, config: CONFIG, env: {} });
    assert.equal(none.privateTermsCount, 0);
    assert.equal(none.warnings.length, 1);
    assert.match(none.warnings[0], /WITHOUT the private denylist/);
    // Expected but not found: error.
    assert.throws(() => auditLexicon({ rootDir: exportTree, config: CONFIG, env: {}, requirePrivate: true }), LexicalConfigError);
    // Variable set but file missing: error, no longer a silent empty list.
    assert.throws(() => auditLexicon({ rootDir: exportTree, config: CONFIG, env: { OPSEC_PRIVATE_TERMS_FILE: join(source, 'nope.json') } }), LexicalConfigError);
    // CLI: --source resolves, --require-private fails with exit 2.
    const ok = runNode(CLI, ['--repo', exportTree, '--source', source]);
    assert.equal(ok.status, 1);
    assert.ok(!ok.stdout.includes(PRIVATE));
    const missing = runNode(CLI, ['--repo', exportTree, '--require-private']);
    assert.equal(missing.status, 2);
  } finally {
    rm(exportTree);
    rm(source);
  }
});

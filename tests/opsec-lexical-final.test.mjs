// Publication airlock, final pass — lexical audit of the final lot on the public export tree and licenses shipped
// in that tree. The export is produced by scripts/public-export/export.mjs (HEAD minus rules.json exclusions) in a
// temporary folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { auditLexicon, finalViolations } from '../scripts/opsec/lexical-audit.mjs';
import { put, rm, runNode, tmp } from './opsec-helpers.mjs';

const CONFIG = JSON.parse(readFileSync(join(ROOT, 'config', 'lexical-audit.json'), 'utf8'));
const EXPORT = join(ROOT, 'scripts', 'public-export', 'export.mjs');
const CLI = join(ROOT, 'scripts', 'opsec', 'lexical-audit.mjs');

test('final lexical audit + licenses — export tree (pool3d included): 0 lexical violation, 0 export trace, licenses present', { timeout: 300_000 }, () => {
  const work = tmp('opsec-final-export-');
  const tree = join(work, 'tree');
  try {
    // Deny-list check of the export on the tracked working tree (what the next commit publishes): 0 trace.
    const check = runNode(EXPORT, ['--check', '--files'], { cwd: ROOT });
    assert.equal(check.status, 0, `export traces:\n${check.stdout}\n${check.stderr}`);
    // Export tree of HEAD (git archive), written even when HEAD still lags behind the working tree.
    const ex = runNode(EXPORT, ['--out', tree], { cwd: ROOT });
    assert.ok([0, 1].includes(ex.status), `export failed:\n${ex.stdout}\n${ex.stderr}`);
    for (const p of ['apps/web/pool-3d.html', 'apps/web/src/pool3d/main.js', 'apps/web/vendor/three/build/three.module.js', 'README.md']) {
      assert.ok(existsSync(join(tree, p)), `${p} missing from the export`);
    }
    assert.equal(existsSync(join(tree, '.git')), false);
    assert.equal(existsSync(join(tree, 'docs', 'submission')), false);
    // Licenses travel with the code.
    for (const p of ['LICENSE', 'apps/web/licenses/three.LICENSE', 'apps/web/licenses/fonts/OFL-Inter.txt', 'apps/web/licenses/fonts/OFL-JetBrainsMono.txt']) {
      assert.ok(existsSync(join(tree, p)), `${p} missing from the export`);
    }
    assert.match(readFileSync(join(tree, 'LICENSE'), 'utf8'), /MIT License/);
    assert.match(readFileSync(join(tree, 'apps/web/licenses/three.LICENSE'), 'utf8'), /MIT/);
    for (const f of ['OFL-Inter.txt', 'OFL-JetBrainsMono.txt']) assert.match(readFileSync(join(tree, 'apps/web/licenses/fonts', f), 'utf8'), /SIL OPEN FONT LICENSE/i);

    const r = auditLexicon({ rootDir: tree, config: CONFIG, privateTerms: [] });
    assert.deepEqual(finalViolations(r), []);
    assert.equal(r.verdict, 'CLEAN');
    const cli = runNode(CLI, ['--final', '--tree', tree], { env: { OPSEC_PRIVATE_TERMS_FILE: '' } });
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    assert.match(cli.stdout, /"violations":\[\]/);
  } finally {
    rm(work);
  }
});

test('final lexical audit — a forbidden term planted in a fixture fails the final audit, with file and line', () => {
  const dir = tmp('opsec-final-fixture-');
  try {
    put(dir, 'packages/contracts/src/Escrow.sol', '// generic\n// shipped for a buildathon\ncontract E {}\n');
    put(dir, 'apps/web/src/pool3d/scene.js', '// clean\n');
    const r = auditLexicon({ rootDir: dir, config: CONFIG, privateTerms: [] });
    assert.deepEqual(finalViolations(r), [{ file: 'packages/contracts/src/Escrow.sol', line: 2, term: 'buildathon' }]);
    const cli = runNode(CLI, ['--final', '--tree', dir, '--config', join(ROOT, 'config', 'lexical-audit.json')], { env: { OPSEC_PRIVATE_TERMS_FILE: '' } });
    assert.notEqual(cli.status, 0);
    const json = JSON.parse(cli.stdout.trim().split('\n').pop());
    assert.deepEqual(json.violations, [{ file: 'packages/contracts/src/Escrow.sol', line: 2, term: 'buildathon' }]);
  } finally {
    rm(dir);
  }
});

// OpSec airlock: aggregator, publishable export, and no publishing action of any kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { runAirlock } from '../scripts/opsec/airlock.mjs';
import { exportReleaseTree, isExcluded, parseManifest, parseTar, ManifestError } from '../scripts/opsec/export-release-tree.mjs';
import { ALLOWED_SUBCOMMANDS } from '../scripts/opsec/git.mjs';
import { EMPTY_SLOT, PROOF_SLOTS } from '../scripts/opsec/readme-check.mjs';
import { commitAll, gitIn, initRepo, makeFixtures, put, rm, tmp } from './opsec-helpers.mjs';

const OPSEC_DIR = join(ROOT, 'scripts', 'opsec');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

/** Fake proof values, generated at run time (never written to the repository). */
function proofValues() {
  const addr = () => '0x' + randomBytes(20).toString('hex');
  const tx = () => '0x' + randomBytes(32).toString('hex');
  return {
    SEPOLIA_DAO_ESCROW_ADDRESS: addr(),
    SEPOLIA_PROOF_VERIFIER_ADDRESS: addr(),
    LASNA_REACTIVE_CONTRACT_ADDRESS: addr(),
    TX_SOURCE_MILESTONE_VERIFIED: tx(),
    TX_REACTIVE_LASNA: tx(),
    TX_CALLBACK_RELEASE_FUNDS: tx(),
    TX_CRON_REFUND_EXPIRED: tx(),
    DEMO_VIDEO_URL: 'https://video.example.org/omni-escrow-90s',
  };
}

/** "Ready" fake repository: real README with filled proofs, license with a holder, allowlisted tx hashes. */
function readyRepo() {
  const repo = initRepo();
  const values = proofValues();
  let readme = read('README.md');
  for (const slot of PROOF_SLOTS) {
    // Last cell of the row, empty or already filled in the real README: the fake value replaces it.
    readme = readme.replace(new RegExp(`^(\\| \`${slot}\` \\|.*\\| )[^|\\n]*?( \\|)$`, 'm'), `$1${values[slot]}$2`);
  }
  put(repo, 'README.md', readme);
  put(repo, 'LICENSE', read('LICENSE').replace('<LICENSE_HOLDER>', 'Fixture Holder'));
  put(repo, 'package.json', JSON.stringify({ name: 'fixture', private: true, license: 'MIT' }) + '\n');
  // Stub for every relative link of the README (the link check only needs the targets to exist).
  for (const [, target] of readme.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
    if (!/^[a-z]+:/i.test(target) && target !== 'LICENSE') put(repo, target, `# ${target}\n`);
  }
  for (const f of readdirSync(join(ROOT, 'packages', 'contracts', 'abi'))) put(repo, `packages/contracts/abi/${f}`, read('packages', 'contracts', 'abi', f));
  const entries = PROOF_SLOTS.filter((s) => s.startsWith('TX_')).map((s) => ({ kind: 'deployment-proof', value: values[s], reason: `fake proof ${s}`, source: 'test opsec-airlock' }));
  put(repo, 'config/opsec-allowlist.json', JSON.stringify({ _comment: 'fixture', entries }, null, 2));
  commitAll(repo, 'fixture release');
  return repo;
}

test('airlock — complete fake repository: READY_TO_PUBLISH; airlock.md report written', async () => {
  const repo = readyRepo();
  const out = tmp('opsec-airlock-out-');
  try {
    const r = await runAirlock({ repoDir: repo, outDir: out });
    assert.equal(r.verdict, 'READY_TO_PUBLISH', JSON.stringify({ readme: r.checks.readme.problems, license: r.checks.license.problems, history: r.checks.historyScan.verdict, exp: r.checks.exportScan.verdict, lex: r.checks.lexical.findings }));
    assert.deepEqual(Object.keys(r.checks).sort(), ['exportScan', 'historyScan', 'lexical', 'license', 'readme']);
    assert.match(readFileSync(join(out, 'airlock.md'), 'utf8'), /Verdict: READY_TO_PUBLISH/);
  } finally {
    rm(repo);
    rm(out);
  }
});

test('airlock — one finding is enough: BLOCKED (export); history only: BLOCKED in strict, reported in fresh-repo', async () => {
  const fx = makeFixtures();
  const repo = readyRepo();
  const out = tmp('opsec-airlock-out-');
  try {
    put(repo, 'docs/notes.md', `token ${fx.github}\n`);
    commitAll(repo, 'leak');
    const leak = await runAirlock({ repoDir: repo, outDir: out });
    assert.equal(leak.verdict, 'BLOCKED');
    assert.equal(leak.checks.exportScan.ok, false);
    assert.equal(leak.checks.historyScan.ok, false);
    const md = readFileSync(join(out, 'airlock.md'), 'utf8');
    assert.match(md, /Verdict: BLOCKED/);
    assert.ok(!md.includes(fx.github), 'value never shown in clear');

    gitIn(repo, ['rm', '-q', 'docs/notes.md']);
    commitAll(repo, 'removal');
    const strict = await runAirlock({ repoDir: repo, outDir: out });
    assert.equal(strict.checks.exportScan.ok, true);
    assert.equal(strict.checks.historyScan.ok, false);
    assert.equal(strict.verdict, 'BLOCKED');
    const fresh = await runAirlock({ repoDir: repo, outDir: out, route: 'fresh-repo' });
    assert.equal(fresh.verdict, 'READY_TO_PUBLISH');
    assert.ok(fresh.checks.historyScan.blocking > 0 && fresh.checks.historyScan.note);
  } finally {
    rm(repo);
    rm(out);
  }
});

test('airlock — license holder not filled, empty proof slot or forbidden term: BLOCKED', async () => {
  const repo = readyRepo();
  const out = tmp('opsec-airlock-out-');
  try {
    // Unfilled template, rebuilt from the real license (whose holder may already be filled).
    put(repo, 'LICENSE', read('LICENSE').replace(/^(Copyright \(c\) \d{4} ).+$/m, '$1<LICENSE_HOLDER>'));
    commitAll(repo, 'license template');
    const lic = await runAirlock({ repoDir: repo, outDir: out });
    assert.equal(lic.verdict, 'BLOCKED');
    assert.ok(lic.checks.license.problems.some((p) => p.includes('<LICENSE_HOLDER>')));
    // README with emptied proof slots (the real README may already be filled).
    let empty = read('README.md');
    for (const slot of PROOF_SLOTS) {
      empty = empty.replace(new RegExp(`^(\\| \`${slot}\` \\|.*\\| )[^|\\n]*?( \\|)$`, 'm'), `$1${EMPTY_SLOT}$2`);
    }
    put(repo, 'README.md', empty);
    put(repo, 'packages/contracts/src/Esc.sol', `// ${['hack', 'athon'].join('')}\n`);
    commitAll(repo, 'empty readme');
    const rd = await runAirlock({ repoDir: repo, outDir: out });
    assert.equal(rd.checks.readme.ok, false);
    assert.ok(rd.checks.readme.problems.some((p) => p.startsWith('slot not filled')));
    assert.equal(rd.checks.lexical.ok, false);
  } finally {
    rm(repo);
    rm(out);
  }
});

test('export — HEAD minus the manifest, in a temporary folder, without .git', () => {
  const repo = initRepo();
  try {
    put(repo, 'a.txt', 'a\n');
    put(repo, 'docs/internal/notes.md', 'b\n');
    put(repo, 'x/run.sh', '#!/bin/sh\n');
    const longPath = `${'d'.repeat(60)}/${'e'.repeat(60)}/long.txt`;
    put(repo, longPath, 'long\n');
    commitAll(repo, 'tree');
    put(repo, 'uncommitted.txt', 'x\n');
    const ex = exportReleaseTree({ repoDir: repo, manifest: { exclude: ['docs/internal/'] } });
    try {
      assert.deepEqual(ex.files, ['a.txt', longPath, 'x/run.sh'].sort());
      assert.deepEqual(ex.excluded, ['docs/internal/notes.md']);
      assert.equal(existsSync(join(ex.exportDir, '.git')), false);
      assert.equal(readFileSync(join(ex.exportDir, longPath), 'utf8'), 'long\n');
      assert.equal(existsSync(join(ex.exportDir, 'uncommitted.txt')), false);
    } finally {
      rm(dirname(ex.exportDir));
    }
  } finally {
    rm(repo);
  }
  assert.equal(isExcluded('docs/NOTES.md', ['docs/NOTES.md']), true);
  assert.equal(isExcluded('docs/NOTES.md.bak', ['docs/NOTES.md']), false);
  for (const bad of [['docs/*'], ['../x'], ['/abs']]) assert.throws(() => parseManifest({ exclude: bad }), ManifestError);
  assert.deepEqual(parseTar(Buffer.alloc(1024)), []);
  const manifest = JSON.parse(read('config', 'release-manifest.json'));
  assert.ok(Array.isArray(manifest.exclude) && manifest._comment);
});

test('static: no airlock script pushes, adds a remote, creates a repository or calls the network', () => {
  const files = readdirSync(OPSEC_DIR).filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length >= 7, files.join(','));
  for (const f of files) {
    const src = readFileSync(join(OPSEC_DIR, f), 'utf8');
    for (const re of [/git\s+push/i, /remote\s+add/i, /gh\s+repo/i, /\bfetch\s*\(/, /node:https?['"]/, /require\(\s*['"]https?['"]\s*\)/, /XMLHttpRequest/, /WebSocket/, /['"](?:push|remote|fetch|send-pack|init|commit)['"]/, /from\s+['"](?:axios|undici|node-fetch)['"]/]) {
      assert.doesNotMatch(src, re, `${f}: ${re}`);
    }
    const spawns = /node:child_process/.test(src);
    assert.equal(spawns, ['git.mjs', 'clean-clone-check.mjs'].includes(f), `${f}: unexpected process spawn`);
  }
  for (const sub of ALLOWED_SUBCOMMANDS) assert.ok(!['push', 'remote', 'fetch', 'pull', 'init', 'commit', 'send-pack'].includes(sub), sub);
});

test('package.json: opsec scripts wired, no dependency at the root', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const s of ['opsec:scan', 'opsec:lexical', 'opsec:clean-clone', 'opsec:export', 'opsec:airlock']) assert.match(pkg.scripts[s], /^node scripts\/opsec\/[a-z-]+\.mjs$/, s);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

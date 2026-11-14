// Secret and personal-data scan over the whole git history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { AllowlistError, parseAllowlist, scanRepository, scanTree } from '../scripts/opsec/secret-scan.mjs';
import { maskValue, isReservedEmail } from '../scripts/opsec/patterns.mjs';
import { commitAll, gitIn, initRepo, makeFixtures, put, rm, runNode, tmp } from './opsec-helpers.mjs';

const SCAN = join(ROOT, 'scripts', 'opsec', 'secret-scan.mjs');
const REAL_ALLOWLIST = JSON.parse(readFileSync(join(ROOT, 'config', 'opsec-allowlist.json'), 'utf8'));
const EMPTY_ALLOWLIST = { _comment: 'empty', entries: [] };

/** Fake repository: an old commit with every leak, then a commit that removes them. */
function leakyRepo(fx) {
  const repo = initRepo();
  put(repo, 'src/config.js', [
    `const key = '${fx.hex64}';`,
    `const apiKey = '${fx.skApi}';`,
    `const router = '${fx.skOrV1}';`,
    `const google = '${fx.google}';`,
    `const gh = '${fx.github}';`,
    `const home = '${fx.localPath}';`,
    `const contact = '${fx.email}';`,
  ].join('\n') + '\n');
  put(repo, '.env', 'API_URL=local\n');
  const leakCommit = commitAll(repo, 'initial add', { GIT_AUTHOR_EMAIL: fx.email, GIT_AUTHOR_NAME: 'Fixture Person' });
  gitIn(repo, ['rm', '-q', '-r', 'src', '.env']);
  put(repo, 'README.md', '# clean\n');
  const cleanCommit = commitAll(repo, 'removal');
  return { repo, leakCommit, cleanCommit };
}

function find(findings, rule, location = 'content') {
  return findings.filter((f) => f.rule === rule && f.location === location);
}

test('history: each leak from an old, later removed commit is detected (rule, file, commit, BLOCKING)', async () => {
  const fx = makeFixtures();
  const { repo, leakCommit } = leakyRepo(fx);
  try {
    const r = await scanRepository({ repoDir: repo, allowlist: EMPTY_ALLOWLIST });
    assert.equal(r.verdict, 'BLOCKED');
    assert.equal(r.scannedCommits, 2);
    for (const rule of ['PRIVATE_KEY_HEX64', 'SK_API_TOKEN', 'SK_OR_V1_TOKEN', 'GOOGLE_AIZA', 'GITHUB_GHP', 'LOCAL_PATH_USERS', 'EMAIL']) {
      const hits = find(r.findings, rule);
      assert.ok(hits.length >= 1, `${rule} not detected`);
      for (const h of hits) {
        assert.equal(h.file, 'src/config.js', rule);
        assert.equal(h.commit, leakCommit, rule);
        assert.equal(h.decision, 'BLOCKING', rule);
        assert.equal(h.reason, null);
        assert.ok(Number.isInteger(h.line) && h.line >= 1);
      }
    }
    const env = find(r.findings, 'DOTENV_FILE', 'path');
    assert.equal(env.length, 1);
    assert.deepEqual([env[0].file, env[0].commit, env[0].decision, env[0].line], ['.env', leakCommit, 'BLOCKING', null]);
    const author = find(r.findings, 'EMAIL', 'author');
    assert.equal(author.length, 1, 'author e-mail detected once');
    assert.deepEqual([author[0].file, author[0].commit, author[0].decision], [null, leakCommit, 'BLOCKING']);
    // Fake @example.invalid identity (reserved domain): never personal data.
    assert.equal(find(r.findings, 'EMAIL', 'committer').length, 0);
  } finally {
    rm(repo);
  }
});

test('CLI: exit code 1 on a leaking history; exit code 2 and INCOMPLETE outside a git repository', async () => {
  const fx = makeFixtures();
  const { repo } = leakyRepo(fx);
  const out = tmp('opsec-out-');
  const nogit = tmp('opsec-nogit-');
  try {
    const allow = join(out, 'allow.json');
    writeFileSync(allow, JSON.stringify(EMPTY_ALLOWLIST));
    const r = runNode(SCAN, ['--repo', repo, '--out', out, '--allowlist', allow]);
    assert.equal(r.status, 1, r.stderr);
    const json = JSON.parse(readFileSync(join(out, 'secret-scan.json'), 'utf8'));
    assert.equal(json.verdict, 'BLOCKED');

    put(nogit, 'leak.txt', `k=${fx.hex64}\n`);
    const r2 = runNode(SCAN, ['--repo', nogit, '--out', join(out, 'nogit')]);
    assert.equal(r2.status, 2, r2.stdout + r2.stderr);
    const res = await scanRepository({ repoDir: nogit, allowlist: EMPTY_ALLOWLIST });
    assert.equal(res.verdict, 'INCOMPLETE');
    assert.deepEqual(res.findings, []);
    // Repository without any commit: no history, never a success.
    const empty = initRepo();
    try {
      assert.equal((await scanRepository({ repoDir: empty, allowlist: EMPTY_ALLOWLIST })).verdict, 'INCOMPLETE');
      assert.equal(runNode(SCAN, ['--repo', empty, '--out', join(out, 'empty')]).status, 2);
    } finally {
      rm(empty);
    }
  } finally {
    rm(repo);
    rm(out);
    rm(nogit);
  }
});

test('all branches, messages (trailers) and the tracked working tree are covered', async () => {
  const fx = makeFixtures();
  const repo = initRepo();
  try {
    put(repo, 'a.txt', 'clean\n');
    commitAll(repo, 'base');
    gitIn(repo, ['checkout', '-q', '-b', 'side']);
    put(repo, 'side.txt', `token ${fx.github}\n`);
    const side = commitAll(repo, `branch\n\n${['Co', 'Authored', 'By'].join('-')}: X <${fx.email}>`);
    gitIn(repo, ['checkout', '-q', 'main']);
    put(repo, 'wip.txt', `path ${fx.localPath}\n`); // not committed, not ignored
    const r = await scanRepository({ repoDir: repo, allowlist: EMPTY_ALLOWLIST, includeUntracked: true });
    const gh = find(r.findings, 'GITHUB_GHP');
    assert.deepEqual([gh[0].file, gh[0].commit], ['side.txt', side]);
    const trailer = find(r.findings, 'EMAIL', 'message');
    assert.deepEqual([trailer[0].file, trailer[0].commit], [null, side]);
    const wip = find(r.findings, 'LOCAL_PATH_USERS');
    assert.deepEqual([wip[0].file, wip[0].commit], ['wip.txt', null]);
    const only = await scanRepository({ repoDir: repo, allowlist: EMPTY_ALLOWLIST, includeHistory: false, includeUntracked: true });
    assert.equal(only.findings.some((f) => f.rule === 'GITHUB_GHP'), false, 'tree-only mode: the branch is not read');
    assert.equal(only.findings.some((f) => f.rule === 'LOCAL_PATH_USERS'), true);
    const tracked = await scanRepository({ repoDir: repo, allowlist: EMPTY_ALLOWLIST, includeHistory: false });
    assert.equal(tracked.findings.some((f) => f.rule === 'LOCAL_PATH_USERS'), false, 'by default: tracked files only');
  } finally {
    rm(repo);
  }
});

test('exact-value allowlist: CRON topic → ALLOWLISTED; other 64 hex in the same file → BLOCKING', async () => {
  const cron = REAL_ALLOWLIST.entries.find((e) => e.kind === 'cron-topic');
  assert.ok(cron && cron.reason && cron.source);
  const other = makeFixtures().hex64;
  const repo = initRepo();
  try {
    put(repo, 'reactive.js', `export const CRON = '${cron.value}';\nexport const OTHER = '${other}';\n`);
    commitAll(repo, 'topics');
    const r = await scanRepository({ repoDir: repo, allowlist: REAL_ALLOWLIST });
    const hex = find(r.findings, 'PRIVATE_KEY_HEX64');
    assert.equal(hex.length, 2);
    const byLine = Object.fromEntries(hex.map((f) => [f.line, f]));
    assert.equal(byLine[1].decision, 'ALLOWLISTED');
    assert.equal(byLine[1].reason, cron.reason);
    assert.equal(byLine[2].decision, 'BLOCKING');
    assert.equal(r.verdict, 'BLOCKED');
    // Topic only: not blocking.
    put(repo, 'reactive.js', `export const CRON = '${cron.value.toUpperCase().replace('0X', '0x')}';\n`);
    commitAll(repo, 'topic only');
    const only = await scanRepository({ repoDir: repo, allowlist: REAL_ALLOWLIST, includeHistory: false });
    assert.equal(only.verdict, 'CLEAN');
    assert.equal(only.findings[0].decision, 'ALLOWLISTED');
  } finally {
    rm(repo);
  }
});

test('an entry without reason or source (or a pattern) makes loading fail; CLI exit code 2', () => {
  const base = { kind: 'cron-topic', value: REAL_ALLOWLIST.entries[0].value, reason: 'r', source: 's' };
  assert.equal(parseAllowlist({ entries: [base] }).size, 1);
  for (const bad of [
    { ...base, reason: undefined },
    { ...base, source: '' },
    { ...base, kind: 'anything' },
    { ...base, value: '0x*' },
    { ...base, file: 'docs/' },
  ]) {
    assert.throws(() => parseAllowlist({ entries: [JSON.parse(JSON.stringify(bad))] }), AllowlistError, JSON.stringify(bad));
  }
  assert.throws(() => parseAllowlist({ entries: [], excludeFiles: ['docs/'] }), AllowlistError);
  const repo = initRepo();
  const out = tmp('opsec-out-');
  try {
    put(repo, 'a.txt', 'x\n');
    commitAll(repo, 'a');
    const bad = join(out, 'bad.json');
    writeFileSync(bad, JSON.stringify({ entries: [{ kind: 'cron-topic', value: base.value, reason: 'r' }] }));
    const r = runNode(SCAN, ['--repo', repo, '--out', out, '--allowlist', bad]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /source required/);
  } finally {
    rm(repo);
    rm(out);
  }
});

test('allowlisted CRON topics equal keccak256("CronN(uint256)") (computed with the installed ethers)', () => {
  const require = createRequire(join(ROOT, 'packages', 'notifier', 'package.json'));
  const { utils } = require('ethers');
  const crons = REAL_ALLOWLIST.entries.filter((e) => e.kind === 'cron-topic');
  assert.equal(crons.length, 2);
  const expected = ['Cron100(uint256)', 'Cron1000(uint256)'].map((s) => utils.id(s));
  assert.deepEqual(crons.map((e) => e.value.toLowerCase()), expected);
  for (const e of REAL_ALLOWLIST.entries) assert.ok(e.reason && e.source, e.value);
});

test('JSON and Markdown reports: never the full value of a secret; reports/opsec/ and the private list ignored', () => {
  const fx = makeFixtures();
  const { repo } = leakyRepo(fx);
  const out = tmp('opsec-out-');
  try {
    const allow = join(out, 'allow.json');
    writeFileSync(allow, JSON.stringify(EMPTY_ALLOWLIST));
    const r = runNode(SCAN, ['--repo', repo, '--out', out, '--allowlist', allow]);
    assert.equal(r.status, 1);
    const reports = [readFileSync(join(out, 'secret-scan.json'), 'utf8'), readFileSync(join(out, 'secret-scan.md'), 'utf8'), r.stdout, r.stderr];
    for (const [name, value] of Object.entries(fx)) {
      for (const text of reports) assert.ok(!text.includes(value), `${name} in clear in a report`);
      assert.ok(!maskValue(value).includes(value));
    }
    for (const raw of [fx.hex64.slice(2), fx.skOrV1.split('-').pop()]) for (const text of reports) assert.ok(!text.includes(raw));
    assert.match(reports[1], /\| PRIVATE_KEY_HEX64 \| src\/config\.js \| [0-9a-f]{12} \| content \| 1 \|/);
  } finally {
    rm(repo);
    rm(out);
  }
  const lines = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  for (const l of ['reports/opsec/', 'config/lexical-denylist.local.json', '.env', '.env.*']) assert.ok(lines.includes(l), l);
});

test('airlock files trigger no BLOCKING finding (tree only)', async () => {
  const paths = [
    'scripts/opsec', 'config/opsec-allowlist.json', 'config/lexical-audit.json', 'config/lexical-denylist.example.json',
    'config/release-manifest.json', 'tests/opsec-*.test.mjs', 'tests/opsec-helpers.mjs', 'tests/readme-jury.test.mjs',
    'README.md', 'LICENSE',
  ];
  const r = await scanRepository({ repoDir: ROOT, includeHistory: false, paths, includeUntracked: true });
  assert.notEqual(r.verdict, 'INCOMPLETE', r.error);
  assert.ok(r.scannedWorktreeFiles >= 18, `files scanned: ${r.scannedWorktreeFiles}`);
  assert.deepEqual(r.findings.filter((f) => f.decision === 'BLOCKING'), []);
  assert.equal(r.verdict, 'CLEAN');
});

test('full repository tree (tracked files, no history): no BLOCKING finding', async () => {
  const r = await scanRepository({ repoDir: ROOT, includeHistory: false });
  assert.deepEqual(r.findings.filter((f) => f.decision === 'BLOCKING').map((f) => `${f.rule} ${f.file}:${f.line}`), []);
});

test('scanTree (export without .git) and rules: reserved domains excluded, .env.example templates allowed', async () => {
  assert.equal(isReservedEmail(['a', 'example.invalid'].join('@')), true);
  assert.equal(isReservedEmail(['a', 'mail-fixture.org'].join('@')), false);
  // GitHub privacy alias: exact format only.
  assert.equal(isReservedEmail(['1234567+some-login', 'users.noreply.github.com'].join('@')), true);
  assert.equal(isReservedEmail(['some-login', 'users.noreply.github.com'].join('@')), false);
  assert.equal(isReservedEmail(['1234567+some-login', 'users.noreply.github.com.mail-fixture.org'].join('@')), false);
  assert.equal(isReservedEmail(['1234567+some-login', 'noreply.github.com'].join('@')), false);
  const dir = tmp('opsec-tree-');
  try {
    put(dir, '.env.example', 'API_URL=\n');
    put(dir, 'sub/.env.local', 'API_URL=x\n');
    put(dir, 'b.bin', Buffer.from([0, 1, 2]));
    const r = await scanTree({ rootDir: dir, allowlist: EMPTY_ALLOWLIST });
    assert.deepEqual(r.findings.map((f) => [f.rule, f.file]), [['DOTENV_FILE', 'sub/.env.local']]);
    assert.equal(r.skippedBinary, 1);
  } finally {
    rm(dir);
  }
});

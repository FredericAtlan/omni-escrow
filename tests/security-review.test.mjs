// Security review report: structure and traceability between each finding and its forge test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = join(ROOT, 'docs/security/SECURITY-REVIEW.md');
const SECURITY_DIR = join(ROOT, 'packages/contracts/test/security');
const TEST_DIR = join(ROOT, 'packages/contracts/test');

const SECTIONS = [
  '## Threat model',
  '## Method',
  '## Static analysis',
  '## Findings',
  '## Threats covered without defect',
  '## Appendix — below the threshold',
];
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const STATUSES = ['accepted', 'documented — fix deferred'];
// Fixed finding (M-1, L-3): "fixed — <path>::<test>".
const FIXED_STATUS = /^fixed — packages\/contracts\/test\/\S+\.t\.sol::test_\w+/;
const validStatus = (s) => STATUSES.includes(s) || FIXED_STATUS.test(s);
const THREATS = [
  'Proof replay',
  'Third-party signature',
  'Deadline/proof race',
  'Double payment',
  'Reactive debt',
  'NotEscrowDAO',
  'Fee-on-transfer tokens',
];
const EXPECTED_FILES = [
  'ThreatProof.t.sol',
  'ThreatLifecycle.t.sol',
  'FeeOnTransfer.t.sol',
  'EscrowHandler.sol',
  'EscrowInvariants.t.sol',
  'SecurityFixes.t.sol',
];

function solFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...solFiles(p));
    else if (name.endsWith('.sol')) out.push(p);
  }
  return out;
}

const report = readFileSync(REPORT, 'utf8');
const allTestSource = solFiles(TEST_DIR).map((f) => readFileSync(f, 'utf8')).join('\n');
const securitySource = solFiles(SECURITY_DIR).map((f) => readFileSync(f, 'utf8')).join('\n');

function section(title) {
  const start = report.indexOf(title);
  assert.ok(start >= 0, `missing section: ${title}`);
  const next = report.indexOf('\n## ', start + title.length);
  return report.slice(start, next < 0 ? undefined : next);
}

function tableRows(text) {
  return text
    .split('\n')
    .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l))
    .slice(1) // header
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}

function definedTest(name) {
  return new RegExp(`function\\s+${name}\\s*\\(`).test(allTestSource);
}

const findingRows = [...tableRows(section('## Findings')), ...tableRows(section('## Appendix — below the threshold'))];

test('security test files are present', () => {
  for (const f of EXPECTED_FILES) assert.ok(existsSync(join(SECURITY_DIR, f)), `missing: ${f}`);
  assert.ok(existsSync(join(TEST_DIR, 'mocks/MockFeeToken.sol')));
});

test('the report contains every section, in order', () => {
  let last = -1;
  for (const s of SECTIONS) {
    const i = report.indexOf(s);
    assert.ok(i > last, `section missing or out of order: ${s}`);
    last = i;
  }
});

test('findings table: expected header and columns', () => {
  const header = '| ID | Severity | Contract | Title | Proof test | Status | Recommendation |';
  assert.ok(section('## Findings').includes(header));
  assert.ok(section('## Appendix — below the threshold').includes(header));
  assert.ok(findingRows.length > 0);
  for (const row of findingRows) assert.equal(row.length, 7, `malformed row: ${row.join(' | ')}`);
});

test('severity, status and recommendation of each finding; >= medium in Findings', () => {
  const main = tableRows(section('## Findings'));
  const annex = tableRows(section('## Appendix — below the threshold'));
  for (const [id, sev, , , , status, reco] of findingRows) {
    assert.match(id, /^[A-Z]-\d+$/, `identifier: ${id}`);
    assert.ok(SEVERITIES.includes(sev), `unknown severity for ${id}: ${sev}`);
    assert.ok(validStatus(status), `invalid triage status for ${id}: ${status}`);
    assert.ok(reco.length > 3, `missing recommendation for ${id}`);
  }
  for (const [id, sev] of main) assert.ok(['critical', 'high', 'medium'].includes(sev), `${id} below the threshold`);
  for (const [id, sev] of annex) assert.ok(['low', 'info'].includes(sev), `${id} above the threshold in the appendix`);
});

test('every cited test exists in the forge tests', () => {
  const cited = [...report.matchAll(/`((?:test_|testFuzz_|invariant_)\w+)`/g)].map((m) => m[1]);
  assert.ok(cited.length >= 20, 'too few cited tests');
  for (const name of new Set(cited)) assert.ok(definedTest(name), `cited test not found: ${name}`);
});

test('traceability: proof test named after the finding and tagged @custom:finding', () => {
  for (const [id, , , , proof] of findingRows) {
    const name = proof.replace(/`/g, '');
    const prefix = `test_${id.replace('-', '')}_`;
    assert.ok(name.startsWith(prefix), `${id}: proof test badly named (${name})`);
    assert.ok(definedTest(name), `${id}: test missing (${name})`);
    const re = new RegExp(`@custom:finding ${id}\\b[\\s\\S]{0,80}?function\\s+${name}\\s*\\(`);
    assert.ok(re.test(securitySource), `${id}: @custom:finding tag missing before ${name}`);
  }
  // Converse: every tag in the tests appears in the report.
  const tagged = new Set([...securitySource.matchAll(/@custom:finding ([A-Z]-\d+)/g)].map((m) => m[1]));
  const reported = new Set(findingRows.map((r) => r[0]));
  for (const id of tagged) assert.ok(reported.has(id), `finding ${id} tagged but missing from the report`);
});

test('the 7 threats in scope are covered (finding or threat without defect)', () => {
  const covered = tableRows(section('## Threats covered without defect'));
  for (const threat of THREATS) {
    const rows = covered.filter((r) => r[0] === threat);
    assert.ok(rows.length > 0, `threat not covered: ${threat}`);
    for (const r of rows) assert.match(r[2], /`(test_|testFuzz_|invariant_)\w+`/);
  }
});

test('static analysis: honest status, no invented result', () => {
  const s = section('## Static analysis');
  assert.ok(/not run — tool not available/.test(s) || /run with /.test(s));
});

test('invariants and fuzzing: names and inline setting at 1000 runs', () => {
  const inv = readFileSync(join(SECURITY_DIR, 'EscrowInvariants.t.sol'), 'utf8');
  assert.match(inv, /function invariant_fundsConservation\(/);
  assert.match(inv, /function invariant_singleOutcomePerEscrow\(/);
  const fuzz = [...securitySource.matchAll(/forge-config: default\.fuzz\.runs = 1000\s*\n\s*function (testFuzz_\w+)/g)];
  assert.ok(fuzz.length >= 3, `at least 3 fuzz tests at 1000 runs (found ${fuzz.length})`);
  const handler = readFileSync(join(SECURITY_DIR, 'EscrowHandler.sol'), 'utf8');
  for (const fn of ['lock', 'submitProof', 'releaseViaProxy', 'refund', 'refundExpiredViaProxy', 'claimFallback', 'extendDeadline', 'warp']) {
    assert.match(handler, new RegExp(`function ${fn}\\(`), `handler action missing: ${fn}`);
  }
});

test('security tests neither write an ERC20 interface nor import a copied library', () => {
  const mock = readFileSync(join(TEST_DIR, 'mocks/MockFeeToken.sol'), 'utf8');
  assert.match(mock, /import \{IERC20Minimal\} from "\.\.\/\.\.\/src\/interfaces\/IERC20Minimal\.sol"/);
  assert.doesNotMatch(securitySource + mock, /interface\s+IERC20/);
});

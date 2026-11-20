// Audit fix M11: static security checks of .github/workflows/paid-on-merge.yml (text reading, no YAML dependency).
// The checker is applied to the real workflow (no violation) and to mutated copies (each unsafe pattern is caught).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const WORKFLOW = read('.github', 'workflows', 'paid-on-merge.yml');
const COCKPIT = read('.github', 'workflows', 'cockpit-pages.yml');
const RUNBOOK = read('docs', 'RUNBOOK.md');
const SCRIPT_DIR = join(ROOT, 'scripts', 'paid-on-merge');

const SHA40 = /^[0-9a-f]{40}$/;
const TRUSTED_REF = '${{ github.event.pull_request.base.sha }}';
const UNTRUSTED_REF = /head\.sha|merge_commit_sha|refs\/pull|head_ref|head\.ref|github\.sha/;

/** Commit SHAs pinned in cockpit-pages.yml (`uses: owner/repo@<40 hex>`). */
export function pinnedShasOf(yml) {
  return new Set([...yml.matchAll(/uses:\s*[^\s@]+@([0-9a-f]{40})\b/g)].map((m) => m[1]));
}

/** Text of the "Enabling paid-on-merge" section of the runbook. */
export function runbookSection(md) {
  const start = md.indexOf('## Enabling paid-on-merge');
  if (start < 0) return '';
  const next = md.indexOf('\n## ', start + 3);
  return next < 0 ? md.slice(start) : md.slice(start, next);
}

/** Action references listed in the runbook section as kept without a pinned SHA (`owner/repo@tag` in backticks). */
export function runbookRefsOf(md) {
  return new Set([...runbookSection(md).matchAll(/`([\w.-]+\/[\w.-]+@[\w.-]+)`/g)].map((m) => m[1]));
}

const codeLines = (yml) => yml.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
const indentOf = (l) => l.length - l.trimStart().length;

/** Returns the list of security violations of a paid-on-merge workflow text. */
export function workflowViolations(yml, { pinnedShas, runbookRefs }) {
  const v = [];
  const lines = codeLines(yml);
  const code = lines.join('\n');
  const prTarget = /^\s{2}pull_request_target:/m.test(code);

  // 1. Untrusted checkout: any ref pointing at PR code; under pull_request_target, only the base commit of the PR (M14).
  for (const l of lines) {
    const m = /^\s*ref:\s*(.+)$/.exec(l);
    if (!m) continue;
    if (UNTRUSTED_REF.test(m[1])) v.push(`untrusted-checkout: ${m[1].trim()}`);
    else if (prTarget && m[1].trim() !== TRUSTED_REF) v.push(`checkout-not-base-sha: ${m[1].trim()}`);
  }
  // Every checkout step must set the trusted ref explicitly (an explicit ref keeps it reviewable) and drop the token.
  const steps = code.split(/\n(?=\s{6}- )/);
  for (const s of steps) {
    if (!/uses:\s*actions\/checkout@/.test(s)) continue;
    if (!s.includes(`ref: ${TRUSTED_REF}`)) v.push('checkout-without-trusted-ref');
    if (!/persist-credentials:\s*false/.test(s)) v.push('checkout-persists-credentials');
  }

  // 2. Actions pinned by a SHA taken from cockpit-pages.yml, or listed in the runbook.
  for (const m of code.matchAll(/uses:\s*([^\s@]+)@(\S+)/g)) {
    const [, action, ref] = m;
    if (SHA40.test(ref)) {
      if (!pinnedShas.has(ref)) v.push(`sha-not-from-cockpit-pages: ${action}@${ref}`);
    } else if (!runbookRefs.has(`${action}@${ref}`)) {
      v.push(`unpinned-action: ${action}@${ref}`);
    }
  }

  // 3. npm ci only.
  if (/\bnpm\s+(install|i|add)\b/.test(code)) v.push('npm-install');
  if (!/\bnpm ci\b/.test(code)) v.push('missing-npm-ci');

  // 4. Workflow-level permissions: {}.
  if (!/^permissions:\s*\{\}\s*$/m.test(code)) v.push('missing-workflow-permissions-empty');

  // 5. merged == true condition.
  if (!/^\s*if:.*github\.event\.pull_request\.merged == true/m.test(code)) v.push('missing-merged-condition');

  // 6. No PR expression interpolated into a run: block (inline or multi-line).
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const body = [m[3]];
    const base = indentOf(lines[i]);
    for (let k = i + 1; k < lines.length && indentOf(lines[k]) > base; k++) body.push(lines[k]);
    if (/\$\{\{\s*github\.event\.pull_request\./.test(body.join('\n'))) v.push('pr-expression-in-run');
  }

  // 8. M14: the key is never released for code the PR could have changed: a guard step refuses a PR touching the
  // proof scripts, their lockfile or .github, and it runs before the checkout.
  const guard = code.indexOf('scripts/paid-on-merge/|');
  if (guard < 0 || !/\\\.github\//.test(code) || !/exit 1/.test(code)) v.push('missing-protected-paths-guard');
  else if (code.indexOf('actions/checkout@') >= 0 && guard > code.indexOf('actions/checkout@')) v.push('guard-after-checkout');
  if (/default_branch/.test(code)) v.push('default-branch-reference');

  // 7. Protected environment.
  if (!/^\s+environment:\s*paid-on-merge\s*$/m.test(code)) v.push('missing-protected-environment');
  return v;
}

const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020';
const OPTS = { pinnedShas: pinnedShasOf(COCKPIT), runbookRefs: runbookRefsOf(RUNBOOK) };
const has = (yml, rule) => workflowViolations(yml, OPTS).some((x) => x.startsWith(rule));

test('paid-on-merge.yml: no security violation', () => {
  assert.deepEqual(workflowViolations(WORKFLOW, OPTS), []);
});

test('checkout of PR code (head.sha, merge_commit_sha, refs/pull) is caught', () => {
  for (const bad of [
    '${{ github.event.pull_request.head.sha }}',
    '${{ github.event.pull_request.merge_commit_sha }}',
    'refs/pull/${{ github.event.number }}/merge',
    '${{ github.head_ref }}',
  ]) {
    const mutated = WORKFLOW.replace(`ref: ${TRUSTED_REF}`, `ref: ${bad}`);
    assert.notEqual(mutated, WORKFLOW);
    assert.ok(has(mutated, 'untrusted-checkout'), bad);
  }
  assert.ok(has(WORKFLOW.replace(`ref: ${TRUSTED_REF}`, 'ref: some-branch'), 'checkout-not-base-sha'));
  const persisting = WORKFLOW.replace(/^(\s+)persist-credentials: false$/m, '$1persist-credentials: true');
  assert.notEqual(persisting, WORKFLOW);
  assert.ok(has(persisting, 'checkout-persists-credentials'));
});

test('the workflow pins checkout and setup-node by the cockpit-pages SHAs', () => {
  assert.ok(WORKFLOW.includes(CHECKOUT) && WORKFLOW.includes(SETUP_NODE));
  assert.ok(COCKPIT.includes(CHECKOUT) && COCKPIT.includes(SETUP_NODE));
});

test('action not pinned by a cockpit-pages SHA nor listed in the runbook is caught', () => {
  assert.ok(has(WORKFLOW.replace(SETUP_NODE, 'actions/setup-node@v5'), 'unpinned-action'));
  assert.ok(has(WORKFLOW.replace(CHECKOUT, 'actions/cache@v4'), 'unpinned-action'));
  assert.ok(has(WORKFLOW.replace(CHECKOUT, `actions/checkout@${'ab'.repeat(20)}`), 'sha-not-from-cockpit-pages'));
  // A SHA pinned in cockpit-pages.yml is accepted.
  const sha = 'cd'.repeat(20);
  const opts = { pinnedShas: new Set([sha, ...OPTS.pinnedShas]), runbookRefs: OPTS.runbookRefs };
  assert.deepEqual(workflowViolations(WORKFLOW.replace(CHECKOUT, `actions/checkout@${sha}`), opts), []);
  assert.deepEqual([...pinnedShasOf(`      - uses: actions/checkout@${sha} # v4`)], [sha]);
});

test('npm install instead of npm ci is caught', () => {
  const mutated = WORKFLOW.replace('npm ci --ignore-scripts', 'npm install --ignore-scripts');
  assert.ok(has(mutated, 'npm-install'));
  assert.ok(has(mutated, 'missing-npm-ci'));
});

test('missing workflow-level permissions: {} is caught', () => {
  assert.ok(has(WORKFLOW.replace('\npermissions: {}\n', '\n'), 'missing-workflow-permissions-empty'));
  assert.ok(has(WORKFLOW.replace('\npermissions: {}\n', '\npermissions:\n  contents: write\n'), 'missing-workflow-permissions-empty'));
});

test('missing merged == true condition is caught', () => {
  const mutated = WORKFLOW.replace('github.event.pull_request.merged == true && ', '');
  assert.notEqual(mutated, WORKFLOW);
  assert.ok(has(mutated, 'missing-merged-condition'));
});

test('a PR expression interpolated into run: is caught (inline and multi-line)', () => {
  const inline = WORKFLOW.replace(
    'run: node scripts/paid-on-merge/submit-proof.mjs --dry-run',
    'run: node scripts/paid-on-merge/submit-proof.mjs --dry-run "${{ github.event.pull_request.title }}"',
  );
  assert.ok(has(inline, 'pr-expression-in-run'));
  const block = WORKFLOW.replace(
    'run: node scripts/paid-on-merge/submit-proof.mjs --live',
    'run: |\n          echo "${{ github.event.pull_request.head.ref }}"\n          node scripts/paid-on-merge/submit-proof.mjs --live',
  );
  assert.ok(has(block, 'pr-expression-in-run'));
  // Passing PR data through env stays allowed.
  assert.match(WORKFLOW, /MERGE_COMMIT_SHA: \$\{\{ github\.event\.pull_request\.merge_commit_sha \}\}/);
});

test('protected environment, job permissions and npm ci in the script folder', () => {
  assert.ok(has(WORKFLOW.replace('environment: paid-on-merge', 'environment: other'), 'missing-protected-environment'));
  assert.match(WORKFLOW, /permissions:\n {6}contents: read\n {6}pull-requests: read\n/);
  assert.match(WORKFLOW, /working-directory: scripts\/paid-on-merge\n {8}run: npm ci/);
});

test('lockfile: committed next to package.json, or its generation is an explicit runbook step', () => {
  const pkg = JSON.parse(readFileSync(join(SCRIPT_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.private, true);
  assert.equal(pkg.dependencies.ethers, '5.8.0', 'same exact version as the project setup');
  const section = runbookSection(RUNBOOK);
  if (existsSync(join(SCRIPT_DIR, 'package-lock.json'))) {
    const lock = JSON.parse(readFileSync(join(SCRIPT_DIR, 'package-lock.json'), 'utf8'));
    assert.equal(lock.packages['node_modules/ethers'].version, '5.8.0');
  } else {
    assert.match(section, /npm install --package-lock-only/, 'runbook step to generate the lockfile');
    assert.match(section, /scripts\/paid-on-merge/);
  }
});

test('runbook: environment, secret and variables named, actions kept on a tag listed', () => {
  const section = runbookSection(RUNBOOK);
  assert.ok(section.length > 0);
  for (const name of ['paid-on-merge', 'PROOF_SIGNER_PRIVATE_KEY', 'RPC_URL', 'PROOF_VERIFIER_ADDRESS', 'ESCROW_ID', 'PAID_ON_MERGE_ENABLED']) {
    assert.ok(section.includes(name), name);
  }
  assert.match(section, /[Rr]equired reviewers/);
  const used = [...WORKFLOW.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]).filter((r) => !SHA40.test(r.split('@')[1]));
  // Every action kept on a tag (none at the moment: all pinned by SHA) must be listed in the runbook.
  for (const ref of used) assert.ok(OPTS.runbookRefs.has(ref), `${ref} listed in the runbook`);
});

test('M14: checkout is the base commit of the PR, the default branch is no longer used', () => {
  assert.ok(WORKFLOW.includes(`ref: ${TRUSTED_REF}`));
  assert.ok(has(WORKFLOW.replace(`ref: ${TRUSTED_REF}`, 'ref: ${{ github.event.repository.default_branch }}'), 'checkout-not-base-sha'));
  assert.ok(has(WORKFLOW.replace(`ref: ${TRUSTED_REF}`, 'ref: ${{ github.event.repository.default_branch }}'), 'default-branch-reference'));
});

test('M14: the guard refuses a PR touching scripts/paid-on-merge/ (lockfile included) or .github/, before the checkout', () => {
  assert.match(WORKFLOW, /\^\(scripts\/paid-on-merge\/\|\\\.github\/\)/);
  assert.ok(WORKFLOW.indexOf('Refuse a PR that touches') < WORKFLOW.indexOf('actions/checkout@'));
  const noGuard = WORKFLOW.replace('scripts/paid-on-merge/|', 'scripts/other/|');
  assert.ok(has(noGuard, 'missing-protected-paths-guard'));
  const noExit = WORKFLOW.replace('exit 1', 'exit 0');
  assert.ok(has(noExit, 'missing-protected-paths-guard'));
  // Renamed files are listed through previous_filename too.
  assert.match(WORKFLOW, /previous_filename/);
  // The PR number goes through env, never interpolated into run:.
  assert.match(WORKFLOW, /PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}/);
});

test('M14: guard moved after the checkout is caught', () => {
  const i = WORKFLOW.indexOf('      - name: Refuse a PR');
  const j = WORKFLOW.indexOf('      - name: Check out');
  const k = WORKFLOW.indexOf('      - name: Set up Node');
  const swapped = WORKFLOW.slice(0, i) + WORKFLOW.slice(j, k) + WORKFLOW.slice(i, j) + WORKFLOW.slice(k);
  assert.notEqual(swapped, WORKFLOW);
  assert.ok(has(swapped, 'guard-after-checkout'));
});

test('M14: the header tells the truth (base commit, guard, forks) and the runbook documents the fork point', () => {
  const header = WORKFLOW.split('\nname:')[0];
  assert.match(header, /base commit/);
  assert.match(header, /base\.sha/);
  assert.match(header, /refuses the run/);
  assert.match(header, /[Ff]orks?/);
  assert.doesNotMatch(header, /checkout is the default branch/);
  assert.match(runbookSection(RUNBOOK), /fork/i);
  assert.match(runbookSection(RUNBOOK), /base commit/);
});

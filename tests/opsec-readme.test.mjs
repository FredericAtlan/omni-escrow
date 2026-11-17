// Publication airlock, final pass — jury README, licenses and untouched frozen paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { PROOF_SLOTS, REQUIRED_LINKS, readAbiNames, readmeReport, relativeLinks } from '../scripts/opsec/readme-check.mjs';
import { scanText } from '../scripts/public-export/export.mjs';
import { put, rm, runNode, tmp } from './opsec-helpers.mjs';

const CLI = join(ROOT, 'scripts', 'opsec', 'readme-check.mjs');
const README = readFileSync(join(ROOT, 'README.md'), 'utf8');

test('jury README — readme-check on README.md: 0 missing section, 0 broken link, 0 unknown ABI name, every proof slot named', () => {
  const cli = runNode(CLI, [join(ROOT, 'README.md')]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const r = JSON.parse(cli.stdout);
  assert.deepEqual(r.missingSections, []);
  assert.deepEqual(r.brokenLinks, []);
  assert.deepEqual(r.unknownAbiNames, []);
  assert.deepEqual(r.proofSlots.map((s) => s.name), PROOF_SLOTS);
  assert.ok(r.proofSlots.every((s) => s.present));
});

test('jury README — README content: problem, solution, loop, v1 and roadmap, one command, doc links, Pool project, 3D page', () => {
  for (const re of [/^## The problem/m, /^## The solution/m, /^## How it works: the reactive loop/m, /^## Roadmap/m, /\bv1\b/, /\bv2\b/, /\bv3\b/]) assert.match(README, re);
  assert.match(README, /lock → proof → MilestoneVerified → Lasna → releaseFunds/);
  assert.match(README, /deadline → CRON → refundExpired/);
  assert.match(README, /```bash\nforge test -vv && node --test\n```/);
  const links = relativeLinks(README);
  for (const l of ['docs/DEMO.md', 'docs/RUNBOOK.md', 'docs/ESCROW-SPEC.md']) assert.ok(links.includes(l) && REQUIRED_LINKS.includes(l), l);
  assert.match(README, /Pool project/);
  for (const label of ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover', 'Excavation crew', 'Pool builder', 'Heating installer']) assert.ok(README.includes(label), label);
  assert.match(README, /apps\/web\/pool-3d\.html/);
  assert.ok(existsSync(join(ROOT, 'apps', 'web', 'pool-3d.html')));
  // Proofs table: named slots for Sepolia and Lasna addresses, the three loop hashes, the CRON refund, the video.
  for (const s of ['SEPOLIA_DAO_ESCROW_ADDRESS', 'SEPOLIA_PROOF_VERIFIER_ADDRESS', 'LASNA_REACTIVE_CONTRACT_ADDRESS', 'TX_SOURCE_MILESTONE_VERIFIED', 'TX_REACTIVE_LASNA', 'TX_CALLBACK_RELEASE_FUNDS', 'TX_CRON_REFUND_EXPIRED', 'DEMO_VIDEO_URL']) {
    assert.match(README, new RegExp(`^\\| \`${s}\` \\|`, 'm'), s);
  }
  // Names checked against the frozen ABI files, never against a copied list.
  const { events, functions } = readAbiNames(ROOT);
  assert.ok(events.has('MilestoneVerified') && functions.has('releaseFunds') && functions.has('refundExpired'));
  // The README is published: no trace refused by the export deny-list.
  assert.deepEqual(scanText('README.md', README).map((f) => `${f.id}:${f.line} ${f.match}`), []);
});

test('jury README — readme-check CLI rejects a README with a missing section, a broken link or an unknown ABI name', () => {
  const dir = tmp('opsec-readme-');
  try {
    for (const f of readdirSync(join(ROOT, 'packages', 'contracts', 'abi'))) put(dir, `packages/contracts/abi/${f}`, readFileSync(join(ROOT, 'packages', 'contracts', 'abi', f), 'utf8'));
    for (const l of relativeLinks(README)) put(dir, l, '# stub\n');
    put(dir, 'README.md', README.replace(/^## Roadmap/m, '## Next').replace('(docs/DEMO.md)', '(docs/MISSING.md)').replace('`MilestoneVerified` is emitted', '`MilestoneVanished` is emitted'));
    const cli = runNode(CLI, [join(dir, 'README.md')]);
    assert.equal(cli.status, 1);
    const r = JSON.parse(cli.stdout);
    assert.ok(r.missingSections.some((p) => p.includes('roadmap')), JSON.stringify(r.missingSections));
    assert.ok(r.brokenLinks.includes('docs/MISSING.md'));
    assert.ok(r.unknownAbiNames.some((p) => p.includes('MilestoneVanished')));
    const noSlot = readmeReport({ rootDir: dir });
    assert.equal(noSlot.ok, false);
  } finally {
    rm(dir);
  }
});

const sha = (buf) => createHash('sha256').update(buf).digest('base64url');
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'] });

test('licenses and frozen paths — LICENSE (MIT), three.js and font licenses present; frozen ABI files identical to HEAD; contracts and submission untouched', () => {
  assert.match(readFileSync(join(ROOT, 'LICENSE'), 'utf8'), /^MIT License/);
  for (const p of ['apps/web/licenses/three.LICENSE', 'apps/web/licenses/fonts/OFL-Inter.txt', 'apps/web/licenses/fonts/OFL-JetBrainsMono.txt']) assert.ok(existsSync(join(ROOT, p)), p);
  for (const f of readdirSync(join(ROOT, 'packages', 'contracts', 'abi')).filter((n) => n.endsWith('.json'))) {
    const rel = `packages/contracts/abi/${f}`;
    assert.equal(sha(readFileSync(join(ROOT, rel))), sha(git(['show', `HEAD:${rel}`])), `${rel} differs from HEAD`);
  }
  // Frozen: every file of packages/contracts and docs/submission (added, modified, deleted, renamed or staged), EXCEPT
  // the files of the separate continuous-payment module, named one by one below (added or edited, never deleted or
  // renamed). This exception is pending the maintainer's decision; DAOEscrow.sol, EscrowTypes.sol, abi/ and every other
  // contract, script or test file stay covered.
  const STREAM_MODULE = /^packages\/contracts\/(src\/(StreamEscrow|StreamTypes|interfaces\/IStreamEscrow|reactive\/StreamReactiveRelay)\.sol|script\/DeployStream\.s\.sol|test\/(StreamTypes\.t|StreamEscrow\.t|StreamEscrowAuth\.t|StreamEscrowFuzz\.t|StreamSecurityFixes\.t|StreamReactiveRelay\.t|DeployStream\.t|StreamP4Sim\.t|StreamWeakFixes\.t|utils\/StreamTestBase|mocks\/ReentrantStreamToken|mocks\/BlacklistToken|security\/StreamHandler|security\/StreamInvariants\.t)\.sol)$/;
  const lines = git(['status', '--porcelain', '--untracked-files=all', '--', 'packages/contracts', 'docs/submission'])
    .toString('utf8').split('\n').filter(Boolean);
  const streamModule = (l) => /^(\?\?|[ MA][ M]) /.test(l) && STREAM_MODULE.test(l.slice(3));
  const dirty = lines.filter((l) => !streamModule(l)).join('\n');
  assert.equal(dirty, '', `frozen paths modified:\n${dirty}`);
  // The exception cannot cover a frozen file.
  for (const p of ['packages/contracts/src/DAOEscrow.sol', 'packages/contracts/src/EscrowTypes.sol', 'packages/contracts/abi/DAOEscrow.json', 'packages/contracts/test/DAOEscrow.t.sol']) {
    assert.equal(STREAM_MODULE.test(p), false, p);
  }
});

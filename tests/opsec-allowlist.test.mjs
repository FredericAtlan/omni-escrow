// Publication airlock, final pass — commented allowlist and the three.js third-party exception.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { AllowlistError, parseAllowlist, scanRepository } from '../scripts/opsec/secret-scan.mjs';
import { commitAll, initRepo, put, rm } from './opsec-helpers.mjs';

const ALLOWLIST = JSON.parse(readFileSync(join(ROOT, 'config', 'opsec-allowlist.json'), 'utf8'));
const RULES = JSON.parse(readFileSync(join(ROOT, 'scripts', 'public-export', 'rules.json'), 'utf8'));

const pick = (kind, len) => ALLOWLIST.entries.find((e) => e.kind === kind && (!len || e.value.replace(/^0x/, '').length === len));

test('allowlist — CRON topic, selector and official address of the allowlist are reported ALLOWLISTED with their reason', async () => {
  const cron = pick('cron-topic', 64);
  const selector = pick('selector');
  const address = pick('official-address', 40);
  for (const e of [cron, selector, address]) assert.ok(e && e.reason && e.source, JSON.stringify(e));
  // Same shapes, absent from the allowlist (generated at run time).
  const otherTopic = '0x' + randomBytes(32).toString('hex');
  const repo = initRepo();
  try {
    put(repo, 'cfg.js', [
      `export const CRON = '${cron.value}';`,
      `export const SEL = '${selector.value}';`,
      `export const PROXY = '${address.value}';`,
      `export const OTHER = '${otherTopic}';`,
    ].join('\n') + '\n');
    commitAll(repo, 'constants');
    const r = await scanRepository({ repoDir: repo, allowlist: ALLOWLIST });
    const at = (line) => r.findings.filter((f) => f.file === 'cfg.js' && f.line === line && f.location === 'content');
    // The CRON topic is detected (64 hex) and kept in the report, never ignored.
    const topic = at(1);
    assert.equal(topic.length, 1);
    assert.deepEqual([topic[0].rule, topic[0].decision, topic[0].reason], ['PRIVATE_KEY_HEX64', 'ALLOWLISTED', cron.reason]);
    // Selector and address are not secret shapes: no finding at all, hence never blocking.
    for (const line of [2, 3]) assert.ok(at(line).every((f) => f.decision === 'ALLOWLISTED'), `line ${line}`);
    const other = at(4);
    assert.deepEqual(other.map((f) => f.decision), ['BLOCKING']);
    assert.equal(r.verdict, 'BLOCKED');
  } finally {
    rm(repo);
  }
  // Exact allowlisted values are recognised, whatever their kind.
  const map = parseAllowlist(ALLOWLIST);
  for (const e of [cron, selector, address]) assert.equal(map.get(e.value.toLowerCase().replace(/^0x/, '')).reason, e.reason);
});

test('allowlist — an entry without comment (reason) or source makes loading fail', () => {
  const base = { ...pick('selector') };
  assert.equal(parseAllowlist({ entries: [base] }).size, 1);
  assert.throws(() => parseAllowlist({ entries: [{ ...base, reason: '' }] }), AllowlistError);
  assert.throws(() => parseAllowlist({ entries: [{ kind: base.kind, value: base.value, source: base.source }] }), /reason required/);
  assert.throws(() => parseAllowlist({ entries: [{ kind: base.kind, value: base.value, reason: base.reason }] }), /source required/);
  // The real allowlist: every entry carries an exact value, a reason and a source.
  for (const e of ALLOWLIST.entries) assert.ok(e.value && e.reason?.trim() && e.source?.trim(), e.value);
  assert.ok(ALLOWLIST._comment);
});

test('third-party exception — the third-party exception covers exactly the vendored three.js, and nothing else', () => {
  const thirdParty = Object.keys(RULES.allow).filter((p) => p.startsWith('apps/web/vendor/') || p.startsWith('apps/web/licenses/'));
  assert.deepEqual(thirdParty, ['apps/web/vendor/three/build/three.module.js']);
  for (const p of thirdParty) assert.ok(p.startsWith('apps/web/vendor/three/'), p);
  // Same rule ids as documented: never extended.
  assert.deepEqual(RULES.allow['apps/web/vendor/three/build/three.module.js'], ['roles', 'gate-codes', 'criteria']);
  // Our own 3D code and the prototype get no exception.
  for (const p of Object.keys(RULES.allow)) {
    assert.ok(!p.startsWith('apps/web/src/pool3d/') && p !== 'apps/web/pool-3d.html' && p !== 'docs/design/pool-3d-prototype.html', p);
  }
  // The vendored code is published (not excluded), with its license.
  for (const p of ['apps/web/vendor/', 'apps/web/licenses/', 'apps/web/src/pool3d/', 'apps/web/pool-3d.html']) {
    assert.ok(!RULES.exclude.some((e) => p.startsWith(e) || e.startsWith(p)), `${p} excluded from the export`);
  }
});

// Root README and MIT license.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { readFrozenAbi } from './abi-utils.mjs';
import { parseAllowlist } from '../scripts/opsec/secret-scan.mjs';
import { normalizeValue } from '../scripts/opsec/patterns.mjs';
import {
  EMPTY_SLOT, LICENSE_HOLDER_PLACEHOLDER, LOOP_REFUND, LOOP_SUCCESS, MIT_MARKERS, PROOF_SLOTS, REQUIRED_LINKS, SECTIONS,
  checkLicense, checkReadme, citedIdentifiers, parseProofTable, relativeLinks, sectionText,
} from '../scripts/opsec/readme-check.mjs';

const README = readFileSync(join(ROOT, 'README.md'), 'utf8');
const ALLOWLIST = parseAllowlist(JSON.parse(readFileSync(join(ROOT, 'config', 'opsec-allowlist.json'), 'utf8')));
const ABI = ['DAOEscrow', 'ProofVerifier'].flatMap(readFrozenAbi);
const EVENTS = new Set(ABI.filter((e) => e.type === 'event').map((e) => e.name));
const FUNCTIONS = new Set(ABI.filter((e) => e.type === 'function').map((e) => e.name));

test('README sections: problem, solution, reactive loop, what ships, roadmap, one-command local simulation', () => {
  for (const [name, re] of Object.entries(SECTIONS)) assert.match(README, re, name);
  const loop = sectionText(README, SECTIONS.loop);
  assert.match(loop, LOOP_SUCCESS);
  assert.match(loop, LOOP_REFUND);
  const repro = sectionText(README, SECTIONS.reproduce);
  const block = /```bash\n([^`]*)```/.exec(repro);
  assert.ok(block, 'command block');
  assert.deepEqual(block[1].trim().split('\n'), ['forge test -vv && node --test']);
});

test('required relative links (demo, runbook, specification, license) point to existing files', () => {
  const links = relativeLinks(README);
  for (const l of REQUIRED_LINKS) assert.ok(links.includes(l), `link ${l} missing`);
  for (const l of links) assert.ok(existsSync(join(ROOT, l)), `broken link: ${l}`);
});

test('"Proofs" table: the 8 named slots, empty or filled with a well-formed value', () => {
  const slots = parseProofTable(README);
  assert.deepEqual([...slots.keys()], PROOF_SLOTS);
  assert.ok(EMPTY_SLOT.length > 0);
  // A filled slot must pass the publication check; an empty one is reported there, once.
  const strict = checkReadme({ rootDir: ROOT, allowlist: ALLOWLIST, requireFilled: true });
  for (const s of PROOF_SLOTS) {
    const own = strict.problems.filter((p) => p.includes(s));
    if (slots.get(s) === EMPTY_SLOT) assert.equal(own.length, 1, `${s}: ${own.join('; ')}`);
    else assert.deepEqual(own, [], `${s}: ${own.join('; ')}`);
  }
});

test('no 40-hex address or 64-hex hash outside the allowlist in the README', () => {
  const values = [...README.matchAll(/0x[0-9a-fA-F]{40,}/g)].map((m) => m[0]);
  for (const v of values) {
    assert.ok([40, 64].includes(v.length - 2) ? ALLOWLIST.has(normalizeValue(v)) : true, `value outside the allowlist: ${v.slice(0, 6)}…`);
  }
  const r = checkReadme({ rootDir: ROOT, allowlist: ALLOWLIST, requireFilled: false });
  assert.deepEqual(r.problems, []);
  // Publication check: the slots that are still empty are reported, one by one.
  const strict = checkReadme({ rootDir: ROOT, allowlist: ALLOWLIST, requireFilled: true });
  const empty = [...parseProofTable(README).values()].filter((v) => v === EMPTY_SLOT).length;
  assert.equal(strict.problems.length, empty, strict.problems.join('; '));
});

test('event and function names cited in the README exist in packages/contracts/abi/*.json', () => {
  for (const n of ['MilestoneVerified', 'FundsReleased', 'FundsRefunded']) assert.ok(EVENTS.has(n), n);
  for (const n of ['releaseFunds', 'refundExpired']) assert.ok(FUNCTIONS.has(n), n);
  for (const n of ['MilestoneVerified', 'releaseFunds', 'refundExpired', 'FundsReleased', 'FundsRefunded']) assert.ok(README.includes(n), n);
  const { calls, camel } = citedIdentifiers(README);
  assert.ok(calls.size > 0);
  for (const c of calls) assert.ok(FUNCTIONS.has(c), `${c}() missing from the frozen ABI`);
  for (const c of camel) assert.ok(EVENTS.has(c) || ['ProofVerifier', 'EscrowReactiveRelay', 'OmniEscrowReactive'].includes(c), `${c} missing from the frozen ABI`);
});

test('LICENSE: standard MIT text, named holder; license MIT in every package.json', () => {
  const text = readFileSync(join(ROOT, 'LICENSE'), 'utf8');
  for (const m of MIT_MARKERS) assert.ok(text.includes(m), m);
  const holder = /^Copyright \(c\) 2026 (.+)$/m.exec(text)?.[1];
  assert.ok(holder, 'Copyright 2026 line missing');
  assert.notEqual(holder, LICENSE_HOLDER_PLACEHOLDER, 'license holder still a placeholder');
  assert.match(text, /IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY/);
  const pkgs = ['package.json', 'apps/web/package.json', ...readdirSync(join(ROOT, 'packages')).map((d) => `packages/${d}/package.json`).filter((p) => existsSync(join(ROOT, p)))];
  assert.ok(pkgs.length >= 6);
  for (const p of pkgs) assert.equal(JSON.parse(readFileSync(join(ROOT, p), 'utf8')).license, 'MIT', p);
  assert.deepEqual(checkLicense({ rootDir: ROOT, requireHolder: true }).problems, []);
});


// OpSec airlock — README and license checks, shared by airlock.mjs and the tests.
// Cited event and function names are checked against the frozen ABI (packages/contracts/abi/*.json), read from its
// files: no copied list.
//
// CLI: node scripts/opsec/readme-check.mjs [README.md]
// Output: JSON { missingSections, brokenLinks, unknownAbiNames, proofSlots, ... }; exit code 1 if one of the first three
// lists is not empty or a proof slot is missing, 2 on error.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { normalizeValue } from './patterns.mjs';
import { ALLOWLIST_PATH, defaultAllowlist, isMainModule, parseAllowlist } from './secret-scan.mjs';

/** Slots of the "Proofs" table, in table order. */
export const PROOF_SLOTS = [
  'SEPOLIA_DAO_ESCROW_ADDRESS',
  'SEPOLIA_PROOF_VERIFIER_ADDRESS',
  'LASNA_REACTIVE_CONTRACT_ADDRESS',
  'TX_SOURCE_MILESTONE_VERIFIED',
  'TX_REACTIVE_LASNA',
  'TX_CALLBACK_RELEASE_FUNDS',
  'TX_CRON_REFUND_EXPIRED',
  'DEMO_VIDEO_URL',
];

export const EMPTY_SLOT = '_to fill_';

export const REQUIRED_LINKS = ['docs/DEMO.md', 'docs/RUNBOOK.md', 'docs/ESCROW-SPEC.md', 'LICENSE'];

/** Cited names that must exist in the frozen ABI. */
export const REQUIRED_ABI_NAMES = ['MilestoneVerified', 'releaseFunds', 'refundExpired', 'FundsReleased', 'FundsRefunded'];

/** Contract names (not ABI members) allowed in backtick-quoted text. */
export const CONTRACT_NAMES = ['DAOEscrow', 'ProofVerifier', 'EscrowReactiveRelay', 'OmniEscrowReactive'];

export const SECTIONS = {
  problem: /^##\s+.*problem/im,
  solution: /^##\s+.*solution/im,
  loop: /^##\s+.*reactive loop/im,
  v1: /^##\s+.*\bv1\b/im,
  roadmap: /^##\s+.*roadmap/im,
  reproduce: /^##\s+.*(?:reproduc|local simulation)/im,
  proofs: /^##\s+Proofs/m,
};

/** Content the jury README must mention: the main scenario and the separate 3D page (both shipped in the build). */
export const REQUIRED_MENTIONS = {
  poolProject: /\bPool project\b/,
  page3d: /apps\/web\/pool-3d\.html/,
};

export const LOOP_SUCCESS = /lock\s*→\s*proof\s*→\s*MilestoneVerified\s*→\s*Lasna\s*→\s*releaseFunds/;
export const LOOP_REFUND = /deadline\s*→\s*CRON\s*→\s*refundExpired/i;

export const MIT_MARKERS = [
  'MIT License',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'The above copyright notice and this permission notice shall be included in all',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND',
];
export const LICENSE_HOLDER_PLACEHOLDER = '<LICENSE_HOLDER>';

/** Event and function names of a folder's frozen ABI (packages/contracts/abi/*.json). */
export function readAbiNames(rootDir) {
  const dir = join(rootDir, 'packages', 'contracts', 'abi');
  const events = new Set();
  const functions = new Set();
  if (!existsSync(dir)) return { events, functions };
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const abi = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const e of Array.isArray(abi) ? abi : []) {
      if (e.type === 'event') events.add(e.name);
      if (e.type === 'function') functions.add(e.name);
    }
  }
  return { events, functions };
}

/** Section from a level-2 heading up to the next one. */
export function sectionText(text, re) {
  const m = re.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^##\s/m);
  return next < 0 ? rest : rest.slice(0, next);
}

/** Rows of the "Proofs" table: Map<slot, raw value of the last cell>. */
export function parseProofTable(text) {
  const section = sectionText(text, SECTIONS.proofs) ?? '';
  const slots = new Map();
  for (const line of section.split('\n')) {
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.length < 2) continue;
    const m = /^`([A-Z0-9_]+)`$/.exec(cells[0]);
    if (m) slots.set(m[1], cells[cells.length - 1]);
  }
  return slots;
}

/** Relative links of a markdown text (neither URL nor anchor). */
export function relativeLinks(text) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1])
    .filter((l) => !/^(?:[a-z]+:|#)/i.test(l))
    .map((l) => l.split('#')[0]);
}

/** Backtick-quoted identifiers: `name()` calls and CamelCase names. */
export function citedIdentifiers(text) {
  const calls = new Set();
  const camel = new Set();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const t = m[1];
    const call = /^([a-z][A-Za-z0-9]*)\(\)$/.exec(t);
    if (call) calls.add(call[1]);
    if (/^[A-Z][a-z]+(?:[A-Z][a-z]+)+$/.test(t)) camel.add(t);
  }
  return { calls, camel };
}

function slotValueProblem(slot, value) {
  if (slot === 'DEMO_VIDEO_URL') return /https:\/\/\S+/.test(value) ? null : 'https URL expected';
  if (slot.endsWith('_ADDRESS')) return /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/.test(value) ? null : '0x address of 40 hex expected';
  return /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(value) ? null : '0x hash of 64 hex expected';
}

/**
 * README check. requireFilled=false: structure (slots empty or well-formed, no 0x value outside the allowlist);
 * requireFilled=true (before publishing): every slot is filled with a well-formed value.
 * Returns { ok, problems: string[], slots: Map }.
 */
export function checkReadme({ rootDir, allowlist = new Map(), requireFilled = false }) {
  const problems = [];
  const path = join(rootDir, 'README.md');
  if (!existsSync(path)) return { ok: false, problems: ['README.md missing'], slots: new Map() };
  const text = readFileSync(path, 'utf8');
  for (const [name, re] of Object.entries(SECTIONS)) if (!re.test(text)) problems.push(`missing section: ${name}`);
  for (const [name, re] of Object.entries(REQUIRED_MENTIONS)) if (!re.test(text)) problems.push(`missing section: ${name} (mention)`);
  const loop = sectionText(text, SECTIONS.loop) ?? '';
  if (!LOOP_SUCCESS.test(loop)) problems.push('diagram: lock → proof → MilestoneVerified → Lasna → releaseFunds missing');
  if (!LOOP_REFUND.test(loop)) problems.push('diagram: deadline → CRON → refundExpired missing');
  const roadmap = sectionText(text, SECTIONS.roadmap) ?? '';
  if (!/\bv2\b/i.test(roadmap) || !/\bv3\b/i.test(roadmap)) problems.push('roadmap: v2 and v3 expected');
  const repro = sectionText(text, SECTIONS.reproduce) ?? '';
  const block = /```(?:bash|sh)?\n([^`]*?)```/.exec(repro);
  const cmdLines = block ? block[1].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
  if (cmdLines.length !== 1) problems.push('reproduction: one code block with a single command expected');

  const links = relativeLinks(text);
  for (const l of REQUIRED_LINKS) if (!links.includes(l)) problems.push(`missing link: ${l}`);
  for (const l of links) if (!existsSync(join(rootDir, l))) problems.push(`broken link: ${l}`);

  const { events, functions } = readAbiNames(rootDir);
  for (const n of REQUIRED_ABI_NAMES) {
    if (!text.includes(n)) problems.push(`name not cited: ${n}`);
    if (!events.has(n) && !functions.has(n)) problems.push(`${n} missing from the frozen ABI`);
  }
  const cited = citedIdentifiers(text);
  for (const c of cited.calls) if (!functions.has(c)) problems.push(`cited function missing from the frozen ABI: ${c}()`);
  for (const c of cited.camel) if (!events.has(c) && !CONTRACT_NAMES.includes(c)) problems.push(`cited event missing from the frozen ABI: ${c}`);

  const slots = parseProofTable(text);
  for (const s of PROOF_SLOTS) {
    if (!slots.has(s)) {
      problems.push(`missing proof slot: ${s}`);
      continue;
    }
    const v = slots.get(s);
    if (requireFilled) {
      if (v === EMPTY_SLOT || v === '') problems.push(`slot not filled: ${s}`);
      else {
        const p = slotValueProblem(s, v);
        if (p) problems.push(`${s}: ${p}`);
      }
    } else if (v !== EMPTY_SLOT) {
      // Before publishing: empty, or already filled with a well-formed value.
      const p = slotValueProblem(s, v);
      if (p) problems.push(`${s}: ${p} (or "${EMPTY_SLOT}")`);
    }
  }
  // Outside the "Proofs" table: no 0x address or hash, except exact allowlist values.
  const proofs = sectionText(text, SECTIONS.proofs) ?? '';
  const outside = text.replace(proofs, '');
  for (const m of outside.matchAll(/0x[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?(?![0-9a-fA-F])/g)) {
    if (!allowlist.has(normalizeValue(m[0]))) problems.push(`0x value outside the allowlist: ${m[0].slice(0, 6)}…`);
  }
  return { ok: problems.length === 0, problems, slots };
}

/** License check: MIT text, holder filled in (if requireHolder), MIT license field in the package.json files. */
export function checkLicense({ rootDir, requireHolder = true, packageJsons }) {
  const problems = [];
  const path = join(rootDir, 'LICENSE');
  if (!existsSync(path)) problems.push('LICENSE missing');
  else {
    const text = readFileSync(path, 'utf8');
    for (const m of MIT_MARKERS) if (!text.includes(m)) problems.push(`LICENSE: incomplete MIT text (${m.slice(0, 30)}…)`);
    if (!/^Copyright \(c\) \d{4} \S/m.test(text)) problems.push('LICENSE: Copyright line missing');
    if (requireHolder && text.includes(LICENSE_HOLDER_PLACEHOLDER)) problems.push(`LICENSE: holder ${LICENSE_HOLDER_PLACEHOLDER} to be filled in by the maintainer`);
  }
  const pkgs = packageJsons ?? listPackageJsons(rootDir);
  for (const rel of pkgs) {
    try {
      const pkg = JSON.parse(readFileSync(join(rootDir, rel), 'utf8'));
      if (pkg.license !== 'MIT') problems.push(`${rel}: license "MIT" expected`);
    } catch {
      problems.push(`${rel}: unreadable`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Structured report of a README (CLI of readme-check): { missingSections, brokenLinks, unknownAbiNames, proofSlots,
 * otherProblems }. ok = the first three lists are empty and every proof slot is present.
 */
export function readmeReport({ rootDir, allowlist = new Map() }) {
  const r = checkReadme({ rootDir, allowlist, requireFilled: false });
  const missingSections = r.problems.filter((p) => p.startsWith('missing section') || p.startsWith('missing link') || p.startsWith('diagram') || p.startsWith('roadmap') || p.startsWith('reproduction') || p === 'README.md missing');
  const brokenLinks = r.problems.filter((p) => p.startsWith('broken link: ')).map((p) => p.slice('broken link: '.length));
  const unknownAbiNames = r.problems.filter((p) => /missing from the frozen ABI|^name not cited/.test(p));
  const proofSlots = PROOF_SLOTS.map((name) => ({ name, present: r.slots.has(name), value: r.slots.get(name) ?? null, empty: r.slots.get(name) === EMPTY_SLOT }));
  const missingSlots = r.problems.filter((p) => p.startsWith('missing proof slot'));
  const otherProblems = r.problems.filter((p) => ![...missingSections, ...unknownAbiNames, ...missingSlots].includes(p) && !p.startsWith('broken link: '));
  const ok = missingSections.length === 0 && brokenLinks.length === 0 && unknownAbiNames.length === 0 && missingSlots.length === 0 && otherProblems.length === 0;
  return { missingSections, brokenLinks, unknownAbiNames, proofSlots, missingSlots, otherProblems, ok };
}

export function main(argv) {
  try {
    if (argv.length > 1 || (argv[0] && argv[0].startsWith('--'))) throw new Error('usage: readme-check.mjs [README.md]');
    const readme = resolve(argv[0] ?? 'README.md');
    if (!existsSync(readme)) throw new Error(`${readme} not found`);
    const rootDir = dirname(readme);
    if (!readme.endsWith('/README.md')) throw new Error('the checked file must be named README.md (links are resolved from its folder)');
    const allowlist = parseAllowlist(existsSync(join(rootDir, ALLOWLIST_PATH)) ? JSON.parse(readFileSync(join(rootDir, ALLOWLIST_PATH), 'utf8')) : defaultAllowlist(rootDir));
    const r = readmeReport({ rootDir, allowlist });
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return r.ok ? 0 : 1;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

/** Root package.json, packages/* and apps/web ones (if they exist). */
export function listPackageJsons(rootDir) {
  const out = [];
  if (existsSync(join(rootDir, 'package.json'))) out.push('package.json');
  const pk = join(rootDir, 'packages');
  if (existsSync(pk)) {
    for (const d of readdirSync(pk).sort()) if (existsSync(join(pk, d, 'package.json'))) out.push(`packages/${d}/package.json`);
  }
  if (existsSync(join(rootDir, 'apps', 'web', 'package.json'))) out.push('apps/web/package.json');
  return out;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));

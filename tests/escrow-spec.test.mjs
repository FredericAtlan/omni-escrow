// Generic escrow design: specification <-> target ABI <-> frozen v1 ABI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = join(ROOT, 'docs', 'ESCROW-SPEC.md');
const OUT_DIR = join(ROOT, 'out');
const IFACE_DIR = join(ROOT, 'packages', 'contracts', 'src', 'interfaces');
const SRC_DIR = join(ROOT, 'packages', 'contracts', 'src');
const FROZEN_DIR = join(ROOT, 'packages', 'contracts', 'abi');
const TARGET_INTERFACES = ['IEscrowCore', 'IEscrowMilestones', 'IEscrowDisputes', 'IEscrowAdmin', 'IEscrowProofVerifier'];
const FROZEN_FILES = ['DAOEscrow.json', 'ProofVerifier.json'];
const CORE_FUNCTIONS = ['lock', 'refund', 'releaseFunds', 'pay', 'coverDebt'];
const CRON_SYSTEM = '0x0000000000000000000000000000000000fffFfF';
const CRON100 = '0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70';
const CRON1000 = '0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4';
const REQUIRED_SECTIONS = [
  'lifecycle',
  'escrow state machine',
  'milestone state machine',
  'functions',
  'invariants',
  'threat model',
  'reactive contract',
  'gas',
  'cross-chain',
  'notifications and history',
  'release scopes',
  'shipped cut',
  'abi compatibility exceptions',
];

const norm = (s) => s.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function canonicalType(p) {
  if (typeof p.type !== 'string') throw new Error(`missing type: ${JSON.stringify(p)}`);
  if (p.type.startsWith('tuple')) {
    return `(${(p.components || []).map(canonicalType).join(',')})${p.type.slice('tuple'.length)}`;
  }
  return p.type;
}
const signatureOf = (e) => `${e.name}(${(e.inputs || []).map(canonicalType).join(',')})`;
function entryKey(e) {
  const base = `${e.type} ${signatureOf(e)}`;
  return e.type === 'event' ? `${base} indexed=[${(e.inputs || []).map((i) => (i.indexed ? 1 : 0)).join(',')}]` : base;
}
function describe(e) {
  const params = (e.inputs || [])
    .map((i) => `${canonicalType(i)}${i.indexed ? ' indexed' : ''}${i.name ? ` ${i.name}` : ''}`)
    .join(', ');
  return `${e.type} ${e.name}(${params})`;
}
const fnAndEvents = (abi) => abi.filter((e) => e.type === 'function' || e.type === 'event');

function interfaceSources() {
  return readdirSync(IFACE_DIR).filter((f) => /^IEscrow.*\.sol$/.test(f)).sort();
}

function loadArtifact(file) {
  const name = file.replace(/\.sol$/, '');
  const dir = join(OUT_DIR, file);
  if (!existsSync(dir)) {
    throw new Error(`Missing forge artifact: out/${file}/ (forge test -vv must run before node --test)`);
  }
  let path = join(dir, `${name}.json`);
  if (!existsSync(path)) {
    const alt = readdirSync(dir).filter((f) => f.startsWith(`${name}.`) && f.endsWith('.json')).sort();
    if (alt.length === 0) throw new Error(`Missing forge artifact: out/${file}/${name}.json`);
    path = join(dir, alt[0]);
  }
  const json = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(json.abi)) throw new Error(`ABI missing in ${path}`);
  return { name, abi: json.abi, methodIdentifiers: json.methodIdentifiers || null };
}

function loadTargets() {
  return interfaceSources().map(loadArtifact);
}

function readFrozen(file) {
  const path = join(FROZEN_DIR, file);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  if (Array.isArray(json)) return json;
  if (Array.isArray(json.abi)) return json.abi;
  throw new Error(`Unexpected frozen ABI format: ${path}`);
}

function sectionBody(spec, title) {
  const lines = spec.split(/\r?\n/);
  let inFence = false;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('```')) inFence = !inFence;
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (m && norm(m[2]).includes(title)) {
      start = i;
      level = m[1].length;
      break;
    }
  }
  if (start < 0) return null;
  const body = [];
  inFence = false;
  for (let j = start + 1; j < lines.length; j++) {
    if (lines[j].startsWith('```')) inFence = !inFence;
    const m = !inFence && /^(#{1,6})\s/.exec(lines[j]);
    if (m && m[1].length <= level) break;
    body.push(lines[j]);
  }
  return body.join('\n');
}

function headings(spec) {
  const out = [];
  let inFence = false;
  for (const line of spec.split(/\r?\n/)) {
    if (line.startsWith('```')) inFence = !inFence;
    if (inFence) continue;
    const m = /^#{1,6}\s+(.*)$/.exec(line);
    if (m) out.push(norm(m[1]));
  }
  return out;
}

function parseExceptions(spec) {
  const body = sectionBody(spec, 'abi compatibility exceptions');
  if (body === null) throw new Error('"ABI compatibility exceptions" section missing from the specification');
  const exceptions = [];
  for (const line of body.split(/\r?\n/)) {
    const ticks = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    for (const t of ticks) {
      if (!t.includes('(')) continue;
      const sig = t.replace(/^(function|event)\s+/, '');
      const justification = line.replace(/`[^`]*`/g, '').replace(/[-*:—–\s]/g, '');
      exceptions.push({ sig, justified: justification.length >= 15 });
    }
  }
  return exceptions;
}

const spec = () => readFileSync(SPEC_PATH, 'utf8');
const specHas = (text, sig) => new RegExp(`(?<![A-Za-z0-9_])${escapeRe(sig)}`).test(text);

test('every target interface IEscrow*.sol exists and has its forge artifact', () => {
  const sources = interfaceSources();
  for (const name of TARGET_INTERFACES) {
    assert.ok(sources.includes(`${name}.sol`), `packages/contracts/src/interfaces/${name}.sol missing`);
  }
  for (const art of loadTargets()) {
    assert.ok(fnAndEvents(art.abi).length > 0, `${art.name}: empty ABI`);
  }
});

test('frozen v1 functions of DAOEscrow.json present with an identical signature in IEscrowCore', () => {
  const core = loadArtifact('IEscrowCore.sol');
  const coreSigs = new Set(core.abi.filter((e) => e.type === 'function').map(signatureOf));
  const frozen = readFrozen('DAOEscrow.json').filter((e) => e.type === 'function');
  for (const name of CORE_FUNCTIONS) {
    const entries = frozen.filter((e) => e.name === name);
    assert.ok(entries.length > 0, `${name} missing from the frozen ABI DAOEscrow.json`);
    for (const e of entries) {
      const sig = signatureOf(e);
      assert.ok(coreSigs.has(sig), `IEscrowCore does not declare ${describe(e)}`);
      if (core.methodIdentifiers) assert.ok(core.methodIdentifiers[sig], `selector missing for ${sig}`);
    }
  }
  assert.ok(coreSigs.has('releaseFunds(address,uint256,bytes32)'));
});

test('every function and event of the target ABIs appears under its canonical signature in the specification', () => {
  const text = spec();
  const missing = [];
  for (const art of loadTargets()) {
    for (const e of fnAndEvents(art.abi)) {
      const sig = signatureOf(e);
      if (!specHas(text, sig)) missing.push(`${art.name}: ${e.type} ${sig}`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], `Signatures missing from docs/ESCROW-SPEC.md:\n${missing.join('\n')}`);
});

test('frozen ABIs included identically (name, types, indexed) in the union of the target ABIs', () => {
  const union = new Set();
  for (const art of loadTargets()) for (const e of fnAndEvents(art.abi)) union.add(entryKey(e));
  const exceptions = parseExceptions(spec());
  const tolerated = new Set(exceptions.filter((x) => x.justified).map((x) => x.sig));
  const missing = [];
  for (const file of FROZEN_FILES) {
    for (const e of fnAndEvents(readFrozen(file))) {
      if (!union.has(entryKey(e)) && !tolerated.has(signatureOf(e))) missing.push(`${file}: ${describe(e)}`);
    }
  }
  assert.deepEqual(missing, [], `Frozen entries missing from the target ABI:\n${missing.join('\n')}`);
});

test('every listed exception is justified and points to a real frozen entry', () => {
  const frozenSigs = new Set(FROZEN_FILES.flatMap((f) => fnAndEvents(readFrozen(f)).map(signatureOf)));
  for (const x of parseExceptions(spec())) {
    assert.ok(x.justified, `Exception without justification: ${x.sig}`);
    assert.ok(frozenSigs.has(x.sig), `Exception matching no frozen entry: ${x.sig}`);
  }
});

test('the specification contains every required section', () => {
  const hs = headings(spec());
  for (const title of REQUIRED_SECTIONS) {
    assert.ok(hs.some((h) => h.includes(title)), `Missing section: ${title}`);
  }
});

test('exact CRON system address and Cron100/Cron1000 topics, no other topic', () => {
  const text = spec();
  assert.ok(text.includes(CRON_SYSTEM), 'CRON system address missing');
  assert.ok(text.includes(CRON100), 'Cron100 topic missing');
  assert.ok(text.includes(CRON1000), 'Cron1000 topic missing');
  assert.ok(
    text.includes(
      `SYSTEM.subscribe(block.chainid, ${CRON_SYSTEM}, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE)`,
    ),
    'CRON subscription call missing',
  );
  const hashes = [...text.matchAll(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/g)].map((m) => m[0].toLowerCase());
  const allowed = new Set([CRON100, CRON1000]);
  const extra = [...new Set(hashes.filter((h) => !allowed.has(h)))];
  assert.deepEqual(extra, [], `Unexpected 32-byte values: ${extra.join(', ')}`);
});

test('invariants: authority of the locking DAO and RELEASED/REFUNDED exclusivity', () => {
  const body = sectionBody(spec(), 'invariants');
  assert.ok(body, 'Invariants section missing');
  const n = norm(body);
  for (const k of ['only the locking dao', 'signer', 'extend', 'refund']) {
    assert.ok(n.includes(k), `Invariants: "${k}" missing`);
  }
  assert.ok(
    body.split(/\r?\n/).some((l) => l.includes('RELEASED') && l.includes('REFUNDED') && /never|cannot/.test(norm(l))),
    'RELEASED/REFUNDED exclusivity invariant missing',
  );
  // NatSpec of the interfaces.
  const LOCKING_DAO = /only the locking dao/;
  const core = norm(readFileSync(join(IFACE_DIR, 'IEscrowCore.sol'), 'utf8'));
  assert.match(core, LOCKING_DAO, 'IEscrowCore NatSpec: DAO authority missing');
  assert.match(core, /mutually exclusive/, 'IEscrowCore NatSpec: exclusivity missing');
  const ms = norm(readFileSync(join(IFACE_DIR, 'IEscrowMilestones.sol'), 'utf8'));
  assert.match(ms, LOCKING_DAO, 'IEscrowMilestones NatSpec: signer replacement');
});

test('no event or hackathon name in the interfaces of the module', () => {
  const forbidden = /omni|buildathon|hackathon/i;
  for (const f of interfaceSources()) {
    assert.ok(!forbidden.test(readFileSync(join(IFACE_DIR, f), 'utf8')), `${f} contains a forbidden name`);
  }
  for (const art of loadTargets()) {
    for (const e of fnAndEvents(art.abi)) assert.ok(!forbidden.test(e.name), `${art.name}.${e.name}`);
  }
});

test('core implemented, planned product scope not yet: the release scopes of the specification hold', () => {
  const escrow = readFileSync(join(SRC_DIR, 'DAOEscrow.sol'), 'utf8');
  for (const n of ['refundExpired', 'claimFallback', 'extendDeadline', 'recordVerification']) {
    assert.ok(escrow.includes(`function ${n}(`), `core: DAOEscrow must implement ${n}`);
  }
  assert.ok(existsSync(join(SRC_DIR, 'reactive', 'EscrowReactiveRelay.sol')), 'core: CRON relay missing');
  const files = ['DAOEscrow.sol', 'ProofVerifier.sol', 'EscrowTypes.sol', join('reactive', 'EscrowReactiveRelay.sol')];
  for (const f of files) {
    const src = readFileSync(join(SRC_DIR, f), 'utf8');
    for (const n of ['lockMilestones', 'openDispute', 'replaceSigner']) {
      assert.ok(!src.includes(n), `${f} already contains ${n} (planned scope)`);
    }
  }
});

test('no selector collision in the union of the target ABIs', () => {
  const seen = new Map();
  for (const art of loadTargets()) {
    if (!art.methodIdentifiers) continue;
    for (const [sig, sel] of Object.entries(art.methodIdentifiers)) {
      const prev = seen.get(sel);
      assert.ok(!prev || prev === sig, `Collision ${sel}: ${prev} / ${sig}`);
      seen.set(sel, sig);
    }
  }
});

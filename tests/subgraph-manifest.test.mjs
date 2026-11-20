// Subgraph manifest, network configuration, networks script, no drift between
// state.ts / transitions.mjs, schema and subgraph documentation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { ROOT, readFrozenAbi } from './abi-utils.mjs';
import { TRANSITIONS } from '../packages/subgraph/shared/transitions.mjs';
import { buildNetworks, buildStackSources, buildV3Sources, REQUIRED_VARS, STACKS, V3_SOURCES } from '../scripts/subgraph-networks.mjs';
import { ESCROW_ID_OFFSETS, V3_ESCROW_ID_OFFSET } from '../packages/subgraph/shared/stacks.mjs';

const SUBGRAPH = join(ROOT, 'packages', 'subgraph');
const read = (...p) => readFileSync(join(...p), 'utf8');
const MANIFEST = read(SUBGRAPH, 'subgraph.yaml');

const EXPECTED_HANDLERS = {
  DAOEscrow: ['FundsLocked', 'EscrowTermsSet', 'FundsReleased', 'FundsRefunded',
    'EscrowVerified', 'DeadlineExtended', 'FallbackClaimed', 'CallbackSkipped', 'EscrowResynced'],
  ProofVerifier: ['MilestoneRegistered', 'MilestoneVerified'],
};

/** The 11 required events: lifecycle, verification/fallback/extension/skipped callbacks, and EscrowResynced (v2 contracts, re-announcement to the reactive contract). */
const REQUIRED_EVENTS = ['FundsLocked', 'EscrowTermsSet', 'MilestoneRegistered', 'MilestoneVerified', 'FundsReleased',
  'FundsRefunded', 'EscrowVerified', 'DeadlineExtended', 'FallbackClaimed', 'CallbackSkipped', 'EscrowResynced'];

/** Targeted extraction of the subgraph.yaml dataSources (fixed manifest structure). */
function parseDataSources(yaml) {
  const chunks = yaml.split(/^ {2}- kind: /m).slice(1);
  return chunks.map((c) => ({
    kind: c.split('\n')[0].trim(),
    name: /^ {4}name: *(\S+)/m.exec(c)?.[1],
    network: /^ {4}network: *(\S+)/m.exec(c)?.[1],
    address: /^ {6}address: *["']?([^"'\s]+)["']?/m.exec(c)?.[1],
    startBlock: Number(/^ {6}startBlock: *(\d+)/m.exec(c)?.[1]),
    sourceAbi: /^ {6}abi: *(\S+)/m.exec(c)?.[1],
    abis: [...c.matchAll(/^ {8}- name: *(\S+)\n {10}file: *(\S+)/gm)].map((m) => ({ name: m[1], file: m[2] })),
    events: [...c.matchAll(/^ {8}- event: *(.+?)\s*\n {10}handler: *(\w+)/gm)].map((m) => ({ event: m[1], handler: m[2] })),
    file: /^ {6}file: *(\S+\.ts)/m.exec(c)?.[1],
    apiVersion: /^ {6}apiVersion: *(\S+)/m.exec(c)?.[1],
    entities: [...c.matchAll(/^ {8}- ([A-Z]\w*)$/gm)].map((m) => m[1]),
    context: Object.fromEntries([...c.matchAll(/^ {6}(\w+):\n {8}type: *(\w+)\n {8}data: *"?([^"\n]+)"?$/gm)].map((m) => [m[1], { type: m[2], data: m[3] }])),
    contextLines: [...c.matchAll(/^ {6}escrowIdOffset:\n {8}type: *BigInt\n {8}data: *"(\d+)"$/gm)].map((m) => m[1]),
  }));
}

/** Event signature in graph-cli format, recomputed from the frozen ABI. */
function graphEventSignature(entry) {
  return `${entry.name}(${entry.inputs.map((i) => `${i.indexed ? 'indexed ' : ''}${i.type}`).join(',')})`;
}

function walk(dir, skip = []) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (skip.includes(relative(SUBGRAPH, p))) continue;
    if (statSync(p).isDirectory()) out.push(...walk(p, skip));
    else out.push(p);
  }
  return out;
}

const ALL_DS = parseDataSources(MANIFEST);
/** v3 deployment: sources named <Contract>V3 (phase 2), checked by their own tests below. */
const V3_DS = ALL_DS.filter((d) => d.name.endsWith('V3'));
/** v2 deployment: every other source. */
const V2_DS = ALL_DS.filter((d) => !d.name.endsWith('V3'));
/** v2 main stack: the two sources without context (escrowIds unchanged). */
const DS = V2_DS.filter((d) => !d.context.stack);
/** v2 dedicated stacks (E1, E4): copies of the two sources, with a context (stack name, escrowId offset). */
const STACK_DS = V2_DS.filter((d) => d.context.stack);
/** Offsets of the single table (packages/subgraph/shared/stacks.mjs), as the manifest writes them. */
const STACK_OFFSETS = { E1: String(ESCROW_ID_OFFSETS.e1), E4: String(ESCROW_ID_OFFSETS.e4) };

test('dedicated stacks: each stack of STACKS declares DAOEscrow<Stack> and ProofVerifier<Stack>, exact copies of the main sources', () => {
  assert.deepEqual(ALL_DS.map((d) => d.name), ['DAOEscrow', 'ProofVerifier',
    ...Object.keys(STACKS).flatMap((k) => [`DAOEscrow${k}`, `ProofVerifier${k}`]), ...V3_SOURCES]);
  for (const d of STACK_DS) {
    const stack = d.name.replace(/^(DAOEscrow|ProofVerifier)/, '');
    const base = DS.find((b) => `${b.name}${stack}` === d.name);
    assert.ok(base, d.name);
    for (const k of ['kind', 'network', 'sourceAbi', 'file', 'apiVersion']) assert.equal(d[k], base[k], `${d.name}.${k}`);
    for (const k of ['abis', 'events', 'entities']) assert.deepEqual(d[k], base[k], `${d.name}.${k}`);
    assert.deepEqual(d.context, {
      stack: { type: 'String', data: stack.toLowerCase() },
      escrowIdOffset: { type: 'BigInt', data: STACK_OFFSETS[stack] },
    }, `${d.name} : contexte`);
    assert.equal(d.address, `0x${'0'.repeat(40)}`, `${d.name} : adresse de remplacement`);
    assert.equal(d.startBlock, 0);
  }
  // The mapping reads the context: escrowId offset and stack name.
  const entity = read(SUBGRAPH, 'src', 'escrow-entity.ts');
  assert.match(entity, /dataSource\.context\(\)\.get\('escrowIdOffset'\)/);
  assert.match(entity, /dataSource\.context\(\)\.get\('stack'\)/);
  assert.match(entity, /escrow\.escrowId = indexedEscrowId\(escrowId\)/);
});

// ------------------------------------------------------------------ manifest

test('two dataSources DAOEscrow and ProofVerifier, kind ethereum, network sepolia', () => {
  assert.deepEqual(DS.map((d) => d.name), ['DAOEscrow', 'ProofVerifier']);
  for (const d of DS) {
    assert.equal(d.kind, 'ethereum', d.name);
    assert.equal(d.network, 'sepolia', `${d.name} : network`);
    assert.equal(d.sourceAbi, d.name);
  }
  const networks = [...MANIFEST.matchAll(/^ {4}network:\s*(\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(networks, ALL_DS.map(() => 'sepolia'));
});

test('referenced ABIs: exactly packages/contracts/abi/{DAOEscrow,ProofVerifier}.json, no copy under packages/subgraph', () => {
  const files = DS.flatMap((d) => d.abis.map((a) => ({ ds: d.name, ...a })));
  assert.deepEqual(files.map((f) => `${f.ds}:${f.name}`), ['DAOEscrow:DAOEscrow', 'ProofVerifier:ProofVerifier']);
  for (const f of files) {
    assert.equal(join(SUBGRAPH, f.file), join(ROOT, 'packages', 'contracts', 'abi', `${f.name}.json`));
  }
  // build/ and generated/: graph build/codegen outputs, ignored by git.
  const jsonFiles = walk(SUBGRAPH, ['build', 'generated', 'node_modules']).filter((p) => p.endsWith('.json'));
  for (const p of jsonFiles) {
    const data = JSON.parse(readFileSync(p, 'utf8'));
    const abiLike = Array.isArray(data) ? data : Array.isArray(data?.abi) ? data.abi : null;
    const isAbi = !!abiLike && abiLike.some((e) => e && typeof e === 'object' && ['event', 'function', 'constructor'].includes(e.type));
    assert.equal(isAbi, false, `copie d'ABI interdite : ${relative(ROOT, p)}`);
  }
});

test('eventHandlers: exactly the eleven required events, signatures recomputed from the frozen ABI', () => {
  for (const d of DS) {
    const abiEvents = new Map(readFrozenAbi(d.name).filter((e) => e.type === 'event').map((e) => [e.name, e]));
    const declared = d.events.map((e) => e.event.slice(0, e.event.indexOf('(')));
    assert.deepEqual(declared, EXPECTED_HANDLERS[d.name], `${d.name}: event list`);
    for (const { event, handler } of d.events) {
      const name = event.slice(0, event.indexOf('('));
      assert.ok(abiEvents.has(name), `${name} missing from the frozen ABI ${d.name}`);
      assert.equal(event, graphEventSignature(abiEvents.get(name)), `${d.name}.${name} : signature`);
      assert.equal(handler, `handle${name}`);
    }
  }
  const all = DS.flatMap((d) => d.events.map((e) => e.event.slice(0, e.event.indexOf('('))));
  assert.deepEqual(all.sort(), [...REQUIRED_EVENTS].sort());
});

test('every eventHandler has a signature present verbatim in packages/contracts/abi/*.json', () => {
  const abiDir = join(ROOT, 'packages', 'contracts', 'abi');
  const signatures = new Set();
  for (const f of readdirSync(abiDir).filter((n) => n.endsWith('.json'))) {
    for (const e of JSON.parse(readFileSync(join(abiDir, f), 'utf8'))) {
      if (e.type === 'event') signatures.add(graphEventSignature(e));
    }
  }
  const declared = DS.flatMap((d) => d.events.map((e) => e.event));
  assert.equal(declared.length, 11);
  for (const ev of STACK_DS.flatMap((d) => d.events.map((e) => e.event))) assert.ok(signatures.has(ev), `${ev} missing from the frozen ABIs`);
  // v3 sources: checked against the v3 ABIs (tests below).
  for (const ev of declared) assert.ok(signatures.has(ev), `${ev} missing from the frozen ABIs`);
  // Expected signatures of the verification/fallback events, recomputed from the ABI (not copied).
  for (const ev of ['EscrowVerified(indexed uint256,bytes32,uint64)', 'DeadlineExtended(indexed uint256,uint64,uint64)',
    'FallbackClaimed(indexed uint256,indexed address,uint256,bytes32)', 'CallbackSkipped(indexed uint256,indexed bytes4,uint8)']) {
    assert.ok(declared.includes(ev), `${ev} not declared`);
    assert.ok(signatures.has(ev), `${ev} absent de l'ABI`);
  }
});

test('the 11 required events are declared, network sepolia, handlers exported', () => {
  const declared = new Set(DS.flatMap((d) => d.events.map((e) => e.event.slice(0, e.event.indexOf('(')))));
  for (const name of REQUIRED_EVENTS) assert.ok(declared.has(name), `${name} absent du manifeste`);
  assert.equal(declared.size, REQUIRED_EVENTS.length);
  for (const d of DS) assert.equal(d.network, 'sepolia');
  const dao = read(SUBGRAPH, 'src', 'dao-escrow.ts');
  for (const h of ['handleEscrowVerified', 'handleDeadlineExtended', 'handleFallbackClaimed', 'handleCallbackSkipped', 'handleEscrowResynced']) {
    assert.match(dao, new RegExp(`export function ${h}\\(event: \\w+\\): void`), h);
  }
  // The log entities are declared in the DAOEscrow source.
  assert.match(MANIFEST, /^ {8}- DeadlineExtension$/m);
  assert.match(MANIFEST, /^ {8}- CallbackSkip$/m);
});

test('mutation: an eventHandler missing from the ABI is detected', () => {
  const abiEvents = readFrozenAbi('DAOEscrow').filter((e) => e.type === 'event').map(graphEventSignature);
  assert.ok(!abiEvents.includes('CallbackSkipped(indexed uint256,bytes4,uint8)'), 'indexed removed: different signature');
  assert.ok(!abiEvents.includes('EscrowVerified(indexed uint256,bytes32,uint256)'), 'type changed: different signature');
});

test('recomputed signature: a mutation (indexed removed, type changed) is detected', () => {
  const entry = readFrozenAbi('DAOEscrow').find((e) => e.type === 'event' && e.name === 'FundsLocked');
  const ok = graphEventSignature(entry);
  assert.equal(ok, 'FundsLocked(indexed uint256,indexed address,indexed address,uint256)');
  const mutated = structuredClone(entry);
  mutated.inputs[2].indexed = false;
  assert.notEqual(graphEventSignature(mutated), ok);
  mutated.inputs[2].indexed = true;
  mutated.inputs[3].type = 'uint128';
  assert.notEqual(graphEventSignature(mutated), ok);
});

test('mappings: files and exported handlers present, versions from the installed graph-cli', () => {
  assert.match(MANIFEST, /^specVersion: 1\.3\.0$/m);
  assert.match(MANIFEST, /^ {2}file: \.\/schema\.graphql$/m);
  for (const d of DS) {
    assert.equal(d.apiVersion, '0.0.9');
    const src = read(SUBGRAPH, d.file);
    for (const { handler } of d.events) {
      assert.match(src, new RegExp(`export function ${handler}\\(event: \\w+\\): void`), `${d.file} : ${handler}`);
    }
  }
  for (const d of V3_DS) assert.equal(d.apiVersion, '0.0.9', d.name);
  assert.deepEqual(DS.map((d) => d.file), ['./src/dao-escrow.ts', './src/proof-verifier.ts']);
});

// ------------------------------------------------------------------ network configuration

test('networks.json: sepolia.DAOEscrow and sepolia.ProofVerifier, equal to subgraph.yaml', () => {
  const networks = JSON.parse(read(SUBGRAPH, 'networks.json'));
  assert.deepEqual(Object.keys(networks), ['sepolia']);
  assert.deepEqual(Object.keys(networks.sepolia).sort(), ALL_DS.map((d) => d.name).sort());
  for (const d of ALL_DS) {
    const n = networks.sepolia[d.name];
    assert.match(n.address, /^0x[0-9a-fA-F]{40}$/);
    assert.ok(Number.isInteger(n.startBlock) && n.startBlock >= 0);
    assert.equal(d.address, n.address, `${d.name} : address`);
    assert.equal(d.startBlock, n.startBlock, `${d.name} : startBlock`);
  }
});

test('repository: placeholder values only (zero address, startBlock 0)', () => {
  const networks = JSON.parse(read(SUBGRAPH, 'networks.json'));
  for (const n of Object.values(networks.sepolia)) {
    assert.equal(n.address, `0x${'0'.repeat(40)}`);
    assert.equal(n.startBlock, 0);
  }
});

test('no file of packages/subgraph/src/ contains a 0x + 40 hex address', () => {
  const files = walk(join(SUBGRAPH, 'src'));
  assert.ok(files.length >= 4);
  for (const f of files) {
    assert.doesNotMatch(read(f), /0x[0-9a-fA-F]{40}/, relative(ROOT, f));
  }
});

test('mappings: no hard-coded 0x40 address or startBlock, address read via event.address; ABI referenced via ../contracts/abi', () => {
  const files = walk(join(SUBGRAPH, 'src')).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 4);
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}/, `${relative(ROOT, f)} : adresse en dur`);
    assert.doesNotMatch(src, /startBlock|Address\.fromString\(/, `${relative(ROOT, f)} : startBlock ou adresse en dur`);
  }
  assert.match(read(SUBGRAPH, 'src', 'dao-escrow.ts'), /DAOEscrow\.bind\(event\.address\)/);
  for (const d of DS) for (const a of d.abis) assert.match(a.file, /^\.\.\/contracts\/abi\/\w+\.json$/);
  // No ABI copy under packages/subgraph (outside generated outputs): no .json named after a contract.
  const copies = walk(SUBGRAPH, ['build', 'generated', 'node_modules'])
    .filter((p) => /(DAOEscrow|ProofVerifier)[^/]*\.json$/.test(p));
  assert.deepEqual(copies, []);
});

// ------------------------------------------------------------------ networks script

const SCRIPT = join(ROOT, 'scripts', 'subgraph-networks.mjs');
const FAKE_ENV = {
  ESCROW_ADDR: '0x00000000000000000000000000000000000E5c01',
  ESCROW_START_BLOCK: '1234567',
  PROOF_VERIFIER_ADDR: '0x00000000000000000000000000000000000Fa001',
  PROOF_VERIFIER_START_BLOCK: '1234568',
};

function runScript(env, out) {
  const base = { PATH: process.env.PATH };
  return spawnSync(process.execPath, [SCRIPT, '--out', out], { env: { ...base, ...env }, encoding: 'utf8' });
}

test('subgraph-networks.mjs (subprocess, dummy variables): compliant networks.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'subgraph-networks-'));
  try {
    const out = join(dir, 'networks.json');
    const r = runScript(FAKE_ENV, out);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), {
      sepolia: {
        DAOEscrow: { address: FAKE_ENV.ESCROW_ADDR, startBlock: 1234567 },
        ProofVerifier: { address: FAKE_ENV.PROOF_VERIFIER_ADDR, startBlock: 1234568 },
        ...buildStackSources(),
        ...buildV3Sources(ROOT, { pendingStartBlock: 1234567 }).sources,
      },
    });
    // Same structure as the repository networks.json, read by graph build --network sepolia.
    const repo = JSON.parse(read(SUBGRAPH, 'networks.json'));
    const shape = (o) => JSON.stringify(o, (k, v) => (typeof v === 'string' || typeof v === 'number' ? typeof v : v));
    assert.equal(shape(JSON.parse(readFileSync(out, 'utf8'))), shape(repo));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing variable: non-zero exit code, message naming it, no file written', () => {
  assert.deepEqual([...REQUIRED_VARS].sort(), Object.keys(FAKE_ENV).sort());
  const dir = mkdtempSync(join(tmpdir(), 'subgraph-networks-'));
  try {
    for (const missing of REQUIRED_VARS) {
      const env = { ...FAKE_ENV };
      delete env[missing];
      const out = join(dir, `${missing}.json`);
      const r = runScript(env, out);
      assert.notEqual(r.status, 0, missing);
      assert.match(r.stderr, new RegExp(`\\b${missing}\\b`), missing);
      assert.equal(existsSync(out), false, `${missing}: no file must be written`);
      const empty = runScript({ ...FAKE_ENV, [missing]: '' }, out);
      assert.notEqual(empty.status, 0);
      assert.match(empty.stderr, new RegExp(`\\b${missing}\\b`));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid values rejected, naming the variable', () => {
  assert.throws(() => buildNetworks({ ...FAKE_ENV, ESCROW_ADDR: '0x1234' }), /ESCROW_ADDR/);
  assert.throws(() => buildNetworks({ ...FAKE_ENV, PROOF_VERIFIER_START_BLOCK: '-1' }), /PROOF_VERIFIER_START_BLOCK/);
  assert.throws(() => buildNetworks({ ...FAKE_ENV, ESCROW_START_BLOCK: '12abc' }), /ESCROW_START_BLOCK/);
});

test('script variables declared in config/sponsors.json and config/env.example', () => {
  const sponsors = JSON.parse(read(ROOT, 'config', 'sponsors.json'));
  const declared = new Set(sponsors.sponsors.flatMap((s) => s.keys.map((k) => k.env)));
  const envExample = read(ROOT, 'config', 'env.example');
  for (const v of [...REQUIRED_VARS, 'GRAPH_DEPLOY_KEY', 'GRAPH_STUDIO_SUBGRAPH_SLUG', 'SUBGRAPH_MOCK_PORT']) {
    assert.ok(declared.has(v), `${v} missing from sponsors.json`);
    assert.match(envExample, new RegExp(`^${v}=$`, 'm'), `${v} missing (or not empty) in env.example`);
  }
});

// ------------------------------------------------------------------ no drift

/** Literal table of src/state.ts (lines `const TRANSITIONS_<STATE>: Array<string> = [...]`). */
export function parseStateTable(src) {
  const begin = src.indexOf('// transitions:begin');
  const end = src.indexOf('// transitions:end');
  assert.ok(begin >= 0 && end > begin, 'marqueurs transitions:begin/end absents de state.ts');
  const block = src.slice(begin, end);
  const table = {};
  const re = /^const TRANSITIONS_([A-Z]+): Array<string> = \[([^\]]*)\];$/gm;
  let m;
  while ((m = re.exec(block)) !== null) {
    table[m[1]] = m[2].split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const q = /^'([A-Z]+)'$/.exec(s);
      assert.ok(q, `non-literal value in state.ts: ${s}`);
      return q[1];
    });
  }
  const lines = block.split('\n').filter((l) => l.startsWith('const '));
  assert.equal(lines.length, Object.keys(table).length, 'unparsable table line in state.ts');
  return table;
}

test('no drift: table of src/state.ts strictly identical to TRANSITIONS', () => {
  const table = parseStateTable(read(SUBGRAPH, 'src', 'state.ts'));
  assert.deepEqual(table, JSON.parse(JSON.stringify(TRANSITIONS)));
  assert.deepEqual(Object.keys(table), Object.keys(TRANSITIONS));
});

test('no drift (mutation): a modified table is detected', () => {
  const src = read(SUBGRAPH, 'src', 'state.ts');
  const mutated = src.replace("TRANSITIONS_RELEASED: Array<string> = [];", "TRANSITIONS_RELEASED: Array<string> = ['REFUNDED'];");
  assert.notEqual(mutated, src);
  assert.notDeepEqual(parseStateTable(mutated), JSON.parse(JSON.stringify(TRANSITIONS)));
});

test('state.ts: pure exported nextStatus, X -> X and rejections return from', () => {
  const src = read(SUBGRAPH, 'src', 'state.ts');
  assert.match(src, /export function nextStatus\(from: string, to: string\): string \{/);
  assert.match(src, /if \(from == to\) return from;/);
  assert.match(src, /if \(canTransition\(from, to\)\) return to;\s*return from;/);
  // applyTransition (the only writer of status) imports only log and the generated Escrow type.
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['@graphprotocol/graph-ts', '../generated/schema']);
  assert.match(src, /^import \{ log \} from '@graphprotocol\/graph-ts';$/m);
  assert.match(src, /^import \{ Escrow \} from '\.\.\/generated\/schema';$/m);
  // nextStatus / canTransition stay pure: no log or store call in their bodies.
  const pure = src.slice(src.indexOf('function allowedFrom'), src.indexOf('export function statusName'))
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(pure, /log\.|\.save\(|\.load\(/);
});

/** Splits a TS file into functions (name → body). */
function functionsOf(src) {
  const out = new Map();
  const re = /^(?:export )?function (\w+)\(/gm;
  const starts = [...src.matchAll(re)];
  starts.forEach((m, i) => {
    out.set(m[1], src.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : src.length));
  });
  return out;
}

export function statusWritesWithoutNextStatus(src) {
  const bad = [];
  for (const [name, body] of functionsOf(src)) {
    const write = body.search(/\.status\s*=(?!=)/);
    if (write < 0) continue;
    const call = body.indexOf('nextStatus(');
    if (call < 0 || call > write) bad.push(name);
  }
  return bad;
}

test('no `.status =` assignment in src/ outside state.ts; only applyTransition writes it', () => {
  const files = walk(join(SUBGRAPH, 'src')).filter((f) => f.endsWith('.ts'));
  for (const f of files) {
    const src = read(f);
    const rel = relative(SUBGRAPH, f);
    if (rel === join('src', 'state.ts')) {
      const writers = [...functionsOf(src)].filter(([, b]) => /\.status\s*=(?!=)/.test(b)).map(([n]) => n);
      assert.deepEqual(writers, ['applyTransition'], 'state.ts: only applyTransition writes status');
      assert.deepEqual(statusWritesWithoutNextStatus(src), [], 'state.ts: write preceded by nextStatus');
    } else {
      assert.doesNotMatch(src, /\.status\s*=(?!=)/, `${rel} : assignation directe de status interdite`);
    }
  }
  // Every handler that targets a state calls applyTransition with the right ABI code.
  const dao = functionsOf(read(SUBGRAPH, 'src', 'dao-escrow.ts'));
  const pv = functionsOf(read(SUBGRAPH, 'src', 'proof-verifier.ts'));
  const expected = {
    handleFundsLocked: 'CODE_LOCKED', handleFundsReleased: 'CODE_RELEASED', handleFundsRefunded: 'CODE_REFUNDED',
    handleEscrowVerified: 'CODE_VERIFIED', handleFallbackClaimed: 'CODE_RELEASED', handleMilestoneVerified: 'CODE_VERIFIED',
  };
  for (const [h, code] of Object.entries(expected)) {
    const body = dao.get(h) ?? pv.get(h);
    assert.ok(body, h);
    assert.match(body, new RegExp(`applyTransition\\(escrow, ${code}, '\\w+'\\)`), h);
  }
  for (const f of ['dao-escrow.ts', 'proof-verifier.ts']) {
    assert.match(read(SUBGRAPH, 'src', f), /from '\.\/state'/, `${f} doit appliquer src/state.ts`);
  }
  // Mutation: a handler writing the status directly is detected.
  const bad = 'export function handleX(event: X): void {\n  escrow.status = \'RELEASED\';\n  nextStatus(a, b);\n}\n';
  assert.deepEqual(statusWritesWithoutNextStatus(bad), ['handleX']);
  assert.match(bad, /\.status\s*=(?!=)/);
});

test('handlers without a transition (DeadlineExtended, CallbackSkipped): immutable log, status untouched', () => {
  const dao = functionsOf(read(SUBGRAPH, 'src', 'dao-escrow.ts'));
  for (const [h, entity, counter] of [
    ['handleDeadlineExtended', 'DeadlineExtension', 'deadlineExtensionCount'],
    ['handleCallbackSkipped', 'CallbackSkip', 'callbackSkippedCount'],
  ]) {
    const body = dao.get(h);
    assert.ok(body, h);
    assert.doesNotMatch(body, /applyTransition\(|\.status\s*=(?!=)/, `${h} does not change the state`);
    assert.match(body, new RegExp(`new ${entity}\\(logEntryId\\(event\\.transaction\\.hash, event\\.logIndex\\)\\)`));
    assert.match(body, new RegExp(`escrow\\.${counter} = escrow\\.${counter}\\.plus\\(BigInt\\.fromI32\\(1\\)\\)`));
  }
  assert.match(dao.get('handleDeadlineExtended'), /escrow\.deadline = event\.params\.newDeadline;/);
  assert.match(dao.get('handleCallbackSkipped'), /entry\.action = event\.params\.action;/);
  assert.match(dao.get('handleEscrowVerified'), /contract\.try_claimableAt\(event\.params\.escrowId\)/);
  assert.match(dao.get('handleEscrowVerified'), /if \(!claimable\.reverted/);
  assert.match(dao.get('handleFallbackClaimed'), /escrow\.releasePath = PATH_FALLBACK;/);
  assert.match(dao.get('handleFundsReleased'), /if \(!fallbackSameTx\) escrow\.releasePath = PATH_REACTIVE;/);
  const schema = read(SUBGRAPH, 'schema.graphql');
  assert.match(schema, /type DeadlineExtension @entity\(immutable: true\)/);
  assert.match(schema, /type CallbackSkip @entity\(immutable: true\)/);
});

/**
 * Handlers (handle* functions) that create an escrow (new Escrow( or a creation helper of
 * escrow-entity.ts) and save it without the save being guarded by
 * `if (!applyTransition(...)) return;` (NONE -> LOCKED) placed before the first save().
 */
export function creationsWithoutNextStatus(src, creators) {
  const bad = [];
  const pattern = new RegExp(`\\bnew Escrow\\(|\\b(?:${creators.join('|') || '$^'})\\(`);
  for (const [name, body] of functionsOf(src)) {
    if (!name.startsWith('handle')) continue;
    const create = body.search(pattern);
    if (create < 0) continue;
    const guard = body.search(/if \(!applyTransition\([^)]*\)\) return;/);
    const save = body.indexOf('.save()', create);
    if (guard < 0 || guard < create || (save >= 0 && guard > save)) bad.push(name);
  }
  return bad;
}

test('mappings: an escrow appears (NONE -> LOCKED) only if applyTransition allowed it', () => {
  const entity = read(SUBGRAPH, 'src', 'escrow-entity.ts');
  // escrow-entity.ts never writes the status: the helpers do not bypass the table.
  assert.doesNotMatch(entity, /\.status\s*=(?!=)/, 'escrow-entity.ts must not write status');
  // escrow-entity.ts helpers that instantiate an entity.
  const creators = [...functionsOf(entity)].filter(([, b]) => /new Escrow\(/.test(b)).map(([n]) => n);
  assert.deepEqual(creators, ['newEscrow']);
  for (const f of ['dao-escrow.ts', 'proof-verifier.ts']) {
    assert.deepEqual(creationsWithoutNextStatus(read(SUBGRAPH, 'src', f), creators), [], f);
  }
  // Only handleFundsLocked creates an escrow, and via nextStatus(..., STATUS_LOCKED).
  const dao = functionsOf(read(SUBGRAPH, 'src', 'dao-escrow.ts'));
  const pv = functionsOf(read(SUBGRAPH, 'src', 'proof-verifier.ts'));
  const creatorsHandlers = [...dao, ...pv].filter(([n, b]) => n.startsWith('handle') && /\bnewEscrow\(|new Escrow\(/.test(b)).map(([n]) => n);
  assert.deepEqual(creatorsHandlers, ['handleFundsLocked']);
  assert.match(dao.get('handleFundsLocked'), /if \(!applyTransition\(escrow, CODE_LOCKED, 'FundsLocked'\)\) return;/);
  // Mutation: the old pattern (helper creating the entity, called without nextStatus) is detected.
  const bad = 'export function handleEscrowTermsSet(event: E): void {\n  const escrow = newEscrow(event.params.escrowId);\n  escrow.save();\n}\n';
  assert.deepEqual(creationsWithoutNextStatus(bad, creators), ['handleEscrowTermsSet']);
});

test('EscrowTermsSet and MilestoneRegistered fill in signer/deadline without changing state or creating an escrow', () => {
  const dao = functionsOf(read(SUBGRAPH, 'src', 'dao-escrow.ts'));
  const pv = functionsOf(read(SUBGRAPH, 'src', 'proof-verifier.ts'));
  for (const body of [dao.get('handleEscrowTermsSet'), pv.get('handleMilestoneRegistered')]) {
    assert.ok(body);
    assert.doesNotMatch(body, /\.status\s*=(?!=)/);
    assert.doesNotMatch(body, /nextStatus\(|applyTransition\(|newEscrow\(|new Escrow\(|loadOrCreate/);
    assert.match(body, /loadEscrow\(event\.params\.escrowId\)/);
    assert.match(body, /if \(escrow == null\) \{\s*infoNotYetLocked\([^)]*\);\s*return;\s*\}/);
    assert.match(body, /escrow\.signer = event\.params\.signer;/);
  }
  assert.match(dao.get('handleEscrowTermsSet'), /escrow\.deadline = event\.params\.deadline;/);
});

test('mappings: rejected transition → log.warning, no abort', () => {
  const entity = read(SUBGRAPH, 'src', 'escrow-entity.ts');
  assert.match(entity, /log\.warning\(/);
  for (const f of ['dao-escrow.ts', 'proof-verifier.ts', 'escrow-entity.ts', 'state.ts']) {
    const src = read(SUBGRAPH, 'src', f);
    assert.doesNotMatch(src, /\babort\(|\bthrow\b|log\.critical|assert\(/, f);
  }
});

// ------------------------------------------------------------------ schema

test('schema.graphql: exact EscrowStatus enum and Escrow entity fields', () => {
  const schema = read(SUBGRAPH, 'schema.graphql').replace(/#[^\n]*/g, '').replace(/"[^"\n]*"/g, '');
  const en = /enum\s+EscrowStatus\s*\{([^}]*)\}/.exec(schema);
  assert.ok(en, 'enum EscrowStatus missing');
  assert.deepEqual(en[1].split(/\s+/).filter(Boolean), ['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED']);
  const ent = /type\s+Escrow\s+@entity[^{]*\{([^}]*)\}/.exec(schema);
  assert.ok(ent, 'Escrow entity missing');
  const fields = new Map([...ent[1].matchAll(/(\w+)\s*:\s*([\w!\[\]]+)/g)].map((m) => [m[1], m[2]]));
  for (const f of ['id', 'dao', 'beneficiary', 'amount', 'signer', 'deadline', 'status', 'proofHash',
    'lockTxHash', 'proofTxHash', 'releaseTxHash', 'refundTxHash']) {
    assert.ok(fields.has(f), `field ${f} missing`);
  }
  assert.equal(fields.get('id'), 'ID!');
  assert.equal(fields.get('status'), 'EscrowStatus!');
  assert.equal(fields.get('escrowId'), 'BigInt!');
  assert.equal(fields.get('updatedAtBlock'), 'BigInt!');
  for (const f of ['dao', 'beneficiary', 'signer', 'proofHash', 'lockTxHash', 'proofTxHash', 'releaseTxHash', 'refundTxHash']) {
    assert.equal(fields.get(f), 'Bytes', f);
  }
  for (const f of ['amount', 'deadline', 'lockedAt', 'verifiedAt', 'closedAt']) assert.equal(fields.get(f), 'BigInt', f);
  // Verification, fallback, extension and skipped-callback fields (existing names are kept).
  assert.equal(fields.get('verifyTxHash'), 'Bytes');
  assert.equal(fields.get('claimableAt'), 'BigInt');
  assert.equal(fields.get('releasePath'), 'ReleasePath');
  assert.equal(fields.get('releasedAmount'), 'BigInt');
  assert.equal(fields.get('callbackSkippedCount'), 'BigInt!');
  assert.equal(fields.get('deadlineExtensionCount'), 'BigInt!');
  assert.equal(fields.get('deadlineExtensions'), '[DeadlineExtension!]!');
  assert.equal(fields.get('callbackSkips'), '[CallbackSkip!]!');
  // Dedicated stacks: stack name (null on the main stack).
  assert.equal(fields.get('stack'), 'String');
  // v2 contracts: re-announcements to the reactive contract (EscrowResynced).
  assert.equal(fields.get('resyncCount'), 'BigInt');
  assert.equal(fields.get('lastResyncAt'), 'BigInt');
  assert.equal(fields.get('resyncTxHash'), 'Bytes');
  // Deployment of the stack (v2, v3) and the v3 credit (EscrowPaymentCredited).
  assert.equal(fields.get('deployment'), 'String');
  assert.equal(fields.get('creditedTo'), 'Bytes');
  assert.equal(fields.get('creditedAmount'), 'BigInt');
  assert.equal(fields.get('creditTxHash'), 'Bytes');
  assert.equal(fields.size, 33);
  const raw = read(SUBGRAPH, 'schema.graphql');
  assert.match(raw, /deadlineExtensions: \[DeadlineExtension!\]! @derivedFrom\(field: "escrow"\)/);
  assert.match(raw, /callbackSkips: \[CallbackSkip!\]! @derivedFrom\(field: "escrow"\)/);
  const rp = /enum\s+ReleasePath\s*\{([^}]*)\}/.exec(schema);
  assert.ok(rp, 'enum ReleasePath missing');
  assert.deepEqual(rp[1].split(/\s+/).filter(Boolean), ['REACTIVE', 'FALLBACK']);
  for (const [type, extra] of [['DeadlineExtension', { oldDeadline: 'BigInt!', newDeadline: 'BigInt!' }],
    ['CallbackSkip', { action: 'Bytes!', stateCode: 'Int!' }]]) {
    const t = new RegExp(`type\\s+${type}\\s+@entity\\(immutable: true\\)\\s*\\{([^}]*)\\}`).exec(schema);
    assert.ok(t, `${type} missing or not immutable`);
    const fs = new Map([...t[1].matchAll(/(\w+)\s*:\s*([\w!\[\]]+)/g)].map((m) => [m[1], m[2]]));
    assert.deepEqual(Object.fromEntries(fs), {
      id: 'ID!', escrow: 'Escrow!', ...extra, txHash: 'Bytes!', logIndex: 'BigInt!', blockNumber: 'BigInt!', timestamp: 'BigInt!',
    });
  }
});

// ------------------------------------------------------------------ documentation / package

test('RUNBOOK subgraph section: graph codegen, build, deploy; GRAPH_DEPLOY_KEY cited by name, without a value', () => {
  const md = read(ROOT, 'docs', 'RUNBOOK.md');
  // The level-2 section that documents graph codegen (whatever its title).
  const section = md.split(/^## /m).find((s) => s.includes('graph codegen'));
  assert.ok(section, 'RUNBOOK section with graph codegen missing');
  assert.match(section, /graph codegen/);
  assert.match(section, /graph build --network sepolia --network-file networks\.json/);
  assert.match(section, /graph deploy "\$GRAPH_STUDIO_SUBGRAPH_SLUG" --deploy-key "\$GRAPH_DEPLOY_KEY"/);
  assert.match(section, /node scripts\/subgraph-networks\.mjs/);
  assert.match(section, /node packages\/subgraph\/mock\/server\.mjs/);
  assert.match(section, /GRAPH_DEPLOY_KEY/);
  // No secret value: never a GRAPH_DEPLOY_KEY=<value> assignment, nor a literal --deploy-key.
  assert.doesNotMatch(md, /GRAPH_DEPLOY_KEY\s*=\s*\S/);
  for (const m of md.matchAll(/--deploy-key\s+(\S+)/g)) assert.equal(m[1], '"$GRAPH_DEPLOY_KEY"');
  assert.doesNotMatch(section, /\b[0-9a-f]{32,}\b/i, 'no long hexadecimal value in the subgraph section');
});

test('.gitignore: packages/subgraph/build/ and packages/subgraph/generated/', () => {
  const lines = read(ROOT, '.gitignore').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('packages/subgraph/build/'));
  assert.ok(lines.includes('packages/subgraph/generated/'));
});

test('subgraph package.json: exact versions, codegen/build/mock scripts, no automatic deployment', () => {
  const pkg = JSON.parse(read(SUBGRAPH, 'package.json'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.equal(deps['@graphprotocol/graph-cli'], '0.98.1');
  assert.equal(deps['@graphprotocol/graph-ts'], '0.38.2');
  assert.equal(pkg.scripts.codegen, '../../node_modules/.bin/graph codegen');
  assert.equal(pkg.scripts.build, '../../node_modules/.bin/graph build');
  assert.equal(pkg.scripts.mock, 'node mock/server.mjs');
  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    assert.doesNotMatch(`${name} ${cmd}`, /deploy|create|publish/i, name);
  }
  const installed = JSON.parse(read(ROOT, 'node_modules', '@graphprotocol', 'graph-cli', 'package.json'));
  assert.equal(installed.version, '0.98.1');
  const ts = JSON.parse(read(ROOT, 'node_modules', '@graphprotocol', 'graph-ts', 'package.json'));
  assert.equal(ts.version, '0.38.2');
});

// ------------------------------------------------------------------ v3 deployment (phase 2)

const V3_ABI = (name) => JSON.parse(read(ROOT, 'deployments', 'abi', 'v3', `${name}.json`));
const V3_NEW_DAO_EVENTS = ['EscrowPaymentCredited', 'EscrowCreditWithdrawn', 'EscrowGasToppedUp', 'CallbackFeeSet'];

test('v3 sources: DAOEscrowV3, ProofVerifierV3, StreamEscrowV3, context stack v3 / deployment v3, offset from shared/stacks.mjs', () => {
  assert.deepEqual(V3_DS.map((d) => d.name), [...V3_SOURCES]);
  for (const d of V3_DS) {
    assert.equal(d.kind, 'ethereum', d.name);
    assert.equal(d.network, 'sepolia', d.name);
    assert.equal(d.apiVersion, '0.0.9', d.name);
    assert.equal(d.address, `0x${'0'.repeat(40)}`, `${d.name}: placeholder address`);
    assert.equal(d.startBlock, 0, d.name);
    assert.deepEqual(d.context.deployment, { type: 'String', data: 'v3' }, `${d.name}: deployment`);
    // ABIs of the v3 deployment, same names as v2 (DAOEscrow.bind in the shared handlers resolves to the v3 ABI).
    assert.deepEqual(d.abis, [{ name: d.sourceAbi, file: `../../deployments/abi/v3/${d.sourceAbi}.json` }], d.name);
  }
  // The escrow sources carry the v3 offset, equal to the single constant (a change there must change the yaml).
  for (const name of ['DAOEscrowV3', 'ProofVerifierV3']) {
    const d = V3_DS.find((x) => x.name === name);
    assert.deepEqual(d.context.stack, { type: 'String', data: 'v3' }, name);
    assert.deepEqual(d.context.escrowIdOffset, { type: 'BigInt', data: String(V3_ESCROW_ID_OFFSET) }, name);
    assert.deepEqual(d.contextLines, [String(V3_ESCROW_ID_OFFSET)], name);
  }
  assert.equal(V3_ESCROW_ID_OFFSET, ESCROW_ID_OFFSETS.v3);
  // Every offset of the manifest is one of the table, and no two stacks share one.
  const all = ALL_DS.flatMap((d) => d.contextLines);
  for (const o of all) assert.ok(Object.values(ESCROW_ID_OFFSETS).map(String).includes(o), o);
  assert.equal(new Set(Object.values(ESCROW_ID_OFFSETS)).size, Object.keys(ESCROW_ID_OFFSETS).length);
  // StreamEscrowV3 indexes no escrow: no stack, no offset.
  assert.equal(V3_DS.find((x) => x.name === 'StreamEscrowV3').context.escrowIdOffset, undefined);
});

test('v3 ABIs: the v2 events keep their signatures (shared handlers), new events declared with their own handler', () => {
  for (const name of ['DAOEscrow', 'ProofVerifier']) {
    const v3 = new Set(V3_ABI(name).filter((e) => e.type === 'event').map(graphEventSignature));
    for (const e of readFrozenAbi(name).filter((x) => x.type === 'event')) {
      assert.ok(v3.has(graphEventSignature(e)), `${name}.${e.name}: signature changed in v3`);
    }
    // claimableAt (read by handleEscrowVerified through DAOEscrow.bind) is still there.
    if (name === 'DAOEscrow') assert.ok(V3_ABI(name).some((e) => e.type === 'function' && e.name === 'claimableAt'));
  }
  const dao = V3_DS.find((d) => d.name === 'DAOEscrowV3');
  const base = DS.find((d) => d.name === 'DAOEscrow');
  assert.deepEqual(dao.events.slice(0, base.events.length), base.events, 'v2 handlers first, unchanged');
  assert.deepEqual(dao.events.slice(base.events.length).map((e) => e.handler), V3_NEW_DAO_EVENTS.map((n) => `handle${n}`));
  for (const [d, abiName] of [[dao, 'DAOEscrow'], [V3_DS.find((x) => x.name === 'ProofVerifierV3'), 'ProofVerifier'],
    [V3_DS.find((x) => x.name === 'StreamEscrowV3'), 'StreamEscrow']]) {
    const sigs = new Map(V3_ABI(abiName).filter((e) => e.type === 'event').map((e) => [e.name, graphEventSignature(e)]));
    for (const { event, handler } of d.events) {
      const n = event.slice(0, event.indexOf('('));
      assert.equal(event, sigs.get(n), `${d.name}.${n}: signature from the v3 ABI`);
      assert.equal(handler, `handle${n}`);
      const src = read(SUBGRAPH, d.file);
      assert.ok(new RegExp(`export function ${handler}\\(event: \\w+\\): void`).test(src) || new RegExp(`\\b${handler},`).test(src),
        `${d.file}: ${handler} exported`);
    }
  }
  assert.deepEqual(V3_DS.find((x) => x.name === 'StreamEscrowV3').events.map((e) => e.handler), ['handleGasToppedUp']);
  assert.deepEqual(V3_DS.find((x) => x.name === 'ProofVerifierV3').events, DS.find((d) => d.name === 'ProofVerifier').events);
});

test('v3 mappings: no status write, no escrow created, new entities immutable', () => {
  const v3 = functionsOf(read(SUBGRAPH, 'src', 'dao-escrow-v3.ts'));
  for (const [name, body] of v3) {
    assert.doesNotMatch(body, /\.status\s*=(?!=)|applyTransition\(|newEscrow\(|new Escrow\(/, name);
  }
  assert.match(v3.get('handleEscrowPaymentCredited'), /if \(escrow == null\) \{\s*infoNotYetLocked\(/);
  assert.match(v3.get('handleEscrowPaymentCredited'), /escrow\.creditedTo = event\.params\.to;/);
  const schema = read(SUBGRAPH, 'schema.graphql');
  for (const t of ['CreditWithdrawal', 'GasTopUp', 'CallbackFeeChange']) {
    assert.match(schema, new RegExp(`type ${t} @entity\\(immutable: true\\)`), t);
  }
  assert.match(read(SUBGRAPH, 'src', 'escrow-entity.ts'), /escrow\.deployment = deploymentName\(\);/);
});

test('subgraph-networks: v3 pending until the registry says v3, then read from it; --require-v3 refuses pending', () => {
  const dir = mkdtempSync(join(tmpdir(), 'subgraph-v3-'));
  try {
    const write = (rel, obj) => {
      const p = join(dir, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, JSON.stringify(obj));
    };
    const A = (c) => `0x${c.repeat(40)}`;
    const v2 = { version: 'v2', daoEscrow: A('1'), escrowStartBlock: 100, proofVerifier: A('2'), proofVerifierStartBlock: 99 };
    const stack = { daoEscrow: A('3'), escrowStartBlock: 101, proofVerifier: A('4'), proofVerifierStartBlock: 101 };
    write('deployments/testnet.json', v2);
    write('deployments/testnet-outage.json', stack);
    write('deployments/testnet-dry.json', stack);
    const pending = buildNetworks({}, { root: dir }).sepolia;
    assert.deepEqual(pending.DAOEscrow, { address: A('1'), startBlock: 100 }, 'v2 read from the registry without variables');
    for (const n of V3_SOURCES) assert.deepEqual(pending[n], { address: `0x${'0'.repeat(40)}`, startBlock: 100 }, n);
    assert.throws(() => buildNetworks({}, { root: dir, requireV3: true }), /pending/);
    // After the redeploy: live registry v3, v2 archived.
    write('deployments/archive/testnet-v2.json', v2);
    write('deployments/testnet.json', { version: 'v3', daoEscrow: A('5'), escrowStartBlock: 200, proofVerifier: A('6'),
      proofVerifierStartBlock: 199, streams: { streamEscrow: A('7') } });
    const ready = buildNetworks({}, { root: dir, requireV3: true }).sepolia;
    assert.deepEqual(ready.DAOEscrow, { address: A('1'), startBlock: 100 }, 'v2 from the archive');
    assert.deepEqual(ready.DAOEscrowV3, { address: A('5'), startBlock: 200 });
    assert.deepEqual(ready.ProofVerifierV3, { address: A('6'), startBlock: 199 });
    assert.deepEqual(ready.StreamEscrowV3, { address: A('7'), startBlock: 200 }, 'stream start block: lower bound');
    // Live registry v3 without the v2 archive: refused (the v2 runs would lose their source).
    rmSync(join(dir, 'deployments/archive/testnet-v2.json'));
    assert.throws(() => buildNetworks({}, { root: dir }), /archive the v2 registry first/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

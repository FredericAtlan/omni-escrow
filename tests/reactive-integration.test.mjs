// End-to-end consistency of the escrow and the Reactive bridge: frozen ABI -> reactive contract -> DAOEscrow
// -> scripts -> simulations -> runbook. Solidity sources are analyzed after stripping comments.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const P = {
  daoAbi: 'packages/contracts/abi/DAOEscrow.json',
  verifierAbi: 'packages/contracts/abi/ProofVerifier.json',
  reactive: 'packages/contracts/src/reactive/OmniEscrowReactive.sol',
  reactiveOut: 'out/OmniEscrowReactive.sol/OmniEscrowReactive.json',
  escrow: 'packages/contracts/src/DAOEscrow.sol',
  deploy: 'packages/contracts/script/Deploy.s.sol',
  deployReactive: 'packages/contracts/script/DeployReactive.s.sol',
  bridge: 'packages/contracts/test/ReactiveBridge.t.sol',
  coverDebtTest: 'packages/contracts/test/ReactiveCoverDebt.t.sol',
  localSim: 'packages/contracts/test/LocalSim.t.sol',
  base: 'packages/contracts/test/utils/EscrowTestBase.sol',
  mockProxy: 'packages/contracts/test/mocks/MockCallbackProxy.sol',
  runbook: 'docs/RUNBOOK.md',
};

const SEPOLIA_CALLBACK_PROXY = '0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4';

function readRel(rel) {
  return readFileSync(path.join(ROOT, rel), 'utf8');
}

function diskReader(rel) {
  const abs = path.join(ROOT, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

/** Strips // and block comments, respecting string literals. */
export function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      out += c;
      i++;
      while (i < n && src[i] !== q && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) {
          out += src[i] + src[i + 1];
          i += 2;
          continue;
        }
        out += src[i];
        i++;
      }
      if (i < n && src[i] === q) {
        out += q;
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function blankStrings(src) {
  return src.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
}

function code(rel) {
  return stripComments(readRel(rel));
}

function importsOf(src) {
  const re = /\bimport\s+(?:[^;]*?\bfrom\s+)?["']([^"']+)["']/g;
  const list = [];
  let m;
  while ((m = re.exec(src)) !== null) list.push(m[1]);
  return list;
}

function resolveImport(fromRel, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
}

function definesContract(src, name) {
  return new RegExp(`\\b(?:abstract\\s+)?contract\\s+${name}\\b`).test(src);
}

function contractBases(src, name) {
  const re = new RegExp(`\\b(?:abstract\\s+)?contract\\s+${name}\\s+is\\s+([^{]+)\\{`);
  const m = re.exec(src);
  if (!m) return [];
  return m[1]
    .split(',')
    .map((s) => (s.trim().match(/^[A-Za-z_]\w*/) || [null])[0])
    .filter(Boolean);
}

function definedContracts(src) {
  const re = /\b(?:abstract\s+)?contract\s+([A-Za-z_]\w*)/g;
  const names = [];
  let m;
  while ((m = re.exec(src)) !== null) names.push(m[1]);
  return names;
}

function contractBody(src, name) {
  const re = new RegExp(`\\b(?:abstract\\s+)?contract\\s+${name}\\b[^{]*\\{`);
  const m = re.exec(src);
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  const start = i;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    i++;
  }
  return src.slice(start, i - 1);
}

function findImportDefining(fromRel, src, name, read) {
  for (const spec of importsOf(src)) {
    const rel = resolveImport(fromRel, spec);
    if (!rel) continue;
    const raw = read(rel);
    if (raw === null) continue;
    if (definesContract(stripComments(raw), name)) return rel;
  }
  return null;
}

/**
 * Checks the LocalSim -> EscrowTestBase -> MockCallbackProxy chain.
 * read(rel) returns the file content, or null if the file is missing.
 */
export function analyzeLocalSimChain(read, simRel = P.localSim) {
  const errors = [];
  const rawSim = read(simRel);
  if (rawSim === null) return { ok: false, errors: [`${simRel} not found`] };
  const sim = stripComments(rawSim);

  const derived = definedContracts(sim).filter((c) => contractBases(sim, c).includes('EscrowTestBase'));
  if (derived.length === 0) errors.push(`${simRel}: no contract derives from EscrowTestBase`);

  const baseRel = findImportDefining(simRel, sim, 'EscrowTestBase', read);
  if (!baseRel) {
    errors.push(`${simRel}: no relative import defines EscrowTestBase`);
    return { ok: false, errors, derived, baseRel: null, mockRel: null };
  }

  const base = stripComments(read(baseRel));
  const body = contractBody(blankStrings(base), 'EscrowTestBase');
  if (body === null) errors.push(`${baseRel}: EscrowTestBase body not found`);
  else if (!/\bnew\s+MockCallbackProxy\s*[({]/.test(body)) {
    errors.push(`${baseRel}: EscrowTestBase does not instantiate MockCallbackProxy`);
  }

  const mockRel = findImportDefining(baseRel, base, 'MockCallbackProxy', read);
  if (!mockRel) errors.push(`${baseRel}: no relative import defines MockCallbackProxy`);

  return { ok: errors.length === 0, errors, derived, baseRel, mockRel };
}

function loadAbi(rel) {
  const json = JSON.parse(readRel(rel));
  return Array.isArray(json) ? json : json.abi;
}

function signature(entry) {
  return `${entry.name}(${(entry.inputs || []).map((i) => i.type).join(',')})`;
}

function findEntry(abi, type, name) {
  return abi.find((e) => e.type === type && e.name === name);
}

// ---------------------------------------------------------------- frozen ABI

test('frozen ABI: MilestoneVerified(uint256 indexed, bytes32 indexed, address indexed, address)', () => {
  const ev = findEntry(loadAbi(P.verifierAbi), 'event', 'MilestoneVerified');
  assert.ok(ev, 'MilestoneVerified missing from ProofVerifier.json');
  assert.deepEqual(ev.inputs.map((i) => i.type), ['uint256', 'bytes32', 'address', 'address']);
  assert.deepEqual(ev.inputs.map((i) => Boolean(i.indexed)), [true, true, true, false]);
});

test('frozen ABI: DAOEscrow exposes releaseFunds(address,uint256,bytes32), pay(uint256) and coverDebt()', () => {
  const abi = loadAbi(P.daoAbi);
  const fns = abi.filter((e) => e.type === 'function').map(signature);
  for (const sig of ['releaseFunds(address,uint256,bytes32)', 'pay(uint256)', 'coverDebt()']) {
    assert.ok(fns.includes(sig), `${sig} missing from DAOEscrow.json`);
  }
});

// ---------------------------------------------------------------- reactive contract

test('reactive contract: inherits AbstractReactive imported from @reactive', () => {
  const src = code(P.reactive);
  assert.match(src, /import\s+[^;]*["']@reactive\/src\/base\/AbstractReactive\.sol["']/);
  assert.ok(contractBases(src, 'OmniEscrowReactive').includes('AbstractReactive'),
    'OmniEscrowReactive must derive from AbstractReactive');
});

test('reactive contract: signatures derived from the frozen ABI (subscription and payload)', () => {
  const src = code(P.reactive);
  const ev = findEntry(loadAbi(P.verifierAbi), 'event', 'MilestoneVerified');
  const fn = findEntry(loadAbi(P.daoAbi), 'function', 'releaseFunds');
  assert.ok(src.includes(`"${signature(ev)}"`), `signature ${signature(ev)} missing from the reactive contract`);
  assert.ok(src.includes(`"${signature(fn)}"`), `signature ${signature(fn)} missing from the reactive contract`);
});

test('reactive contract: subscribe and requestCallbackV_1_0 of the system contract', () => {
  const src = code(P.reactive);
  assert.match(src, /\bsubscribe\s*\(/);
  assert.match(src, /\brequestCallbackV_1_0\s*\(/);
});

test('reactive contract: react protected by onlySystem', () => {
  const src = blankStrings(code(P.reactive));
  assert.match(src, /function\s+react\s*\([^)]*\)[^{]*\bonlySystem\b/);
});

test('reactive contract: coverDebt() exposed and delegated to the library\'s _coverDebt', () => {
  const src = blankStrings(code(P.reactive));
  const m = /function\s+coverDebt\s*\(\s*\)\s*([^{]*)\{/.exec(src);
  assert.ok(m, 'function coverDebt() missing from OmniEscrowReactive.sol');
  assert.match(m[1], /\b(external|public)\b/, 'coverDebt() must be external or public');
  const start = m.index + m[0].length;
  let depth = 1;
  let i = start;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    i++;
  }
  assert.match(src.slice(start, i - 1), /\b_coverDebt\s*\(\s*\)/, 'coverDebt() must call _coverDebt()');
});

test('reactive contract: coverDebt() present in the compiled ABI (out/)', () => {
  const abs = path.join(ROOT, P.reactiveOut);
  assert.ok(existsSync(abs), `${P.reactiveOut} missing: forge test must run before node --test`);
  const abi = JSON.parse(readFileSync(abs, 'utf8')).abi;
  const entry = abi.find((e) => e.type === 'function' && e.name === 'coverDebt');
  assert.ok(entry, 'coverDebt missing from the compiled ABI');
  assert.equal((entry.inputs || []).length, 0);
});

test('callback gas: minimum 100000 and default 1000000 present (contract or script)', () => {
  const text = (code(P.reactive) + '\n' + code(P.deployReactive)).replace(/(\d)_(?=\d)/g, '$1');
  assert.match(text, /\b(?:100000|1e5)\b/, 'minimum 100000 not found');
  assert.match(text, /\b(?:1000000|1e6)\b/, 'default 1000000 not found');
});

// ---------------------------------------------------------------- DAOEscrow

test('DAOEscrow: library AbstractCallback, releaseFunds protected by the library modifiers', () => {
  const src = code(P.escrow);
  assert.match(src, /import\s+[^;]*["']@reactive\/src\/base\/AbstractCallback\.sol["']/);
  assert.ok(contractBases(src, 'DAOEscrow').includes('AbstractCallback'));
  const m = /function\s+releaseFunds\s*\(([^)]*)\)([^{]*)\{/.exec(blankStrings(src));
  assert.ok(m, 'releaseFunds not found');
  assert.match(m[2], /\bonlyServiceProvider\b/);
  assert.match(m[2], /\bonlyCallbackSender\s*\(\s*rvmId\s*\)/);
});

// ---------------------------------------------------------------- scripts

test('scripts: Deploy.s.sol reads REACTIVE_CONTRACT and CALLBACK_PROXY_ADDR, Sepolia proxy default', () => {
  const src = code(P.deploy);
  assert.ok(src.includes('"REACTIVE_CONTRACT"'));
  assert.ok(src.includes('"CALLBACK_PROXY_ADDR"'));
  assert.ok(src.toLowerCase().includes(SEPOLIA_CALLBACK_PROXY.toLowerCase()));
});

test('scripts: DeployReactive.s.sol deploys the relay (EscrowReactiveRelay) with the runbook variables', () => {
  const src = code(P.deployReactive);
  assert.match(src, /\bnew\s+EscrowReactiveRelay\b/);
  for (const name of ['ORIGIN_CHAIN_ID', 'DESTINATION_CHAIN_ID', 'PROOF_VERIFIER_ADDR', 'ESCROW_ADDR',
    'CALLBACK_GAS_LIMIT', 'REACTIVE_FUNDING_WEI', 'REACTIVE_CRON', 'REACTIVE_MAX_PER_TICK']) {
    assert.ok(src.includes(`"${name}"`), `${name} not read by DeployReactive.s.sol`);
  }
  assert.doesNotMatch(src, /0x[0-9a-fA-F]{64}\b/, 'no hard-coded 32-byte value in the script');
});

// ---------------------------------------------------------------- simulations

test('bridge simulation: fake system contract placed with vm.etch, loop up to releaseFunds', () => {
  const src = code(P.bridge);
  assert.match(src, /\bvm\.etch\s*\(/);
  assert.match(src, /\bMockSystemContract\b/);
  assert.match(src, /\breleaseFunds\b/);
  assert.match(src, /\breact\b/);
  const cover = code(P.coverDebtTest);
  assert.match(cover, /\bvm\.etch\s*\(/);
  assert.ok(cover.includes('"coverDebt()"'));
});

test('LOCAL_SIM driver kept', () => {
  const r = analyzeLocalSimChain(diskReader);
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok);
  assert.equal(r.baseRel, P.base);
  assert.equal(r.mockRel, P.mockProxy);
  assert.ok(r.derived.length >= 1);
});

// ---------------------------------------------------------------- the analyzer detects a broken chain

const VALID_FS = {
  'packages/contracts/test/LocalSim.t.sol':
    'import {EscrowTestBase} from "./utils/EscrowTestBase.sol";\ncontract LocalSimTest is EscrowTestBase {\n  function test_x() public {}\n}\n',
  'packages/contracts/test/utils/EscrowTestBase.sol':
    'import {Test} from "forge-std/Test.sol";\nimport {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";\n' +
    'abstract contract EscrowTestBase is Test {\n  MockCallbackProxy internal proxy;\n  function setUp() public virtual {\n    proxy = new MockCallbackProxy();\n  }\n}\n',
  'packages/contracts/test/mocks/MockCallbackProxy.sol': 'contract MockCallbackProxy {\n  receive() external payable {}\n}\n',
};

function virtualReader(overrides) {
  const fs = { ...VALID_FS, ...overrides };
  return (rel) => (Object.prototype.hasOwnProperty.call(fs, rel) && fs[rel] !== null ? fs[rel] : null);
}

test('full simulated chain recognized', () => {
  const r = analyzeLocalSimChain(virtualReader({}));
  assert.deepEqual(r.errors, []);
});

test('LocalSim no longer deriving from EscrowTestBase is rejected', () => {
  const r = analyzeLocalSimChain(virtualReader({
    'packages/contracts/test/LocalSim.t.sol':
      'import {EscrowTestBase} from "./utils/EscrowTestBase.sol";\nimport {Test} from "forge-std/Test.sol";\ncontract LocalSimTest is Test {\n  // is EscrowTestBase, MockCallbackProxy\n}\n',
  }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('derives')));
});

test('EscrowTestBase importing MockCallbackProxy without instantiating it is rejected', () => {
  const r = analyzeLocalSimChain(virtualReader({
    'packages/contracts/test/utils/EscrowTestBase.sol':
      'import {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";\nabstract contract EscrowTestBase {\n  // new MockCallbackProxy()\n  string internal s = "new MockCallbackProxy()";\n}\n',
  }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('does not instantiate')));
});

test('MockCallbackProxy missing from disk is rejected', () => {
  const r = analyzeLocalSimChain(virtualReader({ 'packages/contracts/test/mocks/MockCallbackProxy.sol': null }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('MockCallbackProxy')));
});

// ---------------------------------------------------------------- runbook

test('runbook: live loop commands in order (predict, deploy Sepolia, deploy Lasna, fund, prove, read logs), depositTo / coverDebt funding', () => {
  const rb = readRel(P.runbook);
  // The level-2 section that holds the whole live loop (whatever its title).
  const loop = rb.split(/^## /m).find((s) => s.includes('cast compute-address') && s.includes('DeployReactive.s.sol:DeployReactive'));
  assert.ok(loop, 'runbook section with the live loop missing');
  let last = -1;
  for (const marker of ['cast compute-address', 'forge script packages/contracts/script/Deploy.s.sol',
    'forge script packages/contracts/script/DeployReactive.s.sol', 'depositTo(address)', 'submitProof(uint256,bytes32,bytes)', 'cast logs']) {
    const idx = loop.indexOf(marker, last + 1);
    assert.ok(idx > last, `${marker} missing or out of order`);
    last = idx;
  }
  for (const s of ['depositTo(address)', 'coverDebt()', 'https://lasna-rpc.rnk.dev/', 'https://lasna.reactscan.net/',
    SEPOLIA_CALLBACK_PROXY, '5318007', '11155111', 'REACTIVE_CONTRACT']) {
    assert.ok(rb.includes(s), `${s} missing from the runbook`);
  }
});

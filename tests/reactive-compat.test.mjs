// Static checks of Reactive Omni compatibility for the escrow contract.
// Solidity code is analyzed after stripping comments and string literals,
// so that documentation or an EIP-712 typehash ("uint256 chainId") is not mistaken for code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'packages/contracts/src');
const DAO_ESCROW = join(SRC, 'DAOEscrow.sol');
const DEPLOY = join(ROOT, 'packages/contracts/script/Deploy.s.sol');
const MOCK_PROXY = join(ROOT, 'packages/contracts/test/mocks/MockCallbackProxy.sol');
const RUNBOOK = join(ROOT, 'docs/RUNBOOK.md');
const LIB_CALLBACK = join(ROOT, 'lib/reactive-lib-omni/src/base/AbstractCallback.sol');
const DEFAULT_PROXY = 'aa14d9cd0f788ca23d11805986c1d8bd035d23b4';

function listSol(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listSol(p));
    else if (name.endsWith('.sol')) out.push(p);
  }
  return out;
}

const rel = (p) => relative(ROOT, p).split('\\').join('/');

/** Strips comments (// and /* *\/) and string contents; the quotes remain, empty. */
export function stripCommentsAndStrings(src) {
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
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      out += ' ';
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += q + q;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Extracts the header (up to '{') and the body (balanced braces) of a function. */
function extractFunction(code, name) {
  const start = code.indexOf(`function ${name}(`);
  if (start === -1) return null;
  const open = code.indexOf('{', start);
  assert.ok(open !== -1, `body of ${name} not found`);
  let depth = 0;
  let j = open;
  for (; j < code.length; j++) {
    if (code[j] === '{') depth++;
    else if (code[j] === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  return { header: code.slice(start, open), body: code.slice(open + 1, j) };
}

const SRC_FILES = listSol(SRC);

test('the official library is present at its actual location (lib/reactive-lib-omni)', () => {
  assert.ok(existsSync(LIB_CALLBACK), 'lib/reactive-lib-omni/src/base/AbstractCallback.sol missing');
  const remaps = readFileSync(join(ROOT, 'remappings.txt'), 'utf8');
  assert.match(remaps, /^@reactive\/=lib\/reactive-lib-omni\/\s*$/m);
});

test('DAOEscrow imports AbstractCallback from @reactive and inherits it', () => {
  const raw = readFileSync(DAO_ESCROW, 'utf8');
  assert.match(
    raw,
    /import\s*\{[^}]*\bAbstractCallback\b[^}]*\}\s*from\s*["']@reactive\/src\/base\/AbstractCallback\.sol["']\s*;/,
  );
  const code = stripCommentsAndStrings(raw);
  assert.match(code, /\bcontract\s+DAOEscrow\s+is\s+[^{]*\bAbstractCallback\b/);
  assert.match(code, /AbstractCallback\s*\(\s*IPayable\s*\(\s*payable\s*\(\s*callbackProxy_\s*\)\s*\)\s*,\s*reactiveContract_\s*\)/);
  const cover = extractFunction(code, 'coverDebt');
  assert.ok(cover, 'coverDebt missing');
  assert.match(cover.header, /\bexternal\b/);
  assert.match(cover.body, /_coverDebt\s*\(\s*\)/);
});

test('no file of src/ redeclares AbstractCallback, AbstractPayer, IPayable or IPayer', () => {
  assert.ok(SRC_FILES.length > 0);
  const re = /\b(?:abstract\s+contract|contract|interface|library)\s+(AbstractCallback|AbstractPayer|IPayable|IPayer)\b/;
  for (const f of SRC_FILES) {
    const code = stripCommentsAndStrings(readFileSync(f, 'utf8'));
    const m = code.match(re);
    assert.equal(m, null, `${rel(f)} redeclares ${m && m[1]}`);
  }
});

test('every pragma of src/ is compatible with ^0.8.29', () => {
  for (const f of SRC_FILES) {
    const raw = readFileSync(f, 'utf8');
    const m = raw.match(/pragma\s+solidity\s+([^;]+);/);
    assert.ok(m, `${rel(f)}: pragma missing`);
    const spec = m[1].trim();
    const caret = spec.match(/^\^0\.8\.(\d+)$/);
    const gte = spec.match(/^>=\s*0\.8\.(\d+)(?:\s*<\s*0\.9\.0)?$/);
    const exact = spec.match(/^=?0\.8\.29$/);
    const ok = (caret && Number(caret[1]) <= 29) || (gte && Number(gte[1]) <= 29) || exact;
    assert.ok(ok, `${rel(f)}: pragma ${spec} incompatible with ^0.8.29`);
  }
});

test('releaseFunds: frozen signature, library modifiers, no home-made check', () => {
  const code = stripCommentsAndStrings(readFileSync(DAO_ESCROW, 'utf8'));
  const fn = extractFunction(code, 'releaseFunds');
  assert.ok(fn, 'releaseFunds missing');
  assert.match(fn.header, /releaseFunds\(\s*address\s+rvmId\s*,\s*uint256\s+escrowId\s*,\s*bytes32\s+proofHash\s*\)/);
  assert.match(fn.header, /\bonlyServiceProvider\b/);
  assert.match(fn.header, /\bonlyCallbackSender\s*\(\s*rvmId\s*\)/);
  assert.doesNotMatch(fn.body, /msg\.sender/, 'home-made caller check in releaseFunds');
  assert.doesNotMatch(fn.body, /\brvmId\b/, 'rvmId re-checked by hand in releaseFunds');
});

test('no local bypass path in src/', () => {
  const codePatterns = [
    [/LOCAL_?SIM/i, 'LOCAL_SIM mode'],
    [/bypass/i, 'bypass'],
    [/skip_?(auth|check)/i, 'skipped check'],
    [/\b(testMode|isTest|localMode|simMode)\b/i, 'test flag'],
    [/block\.chainid\s*(==|!=)/, 'block.chainid comparison'],
    [/(==|!=)\s*block\.chainid/, 'block.chainid comparison'],
    [/\b31337\b/, 'anvil chainid'],
    [/tx\.origin/, 'tx.origin'],
    [/\bvm\s*\./, 'vm cheatcode'],
  ];
  for (const f of SRC_FILES) {
    const raw = readFileSync(f, 'utf8');
    const code = stripCommentsAndStrings(raw);
    const hits = codePatterns.filter(([re]) => re.test(code)).map(([, label]) => label);
    if (/import[^;]*["'][^"']*forge-std/.test(raw)) hits.push('import forge-std');
    if (/import[^;]*["'][^"']*\/test\//.test(raw)) hits.push('import from test/');
    assert.deepEqual(hits, [], `${rel(f)}: ${hits.join(', ')}`);
  }
});

test('the bypass exists only in the test/ mocks (MockCallbackProxy)', () => {
  assert.ok(existsSync(MOCK_PROXY), 'test/mocks/MockCallbackProxy.sol missing');
  const code = stripCommentsAndStrings(readFileSync(MOCK_PROXY, 'utf8'));
  assert.match(code, /function\s+debt\s*\(\s*address[^)]*\)[^{]*\bview\b[^{]*returns\s*\(\s*uint256/);
  assert.match(code, /function\s+setDebt\s*\(\s*address[^,]*,\s*uint256/);
  assert.match(code, /receive\s*\(\s*\)\s*external\s+payable/);
});

test('Deploy.s.sol: environment variables, the only hard-coded address is the Callback Proxy default, no key', () => {
  const raw = readFileSync(DEPLOY, 'utf8');
  assert.match(raw, /["']REACTIVE_CONTRACT["']/);
  assert.match(raw, /["']CALLBACK_PROXY_ADDR["']/);
  assert.doesNotMatch(raw, /PRIVATE_KEY/);
  assert.doesNotMatch(raw, /envUint\s*\(\s*["'][^"']*KEY/);
  const literals = raw.match(/0x[0-9a-fA-F]{40,}/g) || [];
  assert.ok(literals.length > 0, 'Callback Proxy default missing');
  for (const lit of literals) {
    const norm = lit.slice(2).toLowerCase().replace(/^0+(?=[0-9a-f]{40}$)/, '');
    assert.equal(norm, DEFAULT_PROXY, `unexpected hard-coded address: ${lit}`);
  }
});

test('RUNBOOK: order Lasna prediction → export → Sepolia → ETH gas → address check; Lasna deployment script documented', () => {
  const rb = readFileSync(RUNBOOK, 'utf8');
  // Step markers are commands, not prose.
  const steps = [
    'cast nonce',
    'cast compute-address',
    'export REACTIVE_CONTRACT=',
    'forge script packages/contracts/script/Deploy.s.sol',
    '--value',
    'reactiveRvmId()(address)',
  ];
  let last = -1;
  for (const s of steps) {
    const idx = rb.indexOf(s, last + 1);
    assert.ok(idx > last, `step "${s}" missing or out of order`);
    last = idx;
  }
  assert.match(rb, /forge script packages\/contracts\/script\/DeployReactive\.s\.sol/);
  assert.match(rb, /LOCAL_SIM/);
  assert.match(rb, /CALLBACK_PROXY_ADDR/);
  assert.match(rb, /coverDebt/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync, lstatSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (...p) => path.join(ROOT, ...p);
const read = (...p) => readFileSync(rel(...p), 'utf8');

test('remappings.txt points forge-std at its real location (lib/forge-std/src/)', () => {
  const lines = read('remappings.txt')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  assert.ok(lines.includes('forge-std/=lib/forge-std/src/'), `remappings : ${JSON.stringify(lines)}`);
  for (const l of lines) {
    if (l.startsWith('forge-std/')) {
      assert.equal(l, 'forge-std/=lib/forge-std/src/', 'un seul remapping forge-std, vers lib/forge-std/src/');
    }
  }
});

test('foundry.toml : src/test/script under packages/contracts, out kept, libs = ["lib"]', () => {
  const toml = read('foundry.toml');
  assert.match(toml, /\[profile\.default\]/);
  assert.match(toml, /^\s*src\s*=\s*"packages\/contracts\/src"\s*$/m);
  assert.match(toml, /^\s*test\s*=\s*"packages\/contracts\/test"\s*$/m);
  assert.match(toml, /^\s*script\s*=\s*"packages\/contracts\/script"\s*$/m);
  assert.match(toml, /^\s*out\s*=\s*"out"\s*$/m);
  assert.match(toml, /^\s*libs\s*=\s*\[\s*"lib"\s*\]\s*$/m);
});

test('EscrowTypes.sol: EscrowState = Locked, ProofSubmitted, Released, Refunded; forge-std imported through the remapping', () => {
  const src = read('packages', 'contracts', 'src', 'EscrowTypes.sol');
  const m = src.match(/enum\s+EscrowState\s*\{([^}]*)\}/);
  assert.ok(m, 'enum EscrowState not found in EscrowTypes.sol');
  const members = m[1]
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  assert.equal(new Set(members).size, members.length, `duplicate members: ${members.join(', ')}`);
  for (const name of ['Locked', 'ProofSubmitted', 'Released', 'Refunded']) {
    assert.ok(members.includes(name), `EscrowState must contain ${name} (found: ${members.join(', ')})`);
  }
  assert.equal(members[0], 'Locked', 'Locked stays the first value (backward compatibility)');
  const idx = (n) => members.indexOf(n);
  assert.ok(idx('Locked') < idx('ProofSubmitted'), 'ordre Locked < ProofSubmitted');
  assert.ok(idx('ProofSubmitted') < idx('Released'), 'ordre ProofSubmitted < Released');
  assert.ok(idx('Released') < idx('Refunded'), 'Refunded added after Released (existing values unchanged)');

  const t = read('packages', 'contracts', 'test', 'EscrowTypes.t.sol');
  assert.match(t, /import\s*\{[^}]*\bTest\b[^}]*\}\s*from\s*"forge-std\/Test\.sol"\s*;/);
  assert.match(t, /\bRefunded\b/, 'EscrowTypes.t.sol couvre le statut Refunded');
});

test('Solidity tests import forge-std through the remapping, never by a lib/ path', () => {
  const dir = rel('packages', 'contracts', 'test');
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = path.join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.sol')) files.push(p);
    }
  };
  walk(dir);
  assert.ok(files.length > 0, 'no .sol test file');
  let usesForgeStd = 0;
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /from\s*"[^"]*lib\/forge-std/, `${path.relative(ROOT, f)} : import par chemin lib/ interdit`);
    if (/from\s*"forge-std\//.test(s)) usesForgeStd++;
  }
  assert.ok(usesForgeStd > 0, 'au moins un test importe forge-std');
});

test('reusable forge-std template', () => {
  const tmpl = read('packages', 'contracts', 'templates', 'EscrowTypes.forge-std.t.sol.tmpl');
  assert.match(tmpl, /forge-std\/Test\.sol/);
  assert.match(tmpl, /__NAME__/);
});

test('setup-forge-std: diagnostics only, no install and no network call', () => {
  const file = rel('scripts', 'setup-forge-std.mjs');
  const src = readFileSync(file, 'utf8');
  assert.doesNotMatch(src, /\bfetch\s*\(/, 'no fetch');
  assert.doesNotMatch(src, /['"](node:)?(https?|net|tls|dgram)['"]/, 'no network module');
  assert.doesNotMatch(src, /(exec|spawn|execFile)(Sync)?\s*\(\s*['"`](forge|git|npm|npx|curl|wget)\b/, 'no install command run');

  const forgeStd = rel('lib', 'forge-std');
  const snapshot = () => (existsSync(forgeStd) ? readdirSync(forgeStd).sort().join('\n') : null);
  const before = snapshot();
  const r = spawnSync(process.execPath, [file], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.error, undefined, String(r.error));
  assert.equal(r.signal, null);
  assert.ok(r.status === 0 || r.status === 1, `code de sortie inattendu : ${r.status}\n${r.stderr}`);
  if (existsSync(rel('lib', 'forge-std', 'src', 'Test.sol'))) {
    assert.equal(r.status, 0, `forge-std present: diagnostics expected OK\n${r.stdout}\n${r.stderr}`);
  }
  assert.equal(snapshot(), before, 'lib/forge-std unchanged by the diagnostics');
});

test('no hardhat.config.* and no package.json referencing hardhat or @nomicfoundation', () => {
  const skipAtRoot = new Set(['.git', 'node_modules', 'lib', 'out', 'artifacts', 'cache']);
  const hardhatConfigs = [];
  const pkgs = [];
  const walk = (d, depth) => {
    for (const e of readdirSync(d)) {
      if (e === 'node_modules' || e === '.git') continue;
      if (depth === 0 && skipAtRoot.has(e)) continue;
      const p = path.join(d, e);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p, depth + 1);
      else {
        if (/^hardhat\.config\./.test(e)) hardhatConfigs.push(path.relative(ROOT, p));
        if (e === 'package.json') pkgs.push(p);
      }
    }
  };
  walk(ROOT, 0);
  assert.deepEqual(hardhatConfigs, []);
  assert.ok(pkgs.length >= 6, 'root package.json and workspaces found');
  for (const p of pkgs) {
    const s = readFileSync(p, 'utf8');
    assert.doesNotMatch(s, /hardhat/i, `${path.relative(ROOT, p)} references hardhat`);
    assert.doesNotMatch(s, /@nomicfoundation\//, `${path.relative(ROOT, p)} references @nomicfoundation`);
  }
});

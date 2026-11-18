// Amounts in the token of the testnet escrows, symbol and decimals read only from
// config/token.json, itself checked against deployments/testnet.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatTokenAmount, readToken, tokenOptions } from '../apps/web/src/logic/token-amount.js';
import { formatPlanAmount } from '../apps/web/src/logic/plan.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (...p) => JSON.parse(readFileSync(join(ROOT, ...p), 'utf8'));
const TOKEN = readJson('config', 'token.json');
const DEPLOYMENT = readJson('deployments', 'testnet.json');

/** Value of 'deployments/testnet.json#a.b.c' in the parsed deployment, or undefined. */
function resolveRef(ref) {
  const [file, path] = String(ref).split('#');
  assert.equal(file, 'deployments/testnet.json', `${ref}: points to deployments/testnet.json`);
  return path.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), DEPLOYMENT);
}
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('config/token.json points to a real field of deployments/testnet.json and agrees with it', () => {
  assert.equal(TOKEN.deployment, 'deployments/testnet.json');
  assert.equal(TOKEN.network, DEPLOYMENT.subgraph.network, 'network of the deployment');
  const address = resolveRef(TOKEN.source);
  assert.equal(typeof address, 'string', `${TOKEN.source}: field present`);
  assert.match(address, /^0x[0-9a-fA-F]{40}$/, 'the token field is an address');
  // The symbol is the name of the token field of the deployment (usdc → USDC).
  const field = TOKEN.source.split('#')[1].split('.').at(-1);
  assert.equal(TOKEN.symbol, field.toUpperCase());
  assert.deepEqual(readToken(), { symbol: TOKEN.symbol, decimals: TOKEN.decimals });
});

/** Declaration '<VAR> … in <SYMBOL> base units (<N> decimals), default <raw> (<human> <SYMBOL>)' of a deploy script. */
function scriptDeclaration(ref) {
  const [file, variable] = ref.split('#');
  assert.match(file, /^scripts\/[\w-]+\.sh$/, `${ref}: a script of the deployment`);
  const src = readFileSync(join(ROOT, file), 'utf8');
  const line = src.split('\n').find((l) => new RegExp(`^#\\s+${variable}\\s`).test(l));
  assert.ok(line, `${ref}: declaration line present`);
  const m = line.match(/in (\w+) base units \((\d+) decimals\), default (\d+) \(([\d.]+) (\w+)\)/);
  assert.ok(m, `${ref}: declares symbol, decimals and a default amount`);
  const assigned = src.match(new RegExp(`^\\w+="\\$\\{${variable}:-(\\d+)\\}"`, 'm'));
  assert.ok(assigned, `${ref}: default assigned in the script`);
  assert.equal(assigned[1], m[3], `${ref}: comment and code agree on the default`);
  return { symbol: m[1], decimals: Number(m[2]), raw: m[3], human: m[4], humanSymbol: m[5] };
}

test('the decimals are those declared by the deployment scripts and recorded in deployments/testnet.json', () => {
  assert.ok(Array.isArray(TOKEN.decimalsDeclaredBy) && TOKEN.decimalsDeclaredBy.length >= 1);
  for (const ref of TOKEN.decimalsDeclaredBy) {
    const d = scriptDeclaration(ref);
    assert.equal(d.symbol, TOKEN.symbol, `${ref}: symbol`);
    assert.equal(d.humanSymbol, TOKEN.symbol, `${ref}: symbol of the human amount`);
    assert.equal(d.decimals, TOKEN.decimals, `${ref}: decimals`);
    // The script's own example: default raw amount ↔ human amount, with these decimals.
    assert.equal(formatTokenAmount(d.raw), `${d.human} test ${TOKEN.symbol}`, `${ref}: default amount`);
  }
  // Recorded by scripts/proof-run.sh: amountUsdc = PROOF_AMOUNT / 10^decimals (default PROOF_AMOUNT locked).
  const [proofRef, budgetRef] = TOKEN.decimalsRecordedIn;
  const proofRun = scriptDeclaration('scripts/proof-run.sh#PROOF_AMOUNT');
  const recorded = resolveRef(proofRef);
  assert.equal(typeof recorded, 'string', `${proofRef}: present`);
  assert.equal(formatTokenAmount(proofRun.raw), `${recorded} test ${TOKEN.symbol}`, `${proofRef}: recorded human amount`);
  // P1 budget (scripts/live-scenarios.sh POOL_BUDGET, '1 USDC'), sum of its stages.
  const budget = resolveRef(budgetRef);
  assert.match(String(budget), /^\d+$/, `${budgetRef}: raw amount present`);
  const pool = readFileSync(join(ROOT, 'scripts', 'live-scenarios.sh'), 'utf8').match(/POOL_BUDGET .*default (\d+) \(([\d.]+) (\w+)\)/);
  assert.ok(pool, 'POOL_BUDGET declaration');
  assert.equal(pool[1], String(budget));
  assert.equal(formatTokenAmount(budget), `${pool[2]} test ${pool[3]}`);
  const stages = DEPLOYMENT.liveScenarios.P1.stages;
  assert.equal(stages.reduce((s, x) => s + BigInt(x.amount), 0n), BigInt(budget), 'stages add up to the budget');
  // Owner decision of 15/11.
  assert.match(TOKEN.ownerDecision, /850000 base units read 0\.85 USDC/);
  assert.equal(formatTokenAmount('850000'), '0.85 test USDC');
});

test('the on-chain confirmation stays an explicit owner step (runbook), never claimed by the code', () => {
  assert.ok(['pending-owner', 'confirmed'].includes(TOKEN.onChainCheck.status));
  const runbook = readFileSync(join(ROOT, 'docs', 'RUNBOOK.md'), 'utf8');
  assert.match(runbook, /### Token decimals \(on-chain check, maintainer\)/);
  assert.match(runbook, /cast call "\$USDC_ADDRESS" "decimals\(\)\(uint8\)" --rpc-url "\$SEPOLIA_RPC_URL"/);
  assert.match(runbook, /cast call "\$USDC_ADDRESS" "symbol\(\)\(string\)"/);
});

test('the token module loads config/token.json with the JSON import attribute (node --test and Vite)', () => {
  const code = readFileSync(join(ROOT, 'apps', 'web', 'src', 'logic', 'token-amount.js'), 'utf8');
  assert.match(code, /^import TOKEN_FILE from '\.\.\/\.\.\/\.\.\/\.\.\/config\/token\.json' with \{ type: 'json' \};$/m);
  // Node ≥ 20.10 / 22 understand `with { type: 'json' }`; the module is loaded above (readToken reads the real file).
  assert.equal(readToken()?.decimals, TOKEN.decimals);
});

test('a divergence or a missing field is detected (readToken refuses a malformed token)', () => {
  assert.equal(readToken(null), null);
  assert.equal(readToken({ symbol: 'USDC' }), null, 'decimals missing');
  assert.equal(readToken({ decimals: TOKEN.decimals }), null, 'symbol missing');
  assert.equal(readToken({ symbol: 'USDC', decimals: -1 }), null);
  assert.equal(readToken({ symbol: 'not a symbol!', decimals: 2 }), null);
  assert.equal(resolveRef('deployments/testnet.json#nope.missing'), undefined);
});

test('formatTokenAmount — 850000 → 0.85 test USDC, BigInt, no trailing zeros, fallback without token', () => {
  assert.equal(formatTokenAmount('850000'), '0.85 test USDC');
  assert.equal(formatTokenAmount(850000n), '0.85 test USDC');
  assert.equal(formatTokenAmount('1000000'), '1 test USDC');
  assert.equal(formatTokenAmount('150000'), '0.15 test USDC');
  assert.equal(formatTokenAmount('123456789012345678901234567890'), '123,456,789,012,345,678,901,234.56789 test USDC', 'no float rounding');
  assert.equal(formatTokenAmount('5', { symbol: 'TKN', decimals: 0 }), '5 test TKN');
  assert.equal(formatTokenAmount('850000', null), '850000 base units (token decimals not indexed)', 'fallback only without token');
  assert.equal(formatTokenAmount('abc'), '—');
  assert.equal(formatPlanAmount(850000n, { live: true, ...tokenOptions() }), '0.85 test USDC');
});

test('every P1 stage amount of deployments/testnet.json formats without "base units"', () => {
  const stages = DEPLOYMENT.liveScenarios.P1.stages;
  assert.equal(stages.length, 5);
  for (const s of stages) {
    const label = formatTokenAmount(s.amount);
    assert.doesNotMatch(label, /base units/, s.stage);
    assert.match(label, /^\d+(\.\d+)? test USDC$/, s.stage);
  }
  assert.deepEqual(stages.map((s) => formatTokenAmount(s.amount)), ['0.3 test USDC', '0.2 test USDC', '0.25 test USDC', '0.15 test USDC', '0.1 test USDC']);
});

test('"base units" only on the no-token fallback path; no decimals hard-coded in the token and plan code', () => {
  const src = join(ROOT, 'apps', 'web', 'src');
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|jsx)$/.test(name)) files.push(p);
    }
  };
  walk(src);
  for (const f of files) {
    const code = stripComments(readFileSync(f, 'utf8'));
    if (!/base units/.test(code)) continue;
    assert.ok(f.endsWith(join('copy', 'en.js')), `${f}: "base units" outside the fallback copy`);
    const lines = code.split('\n').filter((l) => /base units/.test(l));
    assert.deepEqual(lines.map((l) => l.trim().split(':')[0]), ["'field.amount.raw'"], 'only the fallback key');
  }
  // Every .js/.jsx file of apps/web/src (recursive), not a hand-picked list.
  assert.ok(files.length > 50, 'the whole app source is scanned');
  // Single exception: the Simulate demo data (logic/demo-data.js) mirrors the local test token of the contracts'
  // suite (packages/contracts/test/mocks/MockUSDC.sol), never the testnet token; checked against that file here.
  const mock = readFileSync(join(ROOT, 'packages', 'contracts', 'test', 'mocks', 'MockUSDC.sol'), 'utf8');
  const mockDecimals = Number(mock.match(/uint8 public constant decimals = (\d+);/)[1]);
  for (const f of files) {
    let code = stripComments(readFileSync(f, 'utf8'));
    const name = f.slice(src.length + 1);
    if (name === join('logic', 'demo-data.js')) {
      const m = [...code.matchAll(/decimals\s*:\s*(\d+)/g)];
      assert.equal(m.length, 1, 'demo-data.js: one Simulate token');
      assert.equal(Number(m[0][1]), mockDecimals, 'demo-data.js: decimals of MockUSDC.sol (Simulate only)');
      code = code.replace(/decimals\s*:\s*\d+/, '');
    }
    assert.doesNotMatch(code, /decimals\s*[:=]\s*\d/, `${name}: decimals hard-coded`);
    assert.doesNotMatch(code, /0x[0-9a-fA-F]{40}/, `${name}: address`);
  }
  // Token amount code: neither a scale nor the symbol written by hand.
  for (const f of files.filter((p) => /(token-amount|plan|live-scenarios)\.js$|(Plan\w*|BudgetVault|HomeHero)\.jsx$/.test(p))) {
    const code = stripComments(readFileSync(f, 'utf8'));
    const name = f.slice(src.length + 1);
    assert.doesNotMatch(code, /\b10n?\s*\*\*\s*\d+n?\b|\b1e6\b|\b1_?000_?000n?\b/, `${name}: scale hard-coded`);
    assert.doesNotMatch(code, /['"`]USDC['"`]/, `${name}: symbol hard-coded`);
  }
  assert.match(readFileSync(join(src, 'logic', 'token-amount.js'), 'utf8'), /config\/token\.json/);
});

test('with the token known, every amount the plan components render (Real run) has no "base units"', () => {
  // The components render formatPlanAmount(value, { live: true, ...tokenOptions() }) (PlanSummary, BudgetVault,
  // PlanStepCard; the home hero shows no amount): same call here on every P1 stage amount, the totals and the vault.
  const stages = DEPLOYMENT.liveScenarios.P1.stages.map((s) => BigInt(s.amount));
  const paid = DEPLOYMENT.liveScenarios.P1.stages.filter((s) => s.outcome === 'RELEASED').reduce((a, s) => a + BigInt(s.amount), 0n);
  const values = [...stages, paid, stages.reduce((a, b) => a + b, 0n), 0n];
  for (const v of values) {
    const label = formatPlanAmount(v, { live: true, ...tokenOptions() });
    assert.doesNotMatch(label, /base units/, String(v));
    assert.match(label, /^\d+(\.\d+)? test USDC$/);
  }
  assert.equal(formatPlanAmount(paid, { live: true, ...tokenOptions() }), '0.85 test USDC', 'paid to the trades in P1');
  assert.doesNotMatch(readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'HomeHero.jsx'), 'utf8'), /formatPlanAmount|USDC/, 'no amount in the hero');
  for (const c of ['PlanSummary.jsx', 'BudgetVault.jsx', 'PlanStepCard.jsx']) {
    const code = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', c), 'utf8');
    assert.match(code, /formatPlanAmount\([^)]*tokenOptions\(\)|\.\.\.token \}/, `${c}: amounts rendered with the token`);
    assert.doesNotMatch(code, /field\.amount\.raw/, `${c}: never the raw fallback directly`);
  }
});

// Static checks of the Reactive bridge: signatures derived from the frozen ABIs, Omni guard, runbook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const REACTIVE_SRC = 'packages/contracts/src/reactive/OmniEscrowReactive.sol';
const REACTIVE_DIR = 'packages/contracts/src/reactive';
const DEPLOY_SCRIPT = 'packages/contracts/script/DeployReactive.s.sol';
const MOCK_SYSTEM = 'packages/contracts/test/mocks/MockSystemContract.sol';

function signatureOf(abiRel, type, name) {
  const abi = JSON.parse(read(abiRel));
  const entries = abi.filter((e) => e.type === type && e.name === name);
  assert.equal(entries.length, 1, `${type} ${name} unique in ${abiRel}`);
  return `${name}(${entries[0].inputs.map((i) => i.type).join(',')})`;
}

function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '"' || c === "'") {
      const q = c;
      out += c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\' && i + 1 < n) {
          out += src[i];
          i++;
        }
        out += src[i];
        i++;
      }
      if (i < n) out += src[i];
      i++;
      continue;
    }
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
    out += c;
    i++;
  }
  return out;
}

function solFilesUnder(rel) {
  const abs = join(ROOT, rel);
  const found = [];
  for (const name of readdirSync(abs)) {
    const childRel = `${rel}/${name}`;
    const st = statSync(join(ROOT, childRel));
    if (st.isDirectory()) found.push(...solFilesUnder(childRel));
    else if (name.endsWith('.sol')) found.push(childRel);
  }
  return found;
}

const FORBIDDEN = [
  ['emit Callback', /\bemit\s+Callback\b/],
  ['event Callback', /\bevent\s+Callback\b/],
  ['legacy system address 0x…fffFfF', /0x[0-9a-f]*ffffff(?![0-9a-f])/i],
  ['vmOnly', /\bvmOnly\b/],
  ['detectVm', /detectVm/i],
  ['vm variable', /\bbool\s+(?:(?:internal|private|public|immutable|constant)\s+)*vm\b/],
  ['vm assignment', /(?<![.\w])vm\s*=(?!=)/],
  ['vm negation', /!\s*vm\b(?!\s*\.)/],
  ['vm condition', /\(\s*vm\s*\)/],
  ['library redeclaration', /\b(?:interface|contract|library)\s+(?:ISystemContract|AbstractReactive|IReactive|AbstractPayer|IPayer)\b/],
  ['LogRecord redeclaration', /\bstruct\s+(?:LogRecord|CallbackConfiguration_V_1_0)\b/],
];

const PRIVATE_KEY = /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/;

test('signatures derived from the frozen ABIs present in the reactive contract', () => {
  const eventSig = signatureOf('packages/contracts/abi/ProofVerifier.json', 'event', 'MilestoneVerified');
  const callbackSig = signatureOf('packages/contracts/abi/DAOEscrow.json', 'function', 'releaseFunds');
  assert.equal(eventSig, 'MilestoneVerified(uint256,bytes32,address,address)');
  assert.equal(callbackSig, 'releaseFunds(address,uint256,bytes32)');
  const code = stripComments(read(REACTIVE_SRC));
  assert.ok(code.includes(`"${eventSig}"`), `${eventSig} expected in ${REACTIVE_SRC}`);
  assert.ok(code.includes(`"${callbackSig}"`), `${callbackSig} expected in ${REACTIVE_SRC}`);
});

test('reactive contract: Omni library imported, inheritance, requestCallbackV_1_0, pragma', () => {
  const code = stripComments(read(REACTIVE_SRC));
  assert.match(code, /@reactive\/src\/base\/AbstractReactive\.sol/);
  assert.match(code, /@reactive\/src\/interfaces\/ISystemContract\.sol/);
  assert.match(code, /contract\s+OmniEscrowReactive\s+is\s+[^{]*\bAbstractReactive\b/);
  assert.match(code, /requestCallbackV_1_0/);
  assert.match(code, /\bonlySystem\b/);
  assert.match(code, /pragma\s+solidity\s+\^0\.8\.29\s*;/);
});

test('Omni guard on src/reactive and DeployReactive.s.sol', () => {
  const files = [...solFilesUnder(REACTIVE_DIR), DEPLOY_SCRIPT];
  assert.ok(files.length >= 2);
  for (const rel of files) {
    const raw = read(rel);
    // Only documented exception: the official emitter of CRON events (Reactive docs, "Subscribing To CRON
    // Events") is the legacy system contract 0x…fffFfF. It is allowed ONLY under this constant name.
    const code = stripComments(raw).replace(
      /address\s+public\s+constant\s+CRON_EMITTER\s*=\s*0x0{34}fffFfF\s*;/,
      'address public constant CRON_EMITTER = CRON;',
    );
    for (const [label, re] of FORBIDDEN) {
      assert.doesNotMatch(code, re, `${rel}: forbidden pattern "${label}"`);
    }
    assert.doesNotMatch(raw, PRIVATE_KEY, `${rel}: 64-character hex value (private key?)`);
  }
});

test('the script reads all its variables through vm.env*, without a key', () => {
  const code = stripComments(read(DEPLOY_SCRIPT));
  for (const name of [
    'ORIGIN_CHAIN_ID',
    'DESTINATION_CHAIN_ID',
    'PROOF_VERIFIER_ADDR',
    'ESCROW_ADDR',
    'CALLBACK_GAS_LIMIT',
    'REACTIVE_FUNDING_WEI',
  ]) {
    assert.ok(code.includes(`"${name}"`), `variable ${name} read by the script`);
  }
  assert.match(code, /vm\.envOr/);
  assert.match(code, /vm\.startBroadcast\(\)/);
  assert.doesNotMatch(code, /PRIVATE_KEY/);
});

test('system contract mock: types imported from the library, no redeclaration', () => {
  assert.ok(existsSync(join(ROOT, MOCK_SYSTEM)));
  const code = stripComments(read(MOCK_SYSTEM));
  assert.match(code, /@reactive\/src\/interfaces\/ISystemContract\.sol/);
  assert.match(code, /ISystemContract\.CallbackConfiguration_V_1_0/);
  assert.doesNotMatch(code, /\bstruct\s+(?:LogRecord|CallbackConfiguration_V_1_0)\b/);
  assert.doesNotMatch(code, /\binterface\s+ISystemContract\b/);
});

test('runbook live loop: commands in the required order, values passed through variables', () => {
  const rb = read('docs/RUNBOOK.md');
  // The level-2 section that holds the whole live loop (whatever its title).
  const section = rb.split(/^## /m).find((s) => s.includes('cast compute-address') && s.includes('DeployReactive.s.sol:DeployReactive'));
  assert.ok(section, 'live loop section present');
  // Step markers are commands, not prose: predict, deploy Sepolia, deploy Lasna, fund, prove, read the logs.
  const steps = [
    'cast compute-address',
    'forge script packages/contracts/script/Deploy.s.sol',
    'forge script packages/contracts/script/DeployReactive.s.sol',
    '"depositTo(address)"',
    'submitProof(uint256,bytes32,bytes)',
    'cast logs',
  ];
  const at = [];
  for (const marker of steps) {
    const idx = section.indexOf(marker, (at.at(-1) ?? -1) + 1);
    assert.ok(idx > (at.at(-1) ?? -1), `step "${marker}" present and in order`);
    at.push(idx);
  }
  const between = (i) => section.slice(at[i], at[i + 1]);
  assert.match(between(0), /cast compute-address[^\n]*--nonce/);
  assert.match(between(0), /REACTIVE_CONTRACT/);
  assert.match(between(2), /DeployReactive\.s\.sol/);
  const funding = section.slice(at[2], at[4]); // from the Lasna deployment to the proof
  assert.match(funding, /depositTo\(address\)"\s+"\$ESCROW_ADDR"/);
  assert.match(funding, /CALLBACK_PROXY_ADDR/);
  assert.match(funding, /coverDebt\(\)/);
  assert.match(funding, /\$LASNA_RPC_URL/);
  // The three transactions to record: origin (MilestoneVerified), reactive (Lasna explorer), callback (FundsReleased).
  const hashes = section.slice(at[4]);
  assert.match(hashes, /MilestoneVerified/);
  assert.match(hashes, /\$LASNA_EXPLORER/);
  assert.match(hashes, /FundsReleased/);
  assert.doesNotMatch(rb, PRIVATE_KEY);
});

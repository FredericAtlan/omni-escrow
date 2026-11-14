// Reactive bridge validation: cross-checks between the frozen ABI,
// the Omni reactive contract, config/sponsors.json and docs/RUNBOOK.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function loadAbiEntries() {
  const dir = join(ROOT, 'packages/contracts/abi');
  const entries = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.abi) ? parsed.abi : [];
    for (const e of list) entries.push({ file: name, ...e });
  }
  return entries;
}

function canonical(entry) {
  return `${entry.name}(${(entry.inputs || []).map((i) => i.type).join(',')})`;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function sponsorKeys() {
  const json = JSON.parse(read('config/sponsors.json'));
  return json.sponsors.flatMap((s) => s.keys.map((k) => ({ sponsor: s.id, ...k })));
}

test('MilestoneVerified is read from the frozen ABI (types and indexing)', () => {
  const events = loadAbiEntries().filter((e) => e.type === 'event' && e.name === 'MilestoneVerified');
  assert.equal(events.length, 1, 'a single MilestoneVerified event in the frozen ABI');
  const ev = events[0];
  assert.equal(ev.file, 'ProofVerifier.json');
  assert.equal(canonical(ev), 'MilestoneVerified(uint256,bytes32,address,address)');
  assert.deepEqual(ev.inputs.map((i) => Boolean(i.indexed)), [true, true, true, false],
    'escrowId -> topic1, proofHash -> topic2, signer -> topic3, submitter in data');
});

test('releaseFunds is read from the frozen ABI (rvmId as first argument)', () => {
  const fns = loadAbiEntries().filter((e) => e.type === 'function' && e.name === 'releaseFunds');
  assert.equal(fns.length, 1, 'a single releaseFunds function in the frozen ABI');
  assert.equal(fns[0].file, 'DAOEscrow.json');
  assert.equal(canonical(fns[0]), 'releaseFunds(address,uint256,bytes32)');
});

test('the reactive contract uses exactly the signatures of the frozen ABI', () => {
  const rel = 'packages/contracts/src/reactive/OmniEscrowReactive.sol';
  assert.ok(existsSync(join(ROOT, rel)), `${rel} present`);
  const src = stripComments(read(rel)).replace(/\s+/g, '');
  const abi = loadAbiEntries();
  const ev = abi.find((e) => e.type === 'event' && e.name === 'MilestoneVerified');
  const fn = abi.find((e) => e.type === 'function' && e.name === 'releaseFunds');
  assert.ok(src.includes(`"${canonical(ev)}"`), 'topic0 computed from the frozen ABI signature');
  assert.ok(src.includes(`"${canonical(fn)}"`), 'payload encoded from the frozen ABI signature');
  assert.ok(src.includes('requestCallbackV_1_0'), 'Omni callback requested through requestCallbackV_1_0');
});

test('live loop variables declared exactly once in config/sponsors.json', () => {
  const keys = sponsorKeys();
  const names = keys.map((k) => k.env);
  assert.equal(new Set(names).size, names.length, 'no variable declared twice');
  for (const v of [
    'SEPOLIA_RPC_URL', 'LASNA_RPC_URL', 'CALLBACK_PROXY_ADDR', 'ORIGIN_CHAIN_ID',
    'DESTINATION_CHAIN_ID', 'ESCROW_ADDR', 'REACTIVE_CONTRACT', 'CALLBACK_GAS_LIMIT',
    'LASNA_SYSTEM_CONTRACT',
  ]) {
    assert.ok(names.includes(v), `${v} declared`);
  }
});

test('public default values documented in sponsors.json', () => {
  const byName = Object.fromEntries(sponsorKeys().map((k) => [k.env, k]));
  assert.match(byName.CALLBACK_PROXY_ADDR.description, /0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4/);
  assert.match(byName.LASNA_RPC_URL.description, /https:\/\/lasna-rpc\.rnk\.dev\//);
  assert.match(byName.LASNA_SYSTEM_CONTRACT.description, /0x8888888888888888888888888888888888888888/);
  assert.match(byName.ORIGIN_CHAIN_ID.description, /11155111/);
  assert.match(byName.DESTINATION_CHAIN_ID.description, /11155111/);
  assert.match(byName.CALLBACK_GAS_LIMIT.description, /\b1000000\b/);
  assert.match(byName.CALLBACK_GAS_LIMIT.description, /minimum 100000\b/);
});

test('every private key is owned by the maintainer', () => {
  const privates = sponsorKeys().filter((k) => /PRIVATE_KEY|MNEMONIC/.test(k.env));
  assert.ok(privates.length > 0);
  for (const k of privates) assert.equal(k.owner, 'maintainer', `${k.env} held by the maintainer`);
});

test('the live loop runbook funds both sides and names both networks', () => {
  const rb = read('docs/RUNBOOK.md');
  const start = rb.indexOf('## Live loop');
  assert.ok(start >= 0, 'live loop section present');
  const loop = rb.slice(start);
  assert.match(loop, /11155111/);
  assert.match(loop, /5318007/);
  assert.match(loop, /cast send "\$\{CALLBACK_PROXY_ADDR[^"]*\}" "depositTo\(address\)" "\$ESCROW_ADDR"/,
    'Sepolia: depositTo of the Callback Proxy for the escrow');
  assert.match(loop, /cast send "\$LASNA_SYSTEM_CONTRACT" "depositTo\(address\)" "\$REACTIVE_CONTRACT"/,
    'Lasna: depositTo of the system contract for the reactive contract');
  assert.match(loop, /cast send "\$REACTIVE_CONTRACT" "coverDebt\(\)"/,
    'Lasna: direct transfer then coverDebt()');
});

test('the runbook contains no plaintext key or signature', () => {
  const rb = read('docs/RUNBOOK.md');
  assert.doesNotMatch(rb, /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/, 'no 64-character hex value');
  assert.doesNotMatch(rb, /--private-key\s+0x/, 'no key passed in plaintext');
  assert.doesNotMatch(rb, /--mnemonic\s+["']?[a-z]+ [a-z]+/, 'no plaintext mnemonic');
});

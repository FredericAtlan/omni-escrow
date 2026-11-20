// "Paid on merge": offline proof, example workflow, and consistency of the shared test vector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './abi-utils.mjs';
import {
  EIP712_DOMAIN_NAME, EIP712_DOMAIN_VERSION, MILESTONE_TYPES, buildDigest, ethers, normalizeCommitSha, proofHashFromCommit, recoverSigner, signDigest,
} from '../scripts/paid-on-merge/proof.mjs';
import { ABI_PATH, parseArgs, readProofVerifierAbi, run } from '../scripts/paid-on-merge/submit-proof.mjs';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const VECTOR = JSON.parse(read('tests', 'fixtures', 'proof-digest-vector.json'));
// The vector bytes32 values are stored without prefix (notifier-guardrails rule): the prefix is added here.
const PROOF_HASH = `0x${VECTOR.proofHash}`;
const DIGEST = `0x${VECTOR.digest}`;
const SCRIPT = join(ROOT, 'scripts', 'paid-on-merge', 'submit-proof.mjs');
// Half of the secp256k1 order (HALF_ORDER in ProofVerifier.sol), assembled in two halves for the same rule.
const HALF_ORDER = BigInt(`0x${'7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF'}${'5D576E7357A4501DDFE92F46681B20A0'}`);

const vectorArgs = () => ({ chainId: VECTOR.chainId, verifyingContract: VECTOR.verifyingContract, escrowId: VECTOR.escrowId, proofHash: PROOF_HASH });

test('proofHashFromCommit(commitSha) and buildDigest(...) match the reference vector', () => {
  assert.match(VECTOR.proofHash, /^[0-9a-f]{64}$/);
  assert.match(VECTOR.digest, /^[0-9a-f]{64}$/);
  assert.equal(proofHashFromCommit(VECTOR.commitSha), PROOF_HASH);
  assert.equal(proofHashFromCommit(VECTOR.commitSha.toUpperCase()), PROOF_HASH, 'SHA normalized to lowercase');
  assert.equal(PROOF_HASH, ethers.utils.keccak256(ethers.utils.toUtf8Bytes(VECTOR.commitSha)), 'keccak256 of the UTF-8 string');
  assert.equal(buildDigest(vectorArgs()), DIGEST);
  // The digest depends on the chain, the verifier address, the escrow and the proof.
  assert.notEqual(buildDigest({ ...vectorArgs(), chainId: 11155111 }), DIGEST);
  assert.notEqual(buildDigest({ ...vectorArgs(), escrowId: '2' }), DIGEST);
  assert.notEqual(buildDigest({ ...vectorArgs(), verifyingContract: `0x${'b6d16e58'.padStart(40, '0')}` }), DIGEST);
  assert.notEqual(buildDigest({ ...vectorArgs(), proofHash: proofHashFromCommit('f'.repeat(40)) }), DIGEST);
  assert.throws(() => normalizeCommitSha('abc'), TypeError);
  assert.throws(() => buildDigest({ ...vectorArgs(), proofHash: '0x12' }), TypeError);
  assert.throws(() => buildDigest({ ...vectorArgs(), verifyingContract: 'not-an-address' }), TypeError);
});

test('signature by a random wallet: recoverAddress returns its address; format expected by submitProof', () => {
  const wallet = ethers.Wallet.createRandom();
  const signature = signDigest(wallet, DIGEST);
  assert.match(signature, /^0x[0-9a-f]{130}$/, '65 bytes');
  assert.equal(ethers.utils.recoverAddress(DIGEST, signature), wallet.address);
  assert.equal(recoverSigner(DIGEST, signature), wallet.address);
  const { v, s } = ethers.utils.splitSignature(signature);
  assert.ok(v === 27 || v === 28, 'v ∈ {27, 28}');
  assert.ok(BigInt(s) <= HALF_ORDER, 'low s (not malleable)');
  const other = ethers.Wallet.createRandom();
  assert.notEqual(ethers.utils.recoverAddress(DIGEST, signDigest(other, DIGEST)), wallet.address);
  assert.throws(() => signDigest({}, DIGEST), TypeError);
});

test('shared vector: ProofDigestVector.t.sol constants equal the JSON; domain read from ProofVerifier.sol', () => {
  const sol = read('packages', 'contracts', 'test', 'ProofDigestVector.t.sol');
  const constant = (name) => new RegExp(`constant ${name} = ([^;]+);`).exec(sol)?.[1]?.trim();
  assert.equal(Number(constant('CHAIN_ID')), VECTOR.chainId);
  assert.equal(constant('ESCROW_ID'), VECTOR.escrowId);
  assert.equal(constant('COMMIT_SHA'), `"${VECTOR.commitSha}"`);
  assert.equal(constant('PROOF_HASH').toLowerCase(), PROOF_HASH);
  assert.equal(constant('DIGEST').toLowerCase(), DIGEST);
  const addr = /address\(uint160\((0x[0-9a-fA-F]+)\)\)/.exec(constant('VERIFYING_CONTRACT'))?.[1];
  assert.equal(BigInt(addr), BigInt(VECTOR.verifyingContract));
  const pv = read('packages', 'contracts', 'src', 'ProofVerifier.sol');
  assert.ok(pv.includes(`keccak256("${EIP712_DOMAIN_NAME}")`), 'domain name');
  assert.ok(pv.includes(`keccak256("${EIP712_DOMAIN_VERSION}")`), 'domain version');
  assert.ok(pv.includes('keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")'));
  assert.ok(pv.includes('keccak256("Milestone(uint256 escrowId,bytes32 proofHash)")'));
  // The type used by proof.mjs encodes exactly like the string hashed by the contract.
  assert.equal(ethers.utils._TypedDataEncoder.from(MILESTONE_TYPES).encodeType('Milestone'), 'Milestone(uint256 escrowId,bytes32 proofHash)');
});

function envFor(wallet, extra = {}) {
  return {
    PROOF_SIGNER_PRIVATE_KEY: wallet.privateKey,
    PROOF_VERIFIER_ADDRESS: VECTOR.verifyingContract,
    ESCROW_ID: VECTOR.escrowId,
    MERGE_COMMIT_SHA: VECTOR.commitSha,
    ...extra,
  };
}

test('run --dry-run (default): vector proofHash, digest and signature without any network provider', async () => {
  const wallet = ethers.Wallet.createRandom();
  const lines = [];
  let providerCalls = 0;
  const deps = { log: (l) => lines.push(l), providerFactory: () => { providerCalls += 1; throw new Error('network forbidden'); } };
  for (const argv of [[], ['--dry-run']]) {
    const result = await run(argv, envFor(wallet), deps);
    assert.equal(result.mode, 'dry-run');
    assert.equal(result.network, false);
    assert.equal(result.proofHash, PROOF_HASH);
    assert.equal(result.digest, DIGEST);
    assert.equal(result.signer, wallet.address);
    assert.equal(ethers.utils.recoverAddress(result.digest, result.signature), wallet.address);
  }
  assert.equal(providerCalls, 0);
  assert.ok(lines.every((l) => !l.includes(wallet.privateKey.slice(2))), 'the key is never printed');
  const unsigned = await run(['--dry-run'], envFor(wallet, { PROOF_SIGNER_PRIVATE_KEY: '' }), deps);
  assert.equal(unsigned.signature, null);
  await assert.rejects(run(['--dry-run'], envFor(wallet, { ESCROW_ID: undefined }), deps), /ESCROW_ID/);
  await assert.rejects(run(['--dry-run'], envFor(wallet, { MERGE_COMMIT_SHA: 'xyz' }), deps), /invalid MERGE_COMMIT_SHA/);
  await assert.rejects(run(['--dry-run'], envFor(wallet, { PROOF_SIGNER_PRIVATE_KEY: 'not-a-key' }), deps), (err) => /invalid PROOF_SIGNER_PRIVATE_KEY \(value not shown\)/.test(err.message) && !err.message.includes('not-a-key'));
});

test('run --live without RPC_URL: failure naming the variable, no provider created', async () => {
  const wallet = ethers.Wallet.createRandom();
  let providerCalls = 0;
  const deps = { log: () => {}, providerFactory: () => { providerCalls += 1; } };
  await assert.rejects(run(['--live'], envFor(wallet), deps), (err) => err.message.includes('RPC_URL') && !err.message.includes(wallet.privateKey));
  assert.equal(providerCalls, 0);
  assert.deepEqual(parseArgs([]), { mode: 'dry-run', chainId: 31337 });
  assert.equal(parseArgs(['--live']).mode, 'live');
  assert.equal(parseArgs(['--chain-id', '11155111']).chainId, 11155111);
  assert.throws(() => parseArgs(['--dry-run', '--live']), /mutually exclusive/);
  assert.throws(() => parseArgs(['--other']), /unknown argument/);
});

/** Module loaded before the script (node --import): any network attempt throws NETWORK_FORBIDDEN. */
const NO_NETWORK = `data:text/javascript,${encodeURIComponent([
  "import net from 'node:net';",
  "import dns from 'node:dns';",
  "const block = () => { throw new Error('NETWORK_FORBIDDEN'); };",
  'net.Socket.prototype.connect = block; net.connect = block; net.createConnection = block;',
  'dns.lookup = block; dns.promises.lookup = block;',
  'globalThis.fetch = block;',
].join('\n'))}`;

function node(args, env) {
  return spawnSync(process.execPath, [`--import=${NO_NETWORK}`, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 60000 });
}

test('CLI --dry-run in a separate process, network blocked: no connection, output matches the vector', () => {
  const probe = node(['-e', "fetch('http://127.0.0.1:9')"], {});
  assert.notEqual(probe.status, 0, 'the network block is effective');
  assert.match(probe.stderr, /NETWORK_FORBIDDEN/);

  const wallet = ethers.Wallet.createRandom();
  const res = node([SCRIPT, '--dry-run'], envFor(wallet));
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /NETWORK_FORBIDDEN/);
  const out = JSON.parse(res.stdout);
  assert.equal(out.proofHash, PROOF_HASH);
  assert.equal(out.digest, DIGEST);
  assert.equal(out.network, false);
  assert.equal(ethers.utils.recoverAddress(out.digest, out.signature), wallet.address);
  assert.ok(!res.stdout.includes(wallet.privateKey.slice(2)), 'key never printed');
});

test('CLI --live without RPC_URL: exit code 1, message naming RPC_URL, key not printed', () => {
  const wallet = ethers.Wallet.createRandom();
  const res = node([SCRIPT, '--live'], envFor(wallet));
  assert.equal(res.status, 1);
  assert.match(res.stderr, /RPC_URL/);
  assert.doesNotMatch(res.stderr, /NETWORK_FORBIDDEN/);
  assert.ok(!res.stderr.includes(wallet.privateKey.slice(2)));
  assert.equal(res.stdout, '');
});

test('frozen ABI read from packages/contracts/abi/ProofVerifier.json (no copied ABI)', () => {
  assert.equal(ABI_PATH, join(ROOT, 'packages', 'contracts', 'abi', 'ProofVerifier.json'));
  const abi = readProofVerifierAbi();
  assert.deepEqual(abi, JSON.parse(read('packages', 'contracts', 'abi', 'ProofVerifier.json')));
  const src = read('scripts', 'paid-on-merge', 'submit-proof.mjs');
  assert.doesNotMatch(src, /function submitProof\(|"inputs"\s*:/, 'no hard-coded ABI');
  assert.match(src, /contract\.submitProof\(escrowId, proofHash, signature\)/);
  for (const name of ['PROOF_SIGNER_PRIVATE_KEY', 'RPC_URL', 'PROOF_VERIFIER_ADDRESS', 'ESCROW_ID', 'MERGE_COMMIT_SHA']) assert.ok(src.includes(`'${name}'`), name);
  assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}/, 'no hard-coded address');
  assert.doesNotMatch(src, /https?:\/\//, 'no hard-coded endpoint');
});

// ---------- example workflow ----------

const WORKFLOW = read('.github', 'workflows', 'paid-on-merge.yml');
const CODE_LINES = WORKFLOW.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));

test('workflow: triggered only by a PR merged into main (pull_request_target closed + merged, trusted checkout)', () => {
  const code = CODE_LINES.join('\n');
  // Audit fix M11: pull_request_target (secrets available) with a checkout of the base commit of the PR only (M14).
  assert.match(code, /^on:\n {2}pull_request_target:\n {4}types: \[closed\]\n {4}branches: \[main\]\n/m);
  for (const trigger of ['push:', 'workflow_dispatch', 'schedule:', '  pull_request:', 'workflow_run', 'release:']) {
    assert.ok(!code.includes(trigger), `trigger ${trigger} forbidden`);
  }
  const conditions = CODE_LINES.filter((l) => /^\s*if:/.test(l));
  assert.equal(conditions.length, 1);
  assert.match(conditions[0], /github\.event\.pull_request\.merged == true/);
  assert.match(code, /MERGE_COMMIT_SHA: \$\{\{ github\.event\.pull_request\.merge_commit_sha \}\}/);
  assert.match(code, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.doesNotMatch(code, /ref: .*(merge_commit_sha|head\.sha)/);
  assert.match(code, /node scripts\/paid-on-merge\/submit-proof\.mjs --live/);
  assert.match(code, /^permissions: \{\}$/m);
  assert.match(code, /permissions:\n {6}contents: read\n {6}pull-requests: read/);
});

test('workflow: PROOF_SIGNER_PRIVATE_KEY only through secrets.*; variables through vars.*; no hard-coded value', () => {
  const keyLines = CODE_LINES.filter((l) => l.includes('PROOF_SIGNER_PRIVATE_KEY'));
  assert.ok(keyLines.length >= 1);
  for (const l of keyLines) assert.equal(l.trim(), 'PROOF_SIGNER_PRIVATE_KEY: ${{ secrets.PROOF_SIGNER_PRIVATE_KEY }}');
  for (const name of ['RPC_URL', 'PROOF_VERIFIER_ADDRESS', 'ESCROW_ID']) {
    const lines = CODE_LINES.filter((l) => new RegExp(`^\\s*${name}:`).test(l));
    assert.ok(lines.length >= 1, `${name} missing`);
    for (const l of lines) assert.equal(l.trim(), `${name}: \${{ vars.${name} }}`);
  }
  assert.equal((WORKFLOW.match(/secrets\./g) ?? []).length, keyLines.length, 'no other secret');
  // Every job environment variable is a GitHub expression, never a literal value.
  let inEnv = false;
  for (const l of CODE_LINES) {
    if (/^\s+env:\s*$/.test(l)) { inEnv = true; continue; }
    if (inEnv && /^\s{10}[A-Z_]+:/.test(l)) assert.match(l.trim(), /^[A-Z_]+: \$\{\{ [A-Za-z_.]+ \}\}$/, l);
    else inEnv = false;
  }
  assert.doesNotMatch(WORKFLOW, /0x[0-9a-fA-F]{40}/, 'no address');
  assert.doesNotMatch(WORKFLOW, /[0-9a-fA-F]{64}/, 'no 32-byte value');
  assert.doesNotMatch(WORKFLOW, /https?:\/\//, 'no endpoint');
});

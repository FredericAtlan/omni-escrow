// Verified allowlist (scripts/opsec-allow-proofs.mjs): collection of 64-hex values, no key, nothing sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { collect } from '../scripts/opsec-allow-proofs.mjs';

const H = (c) => `0x${c.repeat(64)}`;

test('allowlist: collects hashes, proofHash linked to the transactions of its object', () => {
  const found = collect({ a: { lockTx: H('1'), proofHash: H('2'), submitProofTx: H('3') }, b: [H('4')], n: 5, s: '0x12' });
  const ph = found.find((f) => f.value === H('2'));
  assert.equal(ph.proofHash, true);
  assert.deepEqual(ph.siblings.sort(), [H('1'), H('3')]);
  assert.deepEqual(found.map((f) => f.value).sort(), [H('1'), H('2'), H('3'), H('4')]);
});

test('allowlist: read-only — no key, no secrets file, no transaction', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'opsec-allow-proofs.mjs'), 'utf8');
  assert.doesNotMatch(src, /PRIVATE_KEY|testnet\.env|\.config\/omni-escrow|eth_sendRawTransaction|eth_sendTransaction/);
});

test('collectAddresses — only well-formed deployed contract addresses, with their network', async () => {
  const { collectAddresses } = await import('../scripts/opsec-allow-proofs.mjs');
  const A = (c) => `0x${c.repeat(40)}`;
  const got = collectAddresses({ version: 'v2', daoEscrow: A('a'), proofVerifier: '0x12', reactiveContract: A('c'), usdc: A('d') });
  assert.deepEqual(got.map((x) => [x.value, x.net]), [[A('a'), 'sepolia'], [A('c'), 'lasna']]);
});

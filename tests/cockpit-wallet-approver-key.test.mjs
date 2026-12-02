// 'Your wallet' on the deployed contracts (third version): lock refuses a Who approves equal to the wallet that locks
// (SignerIsPayer). The run designates a stand-in Who approves made in the tab (logic/approver-key.js): a key in memory
// only, which signs the milestone proof exactly as ProofVerifier recovers it, and is wiped at the end of the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import { APPROVER_KEY_GONE, createApproverKey, proofSigner } from '../apps/web/src/logic/approver-key.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const VERIFIER = '0x6F3ABfa7ca696b09ab6437B7e43C2Ea816fC64a5';
const PROOF_HASH = `0x${'ab'.repeat(32)}`;
const DOMAIN = { name: 'OmniEscrowProofVerifier', version: '1', chainId: 11155111, verifyingContract: VERIFIER };
const TYPES = { Milestone: [{ name: 'escrowId', type: 'uint256' }, { name: 'proofHash', type: 'bytes32' }] };

test('approver key: the proof it signs recovers to its address (EIP-712 of ProofVerifier), low s, v 27/28', () => {
  const k = createApproverKey();
  assert.match(k.address, /^0x[0-9a-f]{40}$/);
  const sig = k.signProof({ verifier: VERIFIER, escrowId: 54n, proofHash: PROOF_HASH });
  assert.match(sig, /^0x[0-9a-f]{130}$/);
  assert.ok(['1b', '1c'].includes(sig.slice(-2)));
  assert.equal(ethers.utils.verifyTypedData(DOMAIN, TYPES, { escrowId: 54n, proofHash: PROOF_HASH }, sig).toLowerCase(), k.address);
  assert.equal(proofSigner({ verifier: VERIFIER, escrowId: 54n, proofHash: PROOF_HASH, signature: sig }), k.address);
  // Another escrow id: not the same signer recovered (the proof is bound to its escrow).
  assert.notEqual(proofSigner({ verifier: VERIFIER, escrowId: 55n, proofHash: PROOF_HASH, signature: sig }), k.address);
  assert.equal(proofSigner({ verifier: VERIFIER, escrowId: 54n, proofHash: PROOF_HASH, signature: '0x12' }), null);
  k.wipe();
});

test('approver key: two runs, two keys; once wiped it signs nothing', () => {
  const a = createApproverKey();
  const b = createApproverKey();
  assert.notEqual(a.address, b.address);
  a.wipe();
  assert.throws(() => a.signProof({ verifier: VERIFIER, escrowId: 1n, proofHash: PROOF_HASH }), (e) => e.code === APPROVER_KEY_GONE);
  assert.ok(b.signProof({ verifier: VERIFIER, escrowId: 1n, proofHash: PROOF_HASH }));
  b.wipe();
  b.wipe();
  assert.ok(Object.isFrozen(a));
  assert.deepEqual(Object.keys(a).sort(), ['address', 'signProof', 'wipe'], 'the key is never a property');
});

test('approver key: never stored, logged or sent (source reading); the run locks with its address, never the visitor', () => {
  const strip = (src) => src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const mod = strip(read('apps', 'web', 'src', 'logic', 'approver-key.js'));
  const hook = strip(read('apps', 'web', 'src', 'hooks', 'useWalletRun.js'));
  for (const [name, src] of [['approver-key.js', mod], ['useWalletRun.js', hook]]) {
    for (const bad of [/localStorage/, /sessionStorage/, /indexedDB/i, /console\./, /\blocation\b/, /history\./, /postMessage/, /\bfetch\(/, /document\.cookie/]) {
      assert.doesNotMatch(src, bad, `${name}: ${bad}`);
    }
  }
  assert.doesNotMatch(mod, /export (const|let) (?!APPROVER_KEY_GONE)/, 'no exported module state');
  assert.doesNotMatch(mod, /^let |^var /m, 'no module state');
  assert.doesNotMatch(mod, /return secret|secret:|\bsecret\b\)\s*;?\s*$/m);
  // Every lock of the hook designates the run's Who approves, never the visitor's account.
  assert.doesNotMatch(hook, /calls\.lock\([^)]*, account, /, 'no lock with the visitor as signer');
  assert.equal((hook.match(/calls\.lock\(/g) ?? []).length, 3);
  for (const m of hook.match(/calls\.lock\([^)]*\)/g)) assert.match(m, /approverFor\(\)\.address|approver\.address/, m);
  // Valid proofs are signed by the run's key, not by the visitor's wallet (eth_signTypedData_v4 is gone from the hook).
  assert.doesNotMatch(hook, /eth_signTypedData_v4/);
  assert.match(hook, /\.signProof\(\{ verifier: VERIFIER/);
  // The key is wiped when the account changes and when the screen closes.
  assert.match(hook, /wipeApprover\(\)/);
  assert.match(hook, /useEffect\(\(\) => \(\) => wipeApprover\(\), \[wipeApprover\]\)/);
});
